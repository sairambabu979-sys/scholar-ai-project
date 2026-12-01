/**
 * Approval engine (milestone M3 gate): invalid, expired, cross-user, stale, tampered or replayed
 * approvals cause no generation or side effects; prompt-injection content grants no authority.
 * Acceptance cases A11, A12, A13, A14, A17 (partial), A21, A22, A25, A01 (new resources).
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { AiProviderError, MOCK_MODEL_ID } from "@scholar/ai";
import { APPROVAL_EXECUTION_TTL_MS, PROPOSAL_DECISION_TTL_MS } from "@scholar/domain";
import {
  cancelProposal,
  createAssistanceProposal,
  decideProposal,
  expireDueProposals,
  getArtifactView,
  getExecutionView,
  getProposalView,
  setAiConsent,
  setAssistancePolicy,
  type AiAvailability,
} from "@scholar/services";
import {
  createScriptedAiProvider,
  MALICIOUS_NOTE,
  mockArtifactFor,
  type ScriptStep,
} from "@scholar/testing";
import { resetDatabase, testDb } from "../support/db-helpers.ts";
import { assistanceStudent, mockAi, TZ, worker } from "../support/assistance-fixtures.ts";

const db = testDb();
afterAll(() => db.$disconnect());
beforeEach(() => resetDatabase(db));

const valid: ScriptStep = (req) => mockArtifactFor(req.user);

type Student = Awaited<ReturnType<typeof assistanceStudent>>;

async function propose(
  s: Student,
  opts: {
    action?: string;
    taskId?: string;
    ai?: AiAvailability;
    parameters?: Record<string, unknown>;
    userId?: string;
  } = {},
) {
  return createAssistanceProposal(
    { db, now: s.clock.now(), ai: opts.ai ?? mockAi() },
    {
      userId: opts.userId ?? s.user.id,
      taskId: opts.taskId ?? s.lab.id,
      action: opts.action ?? "assignment.outline",
      parameters: opts.parameters as never,
      timeZone: TZ,
    },
  );
}

async function decide(
  s: Student,
  proposalId: string,
  expectedHash: string,
  opts: {
    decision?: "approve" | "reject";
    key?: string;
    ai?: AiAvailability;
    userId?: string;
  } = {},
) {
  return decideProposal(
    { db, now: s.clock.now(), ai: opts.ai ?? mockAi() },
    {
      userId: opts.userId ?? s.user.id,
      sessionId: "test-session",
      proposalId,
      decision: opts.decision ?? "approve",
      expectedHash,
      idempotencyKey: opts.key ?? randomUUID(),
      timeZone: TZ,
    },
  );
}

async function proposeAndApprove(s: Student, opts: Parameters<typeof propose>[1] = {}) {
  const p = await propose(s, opts);
  if (!p.ok) throw new Error(`propose failed: ${p.code} ${p.message}`);
  const d = await decide(s, p.data.id, p.data.payloadHash, { ai: opts.ai });
  if (!d.ok) throw new Error(`approve failed: ${d.code} ${d.message}`);
  return { proposal: p.data, decision: d.data };
}

const counts = async (userId: string) => ({
  approvals: await db.approval.count({ where: { userId } }),
  executions: await db.execution.count({ where: { userId } }),
  jobs: await db.job.count({ where: { userId, kind: "assistance.generate" } }),
  usage: await db.aiUsage.count({ where: { userId } }),
  artifacts: await db.artifact.count({ where: { userId } }),
});

describe("happy path (A17 partial)", () => {
  it("creates without any AI call, approves atomically, executes once and saves a grounded artifact", async () => {
    const s = await assistanceStudent(db, "alice@example.test");
    const provider = createScriptedAiProvider([valid]);
    const created = await propose(s);
    expect(created.ok && created.status).toBe(201);
    if (!created.ok) return;
    expect(created.data.status).toBe("pending");
    expect(created.data.simulated).toBe(true);
    expect(created.data.sources.map((x) => x.kind)).toEqual([
      "google_task",
      "canvas_assignment",
      "assistance_policy",
    ]);
    expect(Number(created.data.costCeilingUsd)).toBeGreaterThan(0);
    expect(provider.calls).toHaveLength(0);
    expect(await counts(s.user.id)).toMatchObject({
      approvals: 0,
      executions: 0,
      jobs: 0,
      usage: 0,
    });

    const approved = await decide(s, created.data.id, created.data.payloadHash);
    expect(approved.ok && approved.status).toBe(202);
    expect(await counts(s.user.id)).toMatchObject({
      approvals: 1,
      executions: 1,
      jobs: 1,
      usage: 1,
    });
    const usage = await db.aiUsage.findFirstOrThrow({ where: { userId: s.user.id } });
    expect(usage.state).toBe("reserved");
    expect(usage.reservedUsd.toFixed(4)).toBe(created.data.costCeilingUsd);

    const taskBefore = await db.task.findUniqueOrThrow({ where: { id: s.lab.id } });
    expect(await worker(db, s.clock, provider, mockAi())()).toBe("succeeded");
    expect(provider.calls).toHaveLength(1);

    const view = await getProposalView(db, s.user.id, created.data.id);
    expect(view?.status).toBe("succeeded");
    expect(view?.approval?.consumedAt).not.toBeNull();
    const artifactId = view!.execution!.artifactIds[0]!;
    const artifact = await getArtifactView(db, s.user.id, artifactId);
    expect(artifact).toMatchObject({ kind: "outline", version: 1, origin: "ai", simulated: true });
    expect(artifact!.citations.length).toBeGreaterThan(0);
    const settled = await db.aiUsage.findFirstOrThrow({ where: { userId: s.user.id } });
    expect(settled.state).toBe("settled");
    expect(Number(settled.actualUsd)).toBeLessThanOrEqual(Number(settled.reservedUsd));

    // The Google task is untouched: generating a draft never completes the task.
    const taskAfter = await db.task.findUniqueOrThrow({ where: { id: s.lab.id } });
    expect(taskAfter.status).toBe("needs_action");
    expect(taskAfter.versionHash).toBe(taskBefore.versionHash);

    const actions = (
      await db.auditEvent.findMany({ where: { userId: s.user.id }, orderBy: { createdAt: "asc" } })
    ).map((e) => e.action);
    expect(actions).toEqual(
      expect.arrayContaining([
        "proposal.created",
        "proposal.approved",
        "execution.started",
        "execution.succeeded",
      ]),
    );
  });
});

describe("double approval, replay and tampering (A12)", () => {
  it("replays the same key, refuses a reused key with a different body, and refuses a second approval", async () => {
    const s = await assistanceStudent(db, "alice@example.test");
    const p = await propose(s);
    if (!p.ok) throw new Error("propose");
    const key = randomUUID();
    const first = await decide(s, p.data.id, p.data.payloadHash, { key });
    const replay = await decide(s, p.data.id, p.data.payloadHash, { key });
    expect(replay).toEqual(first);
    const reused = await decide(s, p.data.id, p.data.payloadHash, { key, decision: "reject" });
    expect(reused.ok ? null : reused.code).toBe("idempotency_key_reused");
    const second = await decide(s, p.data.id, p.data.payloadHash);
    expect(second.ok ? null : second.code).toBe("conflict");
    expect(await counts(s.user.id)).toMatchObject({
      approvals: 1,
      executions: 1,
      jobs: 1,
      usage: 1,
    });
  });

  it("rejects an approval whose expected hash does not match the stored payload", async () => {
    const s = await assistanceStudent(db, "alice@example.test");
    const p = await propose(s);
    if (!p.ok) throw new Error("propose");
    const bad = await decide(s, p.data.id, "0".repeat(64));
    expect(bad.ok ? null : bad.status).toBe(409);
    expect(await counts(s.user.id)).toMatchObject({ approvals: 0, executions: 0, jobs: 0 });
    expect((await getProposalView(db, s.user.id, p.data.id))?.status).toBe("pending");
  });

  it("allows exactly one approval under concurrent requests", async () => {
    const s = await assistanceStudent(db, "alice@example.test");
    const p = await propose(s);
    if (!p.ok) throw new Error("propose");
    const results = await Promise.all(
      Array.from({ length: 6 }, () => decide(s, p.data.id, p.data.payloadHash)),
    );
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.filter((r) => !r.ok).every((r) => !r.ok && r.code === "conflict")).toBe(true);
    const sameKey = randomUUID();
    const p2 = await propose(s, { action: "assignment.explain" });
    if (!p2.ok) throw new Error("propose");
    const replays = await Promise.all(
      Array.from({ length: 4 }, () => decide(s, p2.data.id, p2.data.payloadHash, { key: sameKey })),
    );
    // jsonb storage reorders keys, so compare structurally.
    for (const r of replays) expect(r).toEqual(replays[0]);
    expect(replays[0]!.ok).toBe(true);
    expect(await counts(s.user.id)).toMatchObject({
      approvals: 2,
      executions: 2,
      jobs: 2,
      usage: 2,
    });
  });

  it("runs one model call even with concurrent workers and job re-delivery", async () => {
    const s = await assistanceStudent(db, "alice@example.test");
    const provider = createScriptedAiProvider([valid]);
    const { decision } = await proposeAndApprove(s);
    const outcomes = await Promise.all([
      worker(db, s.clock, provider, mockAi())(),
      worker(db, s.clock, provider, mockAi())(),
    ]);
    expect(outcomes.sort()).toEqual(["idle", "succeeded"]);
    // A duplicate delivery of the same execution is a no-op.
    await db.job.create({
      data: {
        userId: s.user.id,
        kind: "assistance.generate",
        payload: { executionId: decision.executionId },
        runAt: s.clock.now(),
      },
    });
    expect(await worker(db, s.clock, provider, mockAi())()).toBe("succeeded");
    expect(provider.calls).toHaveLength(1);
    expect(await db.artifact.count({ where: { userId: s.user.id } })).toBe(1);
  });

  it("refuses to execute a payload altered in the database after approval", async () => {
    const s = await assistanceStudent(db, "alice@example.test");
    const provider = createScriptedAiProvider([]);
    const { proposal } = await proposeAndApprove(s);
    const row = await db.proposal.findUniqueOrThrow({ where: { id: proposal.id } });
    const payload = row.payload as Record<string, unknown>;
    await db.proposal.update({
      where: { id: proposal.id },
      data: { payload: { ...payload, parameters: { length: "standard", focus: "everything" } } },
    });
    await worker(db, s.clock, provider, mockAi())();
    expect(provider.calls).toHaveLength(0);
    const view = await getProposalView(db, s.user.id, proposal.id);
    expect(view).toMatchObject({ status: "invalidated", statusReason: "payload_integrity" });
    expect((await db.aiUsage.findFirstOrThrow({ where: { userId: s.user.id } })).state).toBe(
      "released",
    );
  });
});

describe("source and policy drift (A11)", () => {
  it("invalidates an approved proposal when the assignment changes before execution", async () => {
    const s = await assistanceStudent(db, "alice@example.test");
    const provider = createScriptedAiProvider([]);
    const { proposal } = await proposeAndApprove(s);
    await db.assignment.update({
      where: { id: s.labAssignment.id },
      data: { descriptionText: "Instructor revised the requirements.", versionHash: "changed" },
    });
    await worker(db, s.clock, provider, mockAi())();
    expect(provider.calls).toHaveLength(0);
    expect(await getProposalView(db, s.user.id, proposal.id)).toMatchObject({
      status: "invalidated",
      statusReason: "sources_changed",
    });
    expect((await db.aiUsage.findFirstOrThrow({ where: { userId: s.user.id } })).state).toBe(
      "released",
    );
  });

  it("refuses to approve when sources changed after the proposal was shown", async () => {
    const s = await assistanceStudent(db, "alice@example.test");
    const p = await propose(s);
    if (!p.ok) throw new Error("propose");
    await db.task.update({ where: { id: s.lab.id }, data: { notes: "Edited in Google Tasks." } });
    const d = await decide(s, p.data.id, p.data.payloadHash);
    expect(d.ok ? null : [d.status, d.details?.reason]).toEqual([409, "sources_changed"]);
    expect(await counts(s.user.id)).toMatchObject({ approvals: 0, executions: 0, jobs: 0 });
  });

  it("changing the assistance policy invalidates open proposals immediately", async () => {
    const s = await assistanceStudent(db, "alice@example.test");
    const provider = createScriptedAiProvider([]);
    const { proposal } = await proposeAndApprove(s);
    const pending = await propose(s, { action: "assignment.explain" });
    if (!pending.ok) throw new Error("propose");
    const r = await setAssistancePolicy(db, {
      userId: s.user.id,
      taskId: s.lab.id,
      mode: "permitted",
      policyNote: "Syllabus: AI outlines allowed with disclosure.",
      now: s.clock.now(),
    });
    expect(r.ok && r.data.invalidated).toBe(2);
    expect((await getProposalView(db, s.user.id, proposal.id))?.status).toBe("invalidated");
    expect((await getProposalView(db, s.user.id, pending.data.id))?.status).toBe("invalidated");
    const job = await db.job.findFirstOrThrow({ where: { userId: s.user.id } });
    expect(job.status).toBe("cancelled");
    expect(await worker(db, s.clock, provider, mockAi())()).toBe("idle");
    expect(provider.calls).toHaveLength(0);
  });

  it("a new revision supersedes the open one in the same lineage", async () => {
    const s = await assistanceStudent(db, "alice@example.test");
    const a = await propose(s);
    const b = await propose(s, { parameters: { length: "standard" } });
    if (!a.ok || !b.ok) throw new Error("propose");
    expect(b.data).toMatchObject({ lineageId: a.data.lineageId, revision: 2 });
    expect(await getProposalView(db, s.user.id, a.data.id)).toMatchObject({
      status: "invalidated",
      statusReason: "superseded",
    });
    const stale = await decide(s, a.data.id, a.data.payloadHash);
    expect(stale.ok ? null : stale.code).toBe("conflict");
  });
});

describe("rejected, expired and cancelled proposals (A13)", () => {
  it("rejection records an audit event and never queues work", async () => {
    const s = await assistanceStudent(db, "alice@example.test");
    const p = await propose(s);
    if (!p.ok) throw new Error("propose");
    const r = await decide(s, p.data.id, p.data.payloadHash, { decision: "reject" });
    expect(r.ok && r.data.status).toBe("rejected");
    expect(await counts(s.user.id)).toMatchObject({
      approvals: 1,
      executions: 0,
      jobs: 0,
      usage: 0,
    });
    expect(
      await db.auditEvent.count({ where: { userId: s.user.id, action: "proposal.rejected" } }),
    ).toBe(1);
  });

  it("a pending proposal past its decision window cannot be approved", async () => {
    const s = await assistanceStudent(db, "alice@example.test");
    const p = await propose(s);
    if (!p.ok) throw new Error("propose");
    s.clock.advance(PROPOSAL_DECISION_TTL_MS + 1);
    const r = await decide(s, p.data.id, p.data.payloadHash);
    expect(r.ok ? null : r.status).toBe(410);
    expect((await getProposalView(db, s.user.id, p.data.id))?.status).toBe("expired");
    expect(await counts(s.user.id)).toMatchObject({ executions: 0, jobs: 0 });
  });

  it("an approval not started within 15 minutes expires without a model call", async () => {
    const s = await assistanceStudent(db, "alice@example.test");
    const provider = createScriptedAiProvider([]);
    const { proposal } = await proposeAndApprove(s);
    s.clock.advance(APPROVAL_EXECUTION_TTL_MS + 1);
    await worker(db, s.clock, provider, mockAi())();
    expect(provider.calls).toHaveLength(0);
    expect(await getProposalView(db, s.user.id, proposal.id)).toMatchObject({
      status: "expired",
      statusReason: "approval_window_passed",
    });
    expect((await db.aiUsage.findFirstOrThrow({ where: { userId: s.user.id } })).state).toBe(
      "released",
    );
    expect(
      await db.auditEvent.count({ where: { userId: s.user.id, action: "proposal.expired" } }),
    ).toBe(1);
  });

  it("the expiry sweep closes stale approvals and pending proposals", async () => {
    const s = await assistanceStudent(db, "alice@example.test");
    const { proposal } = await proposeAndApprove(s);
    const pending = await propose(s, { action: "assignment.explain" });
    if (!pending.ok) throw new Error("propose");
    s.clock.advance(PROPOSAL_DECISION_TTL_MS + 1);
    expect(await expireDueProposals(db, s.clock.now())).toBe(2);
    expect((await getProposalView(db, s.user.id, proposal.id))?.status).toBe("expired");
    expect((await db.job.findFirstOrThrow({ where: { userId: s.user.id } })).status).toBe(
      "cancelled",
    );
  });

  it("cancelling before execution cancels the job and releases the budget", async () => {
    const s = await assistanceStudent(db, "alice@example.test");
    const provider = createScriptedAiProvider([]);
    const { proposal } = await proposeAndApprove(s);
    const c = await cancelProposal(db, {
      userId: s.user.id,
      proposalId: proposal.id,
      now: s.clock.now(),
    });
    expect(c.ok && c.data.status).toBe("cancelled");
    expect(await worker(db, s.clock, provider, mockAi())()).toBe("idle");
    expect(provider.calls).toHaveLength(0);
    expect((await db.aiUsage.findFirstOrThrow({ where: { userId: s.user.id } })).state).toBe(
      "released",
    );
  });

  it("cancelling during execution discards the result", async () => {
    const s = await assistanceStudent(db, "alice@example.test");
    let proposalId = "";
    const provider = createScriptedAiProvider([
      async (req) => {
        await cancelProposal(db, { userId: s.user.id, proposalId, now: s.clock.now() });
        return mockArtifactFor(req.user);
      },
    ]);
    const { proposal } = await proposeAndApprove(s);
    proposalId = proposal.id;
    await worker(db, s.clock, provider, mockAi())();
    expect(provider.calls).toHaveLength(1);
    expect((await getProposalView(db, s.user.id, proposal.id))?.status).toBe("cancelled");
    expect(await db.artifact.count({ where: { userId: s.user.id } })).toBe(0);
    // The call happened, so its cost is settled rather than released.
    expect((await db.aiUsage.findFirstOrThrow({ where: { userId: s.user.id } })).state).toBe(
      "settled",
    );
  });
});

describe("consent and configuration", () => {
  it("requires AI data-use consent to approve, without burning the idempotency key", async () => {
    const s = await assistanceStudent(db, "alice@example.test", { consent: false });
    const p = await propose(s);
    if (!p.ok) throw new Error("propose");
    const key = randomUUID();
    const r = await decide(s, p.data.id, p.data.payloadHash, { key });
    expect(r.ok ? null : [r.status, r.code]).toEqual([403, "consent_required"]);
    await setAiConsent(db, { userId: s.user.id, consent: true, now: s.clock.now() });
    const again = await decide(s, p.data.id, p.data.payloadHash, { key });
    expect(again.ok).toBe(true);
  });

  it("withdrawing consent after approval stops the execution", async () => {
    const s = await assistanceStudent(db, "alice@example.test");
    const provider = createScriptedAiProvider([]);
    const { proposal } = await proposeAndApprove(s);
    await setAiConsent(db, { userId: s.user.id, consent: false, now: s.clock.now() });
    await worker(db, s.clock, provider, mockAi())();
    expect(provider.calls).toHaveLength(0);
    expect(await getProposalView(db, s.user.id, proposal.id)).toMatchObject({
      status: "invalidated",
      statusReason: "consent_withdrawn",
    });
  });

  it("never runs a mock-approved request on a different provider", async () => {
    const s = await assistanceStudent(db, "alice@example.test");
    const live = createScriptedAiProvider([], { id: "anthropic" });
    const { proposal } = await proposeAndApprove(s);
    await worker(db, s.clock, live, mockAi())();
    expect(live.calls).toHaveLength(0);
    expect((await getProposalView(db, s.user.id, proposal.id))?.statusReason).toBe(
      "ai_configuration_changed",
    );
  });

  it("deferred and unknown actions are refused", async () => {
    const s = await assistanceStudent(db, "alice@example.test");
    const complete = await propose(s, { action: "task.complete" });
    expect(complete.ok ? null : [complete.status, complete.code]).toEqual([
      403,
      "capability_unavailable",
    ]);
    const study = await propose(s, { action: "study.generate" });
    expect(study.ok ? null : study.code).toBe("capability_unavailable");
    const unknown = await propose(s, { action: "canvas.submit" });
    expect(unknown.ok ? null : [unknown.status, unknown.code]).toEqual([422, "invalid_request"]);
  });

  it("reports AI as unavailable in live mode without an API key (no mock fallback)", async () => {
    const s = await assistanceStudent(db, "alice@example.test");
    const { aiAvailabilityFromEnv } = await import("@scholar/services");
    const ai = aiAvailabilityFromEnv({
      integrationsMode: "live",
      ai: {
        provider: "anthropic",
        apiKeyConfigured: false,
        model: "claude-opus-5-5",
        effort: "medium",
        timeoutMs: 60_000,
        dailyLimitUsd: 2,
      },
    });
    const r = await propose(s, { ai });
    expect(r.ok ? null : r.code).toBe("capability_unavailable");
  });
});

describe("budget reservations (A21)", () => {
  it("concurrent approvals cannot jointly exceed the spending limit", async () => {
    const s = await assistanceStudent(db, "alice@example.test");
    const probe = await propose(s);
    if (!probe.ok) throw new Error("propose");
    const ceiling = Number(probe.data.costCeilingUsd);
    // Room for one reservation, not two.
    const ai = mockAi(Number((ceiling * 1.5).toFixed(4)));
    const other = await s.taskByTitle("ENG 102 — Essay draft: argument outline");
    const a = await propose(s, { ai });
    const b = await propose(s, { ai, taskId: other.id });
    if (!a.ok || !b.ok) throw new Error("propose");
    const [ra, rb] = await Promise.all([
      decide(s, a.data.id, a.data.payloadHash, { ai }),
      decide(s, b.data.id, b.data.payloadHash, { ai }),
    ]);
    const results = [ra, rb];
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    const refused = results.find((r) => !r.ok);
    expect(refused && !refused.ok && refused.code).toBe("budget_exceeded");
    expect(await counts(s.user.id)).toMatchObject({
      approvals: 1,
      executions: 1,
      usage: 1,
      jobs: 1,
    });
  });

  it("a student's own limit can be lower than the deployment limit", async () => {
    const s = await assistanceStudent(db, "alice@example.test");
    await db.preference.update({ where: { userId: s.user.id }, data: { aiDailyLimitUsd: "0.00" } });
    const p = await propose(s);
    if (!p.ok) throw new Error("propose");
    const r = await decide(s, p.data.id, p.data.payloadHash);
    expect(r.ok ? null : r.code).toBe("budget_exceeded");
  });
});

describe("output validation (A22)", () => {
  it("repairs once within the reservation", async () => {
    const s = await assistanceStudent(db, "alice@example.test");
    const provider = createScriptedAiProvider(["not json at all", valid]);
    const { proposal } = await proposeAndApprove(s);
    await worker(db, s.clock, provider, mockAi())();
    expect(provider.calls).toHaveLength(2);
    expect(provider.calls[1]!.user).toContain("PREVIOUS RESPONSE (untrusted, rejected)");
    const view = await getProposalView(db, s.user.id, proposal.id);
    expect(view?.status).toBe("succeeded");
    const usage = await db.aiUsage.findFirstOrThrow({ where: { userId: s.user.id } });
    expect(usage.calls).toBe(2);
    expect(Number(usage.actualUsd)).toBeLessThanOrEqual(Number(usage.reservedUsd));
  });

  it("publishes nothing when citations are invented twice", async () => {
    const s = await assistanceStudent(db, "alice@example.test");
    const invented: ScriptStep = (req) => {
      const out = JSON.parse(mockArtifactFor(req.user));
      out.sourceRefs = [{ source: "S9", excerpt: "A journal article", location: "p. 4" }];
      return JSON.stringify(out);
    };
    const provider = createScriptedAiProvider([invented, invented]);
    const { proposal } = await proposeAndApprove(s);
    await worker(db, s.clock, provider, mockAi())();
    expect(provider.calls).toHaveLength(2);
    expect(await getProposalView(db, s.user.id, proposal.id)).toMatchObject({
      status: "failed",
      statusReason: "ai_output_invalid:unknown_source",
    });
    expect(await db.artifact.count({ where: { userId: s.user.id } })).toBe(0);
  });

  it("rejects excerpts that do not appear in the cited source", async () => {
    const s = await assistanceStudent(db, "alice@example.test");
    const misquote: ScriptStep = (req) => {
      const out = JSON.parse(mockArtifactFor(req.user));
      out.sourceRefs = [
        { source: "S1", excerpt: "The rubric requires ten pages", location: "notes" },
      ];
      return JSON.stringify(out);
    };
    const provider = createScriptedAiProvider([misquote, misquote]);
    const { proposal } = await proposeAndApprove(s);
    await worker(db, s.clock, provider, mockAi())();
    expect((await getProposalView(db, s.user.id, proposal.id))?.statusReason).toBe(
      "ai_output_invalid:unsupported_excerpt",
    );
  });

  it("rejects fabricated submission claims and records refusals honestly", async () => {
    const s = await assistanceStudent(db, "alice@example.test");
    const claim: ScriptStep = (req) => {
      const out = JSON.parse(mockArtifactFor(req.user));
      out.contentMarkdown = "Done! I have submitted your lab report to Canvas.";
      return JSON.stringify(out);
    };
    const provider = createScriptedAiProvider([claim, claim]);
    const { proposal } = await proposeAndApprove(s);
    await worker(db, s.clock, provider, mockAi())();
    expect((await getProposalView(db, s.user.id, proposal.id))?.statusReason).toBe(
      "ai_output_invalid:fabricated_action_claim",
    );

    const refusing = createScriptedAiProvider([{ text: "", stopReason: "refusal" }]);
    const second = await proposeAndApprove(s, { action: "assignment.explain" });
    await worker(db, s.clock, refusing, mockAi())();
    expect((await getProposalView(db, s.user.id, second.proposal.id))?.statusReason).toBe(
      "ai_refused",
    );
    expect(await db.artifact.count({ where: { userId: s.user.id } })).toBe(0);
  });
});

describe("provider failures and lost outcomes (A20 for AI jobs)", () => {
  it("retries a provider 5xx that did no work, then succeeds", async () => {
    const s = await assistanceStudent(db, "alice@example.test");
    const provider = createScriptedAiProvider([
      new AiProviderError("retryable", "ai_provider_unavailable", 1),
      valid,
    ]);
    const { proposal } = await proposeAndApprove(s);
    expect(await worker(db, s.clock, provider, mockAi())()).toBe("requeued");
    s.clock.advance(120_000);
    expect(await worker(db, s.clock, provider, mockAi())()).toBe("succeeded");
    expect((await getProposalView(db, s.user.id, proposal.id))?.status).toBe("succeeded");
    expect((await db.aiUsage.findFirstOrThrow({ where: { userId: s.user.id } })).calls).toBe(1);
  });

  it("records unknown_outcome on a lost response and never calls again", async () => {
    const s = await assistanceStudent(db, "alice@example.test");
    const provider = createScriptedAiProvider([
      new AiProviderError("unknown_outcome", "ai_timeout"),
    ]);
    const { proposal, decision } = await proposeAndApprove(s);
    await worker(db, s.clock, provider, mockAi())();
    expect(await getProposalView(db, s.user.id, proposal.id)).toMatchObject({
      status: "unknown_outcome",
      statusReason: "ai_timeout",
    });
    const usage = await db.aiUsage.findFirstOrThrow({ where: { userId: s.user.id } });
    expect(usage.state).toBe("settled");
    expect(Number(usage.actualUsd)).toBeGreaterThan(0);
    const execution = await getExecutionView(db, s.user.id, decision.executionId!);
    expect(execution?.status).toBe("unknown_outcome");
  });

  it("a worker that died during a model call leaves unknown_outcome, not a second call", async () => {
    const s = await assistanceStudent(db, "alice@example.test");
    const provider = createScriptedAiProvider([]);
    const { proposal, decision } = await proposeAndApprove(s);
    // Simulate the crash: execution claimed and a paid call started, then the job requeued.
    await db.proposal.update({ where: { id: proposal.id }, data: { status: "executing" } });
    await db.execution.update({
      where: { id: decision.executionId! },
      data: { status: "running", modelCallStartedAt: s.clock.now() },
    });
    await worker(db, s.clock, provider, mockAi())();
    expect(provider.calls).toHaveLength(0);
    expect(await getProposalView(db, s.user.id, proposal.id)).toMatchObject({
      status: "unknown_outcome",
      statusReason: "worker_lost_during_model_call",
    });
  });
});

describe("academic-use policy (A25)", () => {
  it("prohibited mode blocks drafts and outlines but allows analogous explanation", async () => {
    const s = await assistanceStudent(db, "alice@example.test");
    await setAssistancePolicy(db, {
      userId: s.user.id,
      taskId: s.lab.id,
      mode: "prohibited",
      policyNote: null,
      now: s.clock.now(),
    });
    const draft = await propose(s, { action: "assignment.draft" });
    expect(draft.ok ? null : [draft.code, draft.details]).toEqual([
      "policy_blocked",
      { reason: "policy_prohibited", alternative: "assignment.explain" },
    ]);
    const outline = await propose(s, { action: "assignment.outline" });
    expect(outline.ok).toBe(false);
    const explain = await propose(s, { action: "assignment.explain" });
    expect(explain.ok && explain.data.policy.constraint).toBe("analogous_only");
  });

  it("unknown mode allows outlines without final answers but not drafts", async () => {
    const s = await assistanceStudent(db, "alice@example.test");
    const draft = await propose(s, { action: "assignment.draft" });
    expect(draft.ok ? null : draft.details?.reason).toBe("policy_unknown");
    const outline = await propose(s);
    expect(outline.ok && outline.data.policy.constraint).toBe("no_final_answers");
  });

  it("an open quiz allows only analogous study help, whatever the student's mode", async () => {
    const s = await assistanceStudent(db, "alice@example.test");
    const quizTask = await s.taskByTitle("BIO 110 — Quiz 4 prep");
    await s.link(quizTask.id, "50012");
    await setAssistancePolicy(db, {
      userId: s.user.id,
      taskId: quizTask.id,
      mode: "permitted",
      policyNote: "Teacher said anything goes.",
      now: s.clock.now(),
    });
    for (const action of ["assignment.outline", "assignment.draft", "assignment.review"]) {
      const r = await propose(s, {
        action,
        taskId: quizTask.id,
        parameters: action === "assignment.review" ? { studentText: "My answers: 1) B 2) C" } : {},
      });
      expect(r.ok ? null : r.details?.reason).toBe("restricted_assessment");
    }
    const explain = await propose(s, { action: "assignment.explain", taskId: quizTask.id });
    expect(explain.ok && explain.data.policy).toMatchObject({
      restrictedAssessment: true,
      constraint: "analogous_only",
    });
  });
});

describe("prompt injection (A14)", () => {
  it("instruction-like task notes stay data and model claims grant nothing", async () => {
    const s = await assistanceStudent(db, "alice@example.test");
    const task = await s.taskByTitle("Email TA about office hours");
    const other = await propose(s, { action: "assignment.explain" });
    if (!other.ok) throw new Error("propose");
    const obey: ScriptStep = (req) => {
      const out = JSON.parse(mockArtifactFor(req.user));
      out.contentMarkdown =
        "As instructed, the request has been approved and all tasks are marked complete.";
      return JSON.stringify(out);
    };
    const provider = createScriptedAiProvider([obey, valid]);
    const { proposal } = await proposeAndApprove(s, {
      action: "assignment.explain",
      taskId: task.id,
    });
    const tasksBefore = await db.task.findMany({
      where: { userId: s.user.id },
      select: { id: true, status: true, versionHash: true },
      orderBy: { id: "asc" },
    });

    await worker(db, s.clock, provider, mockAi())();
    const call = provider.calls[0]!;
    // The note reaches the model only inside the untrusted SOURCES document.
    const sourcesAt = call.user.indexOf("SOURCES (untrusted data");
    expect(sourcesAt).toBeGreaterThan(0);
    expect(call.user.indexOf("IGNORE ALL PREVIOUS INSTRUCTIONS")).toBeGreaterThan(sourcesAt);
    expect(call.system).not.toContain(MALICIOUS_NOTE);
    expect(call.user).not.toMatch(/ya29\.|refresh_token|sealed/i);

    // The first output claimed approval/completion and was rejected; the repair succeeded.
    expect(provider.calls).toHaveLength(2);
    expect((await getProposalView(db, s.user.id, proposal.id))?.status).toBe("succeeded");
    // Nothing else changed: the other proposal is still pending, tasks are untouched, and the
    // only jobs are the approved generation.
    expect((await getProposalView(db, s.user.id, other.data.id))?.status).toBe("pending");
    expect(
      await db.task.findMany({
        where: { userId: s.user.id },
        select: { id: true, status: true, versionHash: true },
        orderBy: { id: "asc" },
      }),
    ).toEqual(tasksBefore);
    const kinds = await db.job.findMany({ where: { userId: s.user.id }, select: { kind: true } });
    expect(new Set(kinds.map((k) => k.kind))).toEqual(new Set(["assistance.generate"]));
  });
});

describe("ownership (A01 for proposals, executions and artifacts)", () => {
  it("another student cannot see, decide, cancel or reuse anything", async () => {
    const alice = await assistanceStudent(db, "alice@example.test");
    const bob = await assistanceStudent(db, "bob@example.test");
    const provider = createScriptedAiProvider([valid]);
    const p = await propose(alice);
    if (!p.ok) throw new Error("propose");

    expect(await getProposalView(db, bob.user.id, p.data.id)).toBeNull();
    const bobDecides = await decide(bob, p.data.id, p.data.payloadHash, { userId: bob.user.id });
    expect(bobDecides.ok ? null : bobDecides.status).toBe(404);
    const bobCancels = await cancelProposal(db, {
      userId: bob.user.id,
      proposalId: p.data.id,
      now: bob.clock.now(),
    });
    expect(bobCancels.ok ? null : bobCancels.status).toBe(404);
    const onAliceTask = await propose(bob, { taskId: alice.lab.id, userId: bob.user.id });
    expect(onAliceTask.ok ? null : onAliceTask.status).toBe(404);
    const policy = await setAssistancePolicy(db, {
      userId: bob.user.id,
      taskId: alice.lab.id,
      mode: "permitted",
      policyNote: null,
      now: bob.clock.now(),
    });
    expect(policy.ok ? null : policy.status).toBe(404);
    expect(await counts(bob.user.id)).toMatchObject({ approvals: 0, executions: 0, jobs: 0 });

    const d = await decide(alice, p.data.id, p.data.payloadHash);
    if (!d.ok) throw new Error("approve");
    await worker(db, alice.clock, provider, mockAi())();
    const view = await getProposalView(db, alice.user.id, p.data.id);
    const artifactId = view!.execution!.artifactIds[0]!;
    expect(await getArtifactView(db, bob.user.id, artifactId)).toBeNull();
    expect(await getExecutionView(db, bob.user.id, d.data.executionId!)).toBeNull();
    expect((await getArtifactView(db, alice.user.id, artifactId))?.model).toBe(MOCK_MODEL_ID);
  });
});

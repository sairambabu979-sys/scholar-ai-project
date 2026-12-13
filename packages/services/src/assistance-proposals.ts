/**
 * Assistance proposals (SCHOLAR_AI_PLAN.md §4.4 steps 3–4, §5, §8 POST /proposals).
 *
 * Creating a proposal makes no AI call and no provider write. The server resolves ownership,
 * policy, model configuration, the cost ceiling, expiry and the canonical payload hash itself;
 * client-supplied values for any of those are never trusted. A new proposal for the same task
 * and action is a new revision of the same lineage and invalidates the previous open one.
 */
import { randomUUID } from "node:crypto";
import { recordAudit, type Db, type Prisma } from "@scholar/db";
import {
  ACTION_LABEL,
  ARTIFACT_KIND_FOR_ACTION,
  ASSISTANCE_MODES,
  CONSTRAINT_LABEL,
  DEFERRED_ACTIONS,
  POLICY_BLOCK_MESSAGE,
  PROPOSAL_DECISION_TTL_MS,
  actionFromDb,
  actionToDb,
  evaluateAssistance,
  hashCanonical,
  isAssistanceAction,
  type AssistanceAction,
  type AssistanceActionDb,
  type AssistanceConstraint,
  type AssistanceModeValue,
  type ProposalStatusValue,
} from "@scholar/domain";
import {
  ASSISTANCE_ARTIFACT_JSON_SCHEMA,
  MAX_PROMPT_BYTES,
  PROMPT_VERSION,
  buildAssistancePrompt,
  buildRepairInstruction,
  costCeilingUsd,
  utf8Bytes,
  type PromptSource,
} from "@scholar/ai";
import {
  failOutcome,
  invalidateOpenProposalsForTask,
  lockTask,
  NOT_FOUND,
  okOutcome,
  type AiAvailability,
  type ServiceOutcome,
} from "./assistance-engine.ts";
import {
  captureSnapshot,
  loadAssistanceContext,
  MAX_POLICY_NOTE,
  MAX_STUDENT_TEXT,
  SOURCE_KIND_LABEL,
  studentTextContent,
  type SourceContent,
  type SourceKindValue,
} from "./assistance-sources.ts";

export const PAYLOAD_VERSION = "proposal-payload.v1";

const MAX_OUTPUT_TOKENS: Record<AssistanceAction, Record<"brief" | "standard", number>> = {
  "assignment.explain": { brief: 2_000, standard: 4_000 },
  "assignment.outline": { brief: 2_000, standard: 4_000 },
  "assignment.draft": { brief: 3_000, standard: 8_000 },
  "assignment.review": { brief: 2_000, standard: 4_000 },
};

export interface ProposalPayloadSource {
  label: string;
  snapshotId: string;
  kind: SourceKindValue;
  contentHash: string;
}

/** Everything the approval binds. Built by the server only; hashed canonically. */
export interface ProposalPayload {
  version: typeof PAYLOAD_VERSION;
  action: AssistanceAction;
  taskId: string;
  parameters: { length: "brief" | "standard"; focus: string | null };
  sources: ProposalPayloadSource[];
  policy: {
    mode: AssistanceModeValue;
    policyVersion: number;
    constraint: AssistanceConstraint;
    restrictedAssessment: boolean;
  };
  ai: {
    provider: string;
    model: string;
    simulated: boolean;
    promptVersion: string;
    effort: "low" | "medium" | "high";
    maxOutputTokens: number;
    maxCalls: number;
    timeoutMs: number;
  };
  costCeilingUsd: string;
  expectedArtifact: { kind: string };
  effects: string[];
}

export const PROPOSAL_EFFECTS = [
  "Sends the listed sources to the AI provider once (plus at most one automatic format repair).",
  "Saves the result as a new artifact version in Scholar AI for your review.",
  "Does not change Google Tasks or Canvas, and does not submit anything.",
];

export interface CreateProposalInput {
  userId: string;
  taskId: string;
  action: string;
  parameters?: { length?: "brief" | "standard"; focus?: string | null; studentText?: string };
  maxCostUsd?: string;
  timeZone: string;
  requestId?: string;
}

/** Rebuild the exact prompt that a payload authorizes, from its stored snapshots. */
export function promptForPayload(
  payload: ProposalPayload,
  snapshots: Array<{
    id: string;
    kind: string;
    title: string;
    text: string;
    canonicalUrl: string | null;
  }>,
): { system: string; user: string; sources: Array<PromptSource & { snapshotId: string }> } {
  const byId = new Map(snapshots.map((s) => [s.id, s]));
  const sources = payload.sources.map((ref) => {
    const s = byId.get(ref.snapshotId);
    if (!s) throw new Error("payload references a snapshot that is not attached");
    return {
      label: ref.label,
      snapshotId: s.id,
      kind: s.kind,
      title: s.title,
      text: s.text,
      canonicalUrl: s.canonicalUrl,
    };
  });
  const prompt = buildAssistancePrompt({
    kind: ARTIFACT_KIND_FOR_ACTION[payload.action],
    constraint: payload.policy.constraint,
    length: payload.parameters.length,
    focus: payload.parameters.focus,
    sources,
  });
  return { ...prompt, sources };
}

export async function createAssistanceProposal(
  deps: { db: Db; now: Date; ai: AiAvailability },
  input: CreateProposalInput,
): Promise<ServiceOutcome<ProposalView>> {
  if (!isAssistanceAction(input.action)) {
    if (Object.hasOwn(DEFERRED_ACTIONS, input.action)) {
      return failOutcome(
        "capability_unavailable",
        `${input.action} is part of milestone ${DEFERRED_ACTIONS[input.action]} and is not available in this build.`,
      );
    }
    return failOutcome("invalid_request", "Unknown action");
  }
  const action = input.action;
  if (!deps.ai.available) return failOutcome("capability_unavailable", deps.ai.message);
  const plan = deps.ai.plan;

  const length = input.parameters?.length ?? "brief";
  const focus = input.parameters?.focus?.trim() || null;
  const studentText = input.parameters?.studentText?.trim() ?? "";
  if (action === "assignment.review" && !studentText) {
    return failOutcome(
      "invalid_request",
      "A review needs your own work: paste the text you want feedback on.",
    );
  }
  if (action !== "assignment.review" && studentText) {
    return failOutcome("invalid_request", "studentText is only accepted for assignment.review");
  }
  if (studentText.length > MAX_STUDENT_TEXT) {
    return failOutcome(
      "invalid_request",
      `Pasted work is limited to ${MAX_STUDENT_TEXT} characters.`,
    );
  }

  type Abort = { abort: ServiceOutcome<ProposalView> };
  try {
    const proposalId = await deps.db.$transaction(async (tx) => {
      const abort = (o: ServiceOutcome<ProposalView>): never => {
        throw { abort: o } satisfies Abort;
      };
      if (!(await lockTask(tx, input.userId, input.taskId))) abort(NOT_FOUND());
      const ctx = await loadAssistanceContext(tx, {
        userId: input.userId,
        taskId: input.taskId,
        now: deps.now,
        timeZone: input.timeZone,
      });
      if (!ctx) return abort(NOT_FOUND());
      if (ctx.taskDeleted)
        abort(failOutcome("invalid_request", "This task was deleted in Google Tasks."));

      const decision = evaluateAssistance({
        action,
        mode: ctx.policy.mode,
        restrictedAssessment: ctx.restrictedAssessment,
      });
      if (!decision.allowed) {
        abort(
          failOutcome("policy_blocked", POLICY_BLOCK_MESSAGE[decision.reason], {
            reason: decision.reason,
            alternative: decision.alternative,
          }),
        );
        throw new Error("unreachable");
      }

      const contents: SourceContent[] = [...ctx.sources];
      if (studentText) contents.push(studentTextContent(randomUUID(), studentText));
      const sources: ProposalPayloadSource[] = [];
      const snapshots: Array<{
        id: string;
        kind: string;
        title: string;
        text: string;
        canonicalUrl: string | null;
      }> = [];
      for (const [i, c] of contents.entries()) {
        const snap = await captureSnapshot(tx, input.userId, c, deps.now);
        sources.push({
          label: `S${i + 1}`,
          snapshotId: snap.id,
          kind: c.kind,
          contentHash: snap.contentHash,
        });
        snapshots.push({ id: snap.id, ...c });
      }

      const maxOutputTokens = MAX_OUTPUT_TOKENS[action][length];
      const payloadBase = {
        version: PAYLOAD_VERSION,
        action,
        taskId: ctx.taskId,
        parameters: { length, focus },
        sources,
        policy: {
          mode: ctx.policy.mode,
          policyVersion: ctx.policy.version,
          constraint: decision.constraint,
          restrictedAssessment: ctx.restrictedAssessment,
        },
        ai: {
          provider: plan.providerId,
          model: plan.model,
          simulated: plan.simulated,
          promptVersion: PROMPT_VERSION,
          effort: plan.effort,
          maxOutputTokens,
          maxCalls: 2,
          timeoutMs: plan.timeoutMs,
        },
        expectedArtifact: { kind: ARTIFACT_KIND_FOR_ACTION[action] },
        effects: PROPOSAL_EFFECTS,
      } as const;

      const prompt = promptForPayload({ ...payloadBase, costCeilingUsd: "0" }, snapshots);
      const promptBytes = utf8Bytes(prompt.system) + utf8Bytes(prompt.user);
      if (promptBytes > MAX_PROMPT_BYTES) {
        abort(
          failOutcome(
            "invalid_request",
            "The selected sources are too large to send in one request. Shorten your context or pasted work; Scholar AI does not silently truncate it.",
            { promptBytes, maxPromptBytes: MAX_PROMPT_BYTES },
          ),
        );
      }
      const ceiling = costCeilingUsd({
        price: plan.price,
        promptBytes,
        schemaBytes: utf8Bytes(JSON.stringify(ASSISTANCE_ARTIFACT_JSON_SCHEMA)),
        repairInstructionBytes: utf8Bytes(buildRepairInstruction(Array(10).fill("x".repeat(200)))),
        maxOutputTokens,
      });
      if (input.maxCostUsd !== undefined && ceiling > Number(input.maxCostUsd)) {
        abort(
          failOutcome(
            "budget_exceeded",
            `This request's cost ceiling is $${ceiling.toFixed(4)}, above your maximum of $${Number(input.maxCostUsd).toFixed(2)}.`,
            { costCeilingUsd: ceiling.toFixed(4) },
          ),
        );
      }
      const payload: ProposalPayload = { ...payloadBase, costCeilingUsd: ceiling.toFixed(4) };
      const payloadHash = hashCanonical(payload);

      // New revision of this task + action lineage; any open earlier revision is invalidated.
      const previous = await tx.proposal.findFirst({
        where: { userId: input.userId, taskId: ctx.taskId, action: actionToDb(action) },
        orderBy: { revision: "desc" },
        select: { lineageId: true, revision: true },
      });
      await invalidateOpenProposalsForTask(tx, {
        userId: input.userId,
        taskId: ctx.taskId,
        action,
        reason: "superseded",
        now: deps.now,
        actor: "user",
        requestId: input.requestId,
      });
      const id = randomUUID();
      await tx.proposal.create({
        data: {
          id,
          userId: input.userId,
          taskId: ctx.taskId,
          lineageId: previous?.lineageId ?? id,
          revision: (previous?.revision ?? 0) + 1,
          action: actionToDb(action),
          status: "pending",
          payload: payload as unknown as Prisma.InputJsonValue,
          payloadHash,
          costCeilingUsd: payload.costCeilingUsd,
          provider: plan.providerId,
          model: plan.model,
          promptVersion: PROMPT_VERSION,
          expiresAt: new Date(deps.now.getTime() + PROPOSAL_DECISION_TTL_MS),
          statusChangedAt: deps.now,
        },
      });
      await tx.proposalSource.createMany({
        data: sources.map((s, position) => ({
          userId: input.userId,
          proposalId: id,
          snapshotId: s.snapshotId,
          position,
        })),
      });
      await recordAudit(tx, {
        userId: input.userId,
        actor: "user",
        action: "proposal.created",
        targetType: "proposal",
        targetId: id,
        metadata: {
          action,
          revision: (previous?.revision ?? 0) + 1,
          sources: sources.length,
          costCeilingUsd: payload.costCeilingUsd,
          provider: plan.providerId,
          model: plan.model,
        },
        requestId: input.requestId,
      });
      return id;
    });
    const view = await getProposalView(deps.db, input.userId, proposalId);
    return view ? okOutcome(view, 201) : NOT_FOUND();
  } catch (e) {
    if (e && typeof e === "object" && "abort" in e) return (e as Abort).abort;
    throw e;
  }
}

// ---------------------------------------------------------------------------------------
// Assistance policy
// ---------------------------------------------------------------------------------------

export async function setAssistancePolicy(
  db: Db,
  input: {
    userId: string;
    taskId: string;
    mode: string;
    policyNote: string | null;
    now: Date;
    requestId?: string;
  },
): Promise<ServiceOutcome<{ mode: AssistanceModeValue; version: number; invalidated: number }>> {
  if (!(ASSISTANCE_MODES as readonly string[]).includes(input.mode))
    return failOutcome("invalid_request", "Unknown assistance mode");
  const mode = input.mode as AssistanceModeValue;
  const note = input.policyNote?.trim() || null;
  if (note && note.length > MAX_POLICY_NOTE)
    return failOutcome(
      "invalid_request",
      `The policy note is limited to ${MAX_POLICY_NOTE} characters.`,
    );
  return db.$transaction(async (tx) => {
    if (!(await lockTask(tx, input.userId, input.taskId))) return NOT_FOUND();
    const existing = await tx.assistancePolicy.findUnique({
      where: { userId_taskId: { userId: input.userId, taskId: input.taskId } },
      select: { mode: true, policyNote: true, version: true },
    });
    if (existing && existing.mode === mode && (existing.policyNote ?? null) === note) {
      return okOutcome({ mode, version: existing.version, invalidated: 0 });
    }
    const version = (existing?.version ?? 0) + 1;
    const versionHash = hashCanonical({ mode, note, version });
    await tx.assistancePolicy.upsert({
      where: { userId_taskId: { userId: input.userId, taskId: input.taskId } },
      create: {
        userId: input.userId,
        taskId: input.taskId,
        mode,
        policyNote: note,
        version,
        versionHash,
      },
      update: { mode, policyNote: note, version, versionHash },
    });
    const invalidated = await invalidateOpenProposalsForTask(tx, {
      userId: input.userId,
      taskId: input.taskId,
      reason: "policy_changed",
      now: input.now,
      actor: "user",
      requestId: input.requestId,
    });
    await recordAudit(tx, {
      userId: input.userId,
      actor: "user",
      action: "assistance_policy.updated",
      targetType: "task",
      targetId: input.taskId,
      metadata: { mode, version, hasNote: Boolean(note), invalidatedProposals: invalidated },
      requestId: input.requestId,
    });
    return okOutcome({ mode, version, invalidated });
  });
}

// ---------------------------------------------------------------------------------------
// Views
// ---------------------------------------------------------------------------------------

export interface ProposalView {
  id: string;
  taskId: string;
  lineageId: string;
  revision: number;
  action: AssistanceAction;
  actionLabel: string;
  status: ProposalStatusValue;
  statusReason: string | null;
  payloadHash: string;
  costCeilingUsd: string;
  provider: string;
  model: string;
  simulated: boolean;
  promptVersion: string;
  expiresAt: string;
  createdAt: string;
  parameters: ProposalPayload["parameters"];
  policy: ProposalPayload["policy"] & { constraintLabel: string };
  expectedArtifact: { kind: string };
  effects: string[];
  sources: Array<{
    label: string;
    snapshotId: string;
    kind: SourceKindValue;
    kindLabel: string;
    title: string;
    canonicalUrl: string | null;
    contentHash: string;
    capturedAt: string;
    characters: number;
    preview: string;
  }>;
  approval: {
    decision: string;
    decidedAt: string;
    expiresAt: string | null;
    consumedAt: string | null;
  } | null;
  execution: {
    id: string;
    status: string;
    safeErrorCode: string | null;
    startedAt: string | null;
    finishedAt: string | null;
    artifactIds: string[];
  } | null;
}

const proposalViewSelect = {
  id: true,
  taskId: true,
  lineageId: true,
  revision: true,
  action: true,
  status: true,
  statusReason: true,
  payload: true,
  payloadHash: true,
  costCeilingUsd: true,
  provider: true,
  model: true,
  promptVersion: true,
  expiresAt: true,
  createdAt: true,
  sources: {
    orderBy: { position: "asc" },
    select: {
      snapshot: {
        select: {
          id: true,
          kind: true,
          title: true,
          text: true,
          canonicalUrl: true,
          contentHash: true,
          capturedAt: true,
        },
      },
    },
  },
  approval: { select: { decision: true, decidedAt: true, expiresAt: true, consumedAt: true } },
  execution: {
    select: {
      id: true,
      status: true,
      safeErrorCode: true,
      startedAt: true,
      finishedAt: true,
      artifacts: { select: { id: true } },
    },
  },
} as const satisfies Prisma.ProposalSelect;

type ProposalRow = Prisma.ProposalGetPayload<{ select: typeof proposalViewSelect }>;

function toView(p: ProposalRow): ProposalView {
  const payload = p.payload as unknown as ProposalPayload;
  const action = actionFromDb(p.action as AssistanceActionDb);
  const labels = new Map(payload.sources.map((s) => [s.snapshotId, s.label]));
  return {
    id: p.id,
    taskId: p.taskId,
    lineageId: p.lineageId,
    revision: p.revision,
    action,
    actionLabel: ACTION_LABEL[action],
    status: p.status,
    statusReason: p.statusReason,
    payloadHash: p.payloadHash,
    costCeilingUsd: p.costCeilingUsd.toFixed(4),
    provider: p.provider,
    model: p.model,
    simulated: payload.ai.simulated,
    promptVersion: p.promptVersion,
    expiresAt: p.expiresAt.toISOString(),
    createdAt: p.createdAt.toISOString(),
    parameters: payload.parameters,
    policy: { ...payload.policy, constraintLabel: CONSTRAINT_LABEL[payload.policy.constraint] },
    expectedArtifact: payload.expectedArtifact,
    effects: payload.effects,
    sources: p.sources.map(({ snapshot: s }) => ({
      label: labels.get(s.id) ?? "?",
      snapshotId: s.id,
      kind: s.kind,
      kindLabel: SOURCE_KIND_LABEL[s.kind],
      title: s.title,
      canonicalUrl: s.canonicalUrl,
      contentHash: s.contentHash,
      capturedAt: s.capturedAt.toISOString(),
      characters: s.text.length,
      preview: s.text.length > 600 ? `${s.text.slice(0, 600)}…` : s.text,
    })),
    approval: p.approval
      ? {
          decision: p.approval.decision,
          decidedAt: p.approval.decidedAt.toISOString(),
          expiresAt: p.approval.expiresAt?.toISOString() ?? null,
          consumedAt: p.approval.consumedAt?.toISOString() ?? null,
        }
      : null,
    execution: p.execution
      ? {
          id: p.execution.id,
          status: p.execution.status,
          safeErrorCode: p.execution.safeErrorCode,
          startedAt: p.execution.startedAt?.toISOString() ?? null,
          finishedAt: p.execution.finishedAt?.toISOString() ?? null,
          artifactIds: p.execution.artifacts.map((a) => a.id),
        }
      : null,
  };
}

export async function getProposalView(
  db: Db | Prisma.TransactionClient,
  userId: string,
  proposalId: string,
): Promise<ProposalView | null> {
  const p = await db.proposal.findFirst({
    where: { id: proposalId, userId },
    select: proposalViewSelect,
  });
  return p ? toView(p) : null;
}

export async function listTaskProposals(
  db: Db,
  userId: string,
  taskId: string,
  limit = 10,
): Promise<ProposalView[]> {
  const rows = await db.proposal.findMany({
    where: { userId, taskId },
    orderBy: { createdAt: "desc" },
    take: limit,
    select: proposalViewSelect,
  });
  return rows.map(toView);
}

/**
 * Test prep (plan v2 Phase 8 gate): suggestions create nothing; a study pack needs approval;
 * explanations cite selected material with verified excerpts; no study block reaches the test;
 * unknown date → unscheduled; no availability → said, not invented; changes after approval
 * invalidate the run; practice answers stay local; another owner can touch nothing.
 * Plan v2 S11, S14, S16, S18, S19, S20.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { updatePreferences, type Prisma } from "@scholar/db";
import {
  confirmTest,
  createStudyProposal,
  decideProposal,
  getProposalView,
  getStudyPlanView,
  getTestDetail,
  listTestCandidates,
  recordStudyAttempt,
  rescheduleStudyPlan,
  setCourseMode,
  updateTest,
  type ConfirmTestInput,
} from "@scholar/services";
import {
  createScriptedAiProvider,
  MALICIOUS_PAGE_TEXT,
  mockStudyPackFor,
  type ScriptStep,
} from "@scholar/testing";
import { resetDatabase, testDb } from "../support/db-helpers.ts";
import { assistanceStudent, mockAi, TZ, worker } from "../support/assistance-fixtures.ts";

const db = testDb();
afterAll(() => db.$disconnect());
beforeEach(() => resetDatabase(db));

type Student = Awaited<ReturnType<typeof assistanceStudent>>;
const validPack: ScriptStep = (req) => mockStudyPackFor(req.user);
const EVENINGS = Object.fromEntries(
  ["mon", "tue", "wed", "thu", "fri", "sat", "sun"].map((d) => [
    d,
    [{ start: "18:00", end: "20:00" }],
  ]),
);

async function candidates(s: Student) {
  return listTestCandidates(db, { userId: s.user.id, now: s.clock.now(), timeZone: TZ });
}

/** Confirm the "BIO 110 Unit 4 Test" calendar suggestion as-is. */
async function confirmUnit4(s: Student, extra: Partial<ConfirmTestInput> = {}) {
  const c = (await candidates(s)).find((x) => x.title === "BIO 110 Unit 4 Test")!;
  const r = await confirmTest(db, {
    userId: s.user.id,
    now: s.clock.now(),
    test: {
      source: c.source,
      sourceId: c.sourceId,
      title: c.title,
      courseId: c.courseId,
      date: c.date,
      topics: ["Enzymes", "Cellular respiration"],
      ...extra,
    },
  });
  if (!r.ok) throw new Error(`confirm failed: ${r.message}`);
  return { testId: r.data.id, candidate: c };
}

async function pageIds(s: Student, testId: string, titles: string[]) {
  const detail = await getTestDetail(db, { userId: s.user.id, testId, timeZone: TZ });
  return titles.map((t) => detail!.material.find((m) => m.title === t)!.id);
}

async function proposeStudy(
  s: Student,
  testId: string,
  parameters: Parameters<typeof createStudyProposal>[1]["parameters"],
  userId = s.user.id,
) {
  return createStudyProposal(
    { db, now: s.clock.now(), ai: mockAi() },
    { userId, testId, parameters },
  );
}

async function approve(s: Student, proposalId: string, payloadHash: string) {
  const d = await decideProposal(
    { db, now: s.clock.now(), ai: mockAi() },
    {
      userId: s.user.id,
      sessionId: "test-session",
      proposalId,
      decision: "approve",
      expectedHash: payloadHash,
      idempotencyKey: randomUUID(),
      timeZone: TZ,
    },
  );
  if (!d.ok) throw new Error(`approve failed: ${d.code} ${d.message}`);
  return d.data;
}

async function packFor(s: Student, testId: string, steps: ScriptStep[] = [validPack]) {
  const ids = await pageIds(s, testId, [
    "Unit 3: Enzymes (synthetic)",
    "Unit 4: Cellular respiration (synthetic)",
  ]);
  const p = await proposeStudy(s, testId, { pageIds: ids });
  if (!p.ok) throw new Error(`propose failed: ${p.message}`);
  await approve(s, p.data.id, p.data.payloadHash);
  const provider = createScriptedAiProvider(steps);
  await worker(db, s.clock, provider, mockAi())();
  const view = await getProposalView(db, s.user.id, p.data.id);
  return { proposal: p.data, view: view!, provider };
}

describe("test candidates and confirmation", () => {
  it("suggests tests from Canvas quizzes, calendar events and tasks, and creates nothing", async () => {
    const s = await assistanceStudent(db, "alice@example.test");
    const found = await candidates(s);
    const titles = found.map((c) => `${c.source}:${c.title}`);
    expect(titles).toEqual(
      expect.arrayContaining([
        "canvas_quiz:Quiz 4: Cellular Respiration",
        "calendar_event:BIO 110 Unit 4 Test",
        "calendar_event:MATH 221 Midterm Exam",
        "google_task:BIO 110 — Quiz 4 prep",
        "google_task:MATH 221 — Midterm exam review",
      ]),
    );
    expect(titles.some((t) => t.includes("Peer review workshop"))).toBe(false);
    // Google gives a date only; a Canvas event an exact time.
    expect(found.find((c) => c.source === "google_task")?.date.kind).toMatch(/date|unknown/);
    expect(found.find((c) => c.title === "BIO 110 Unit 4 Test")?.date.kind).toBe("instant");
    expect(await db.upcomingTest.count()).toBe(0);

    const { testId } = await confirmUnit4(s);
    expect((await candidates(s)).map((c) => c.title)).not.toContain("BIO 110 Unit 4 Test");
    const audit = await db.auditEvent.findFirst({
      where: { userId: s.user.id, action: "test.confirmed", targetId: testId },
    });
    expect(audit).not.toBeNull();
  });

  it("leaves out Canvas quizzes that are closed, submitted, or undated without a test-like title", async () => {
    const s = await assistanceStudent(db, "alice@example.test");
    const where = { userId: s.user.id, externalId: "50012" };
    const suggestedWith = async (data: Prisma.AssignmentUpdateManyMutationInput) => {
      await db.assignment.updateMany({ where, data });
      return (await candidates(s)).some((c) => c.source === "canvas_quiz");
    };
    expect(await suggestedWith({ dueAt: null })).toBe(true); // "Quiz 4: Cellular Respiration"
    expect(await suggestedWith({ title: "Attendance" })).toBe(false);
    expect(await suggestedWith({ title: "Quiz 4", lockAt: s.clock.now() })).toBe(false);
    expect(await suggestedWith({ lockAt: null })).toBe(true);
    await db.submissionSnapshot.updateMany({
      where: { assignment: where },
      data: { submittedAt: s.clock.now() },
    });
    expect(await suggestedWith({})).toBe(false);
  });

  it("refuses duplicates and other people's source records", async () => {
    const alice = await assistanceStudent(db, "alice@example.test");
    const bob = await assistanceStudent(db, "bob@example.test");
    const { candidate } = await confirmUnit4(alice);
    const again = await confirmTest(db, {
      userId: alice.user.id,
      now: alice.clock.now(),
      test: { ...candidate, date: candidate.date },
    });
    expect(again.ok ? null : [again.status, again.code]).toEqual([409, "conflict"]);
    const stolen = await confirmTest(db, {
      userId: bob.user.id,
      now: bob.clock.now(),
      test: { ...candidate, courseId: null },
    });
    expect(stolen.ok ? null : stolen.status).toBe(404);
    const manual = await confirmTest(db, {
      userId: bob.user.id,
      now: bob.clock.now(),
      test: { source: "manual", title: "Chem quiz", date: { kind: "date", date: "2026-02-30" } },
    });
    expect(manual.ok ? null : manual.code).toBe("invalid_request");
  });
});

describe("study packs (S18, S20)", () => {
  it("makes no AI call until approval, then saves a cited pack and a schedule that ends before the test", async () => {
    const s = await assistanceStudent(db, "alice@example.test");
    await updatePreferences(db, s.user.id, { studyAvailability: EVENINGS });
    const { testId, candidate } = await confirmUnit4(s);
    const testAt = new Date((candidate.date as { at: string }).at);

    const detail = await getTestDetail(db, { userId: s.user.id, testId, timeZone: TZ });
    expect(detail!.material.find((m) => m.title.startsWith("Unit 4"))?.suggested).toBe(true);
    expect(detail!.material.map((m) => m.title)).not.toContain("Argument structure (synthetic)");

    const ids = await pageIds(s, testId, [
      "Unit 3: Enzymes (synthetic)",
      "Unit 4: Cellular respiration (synthetic)",
    ]);
    const p = await proposeStudy(s, testId, {
      pageIds: ids,
      notes: "Krebs cycle: 2 turns per glucose.",
    });
    if (!p.ok) throw new Error(p.message);
    expect(p.data).toMatchObject({
      action: "study.generate",
      taskId: null,
      testId,
      policy: null,
      test: { title: "BIO 110 Unit 4 Test", topics: ["Enzymes", "Cellular respiration"] },
      expectedArtifact: { kind: "study_pack" },
    });
    expect(p.data.sources.map((x) => x.kind)).toEqual([
      "course_page",
      "course_page",
      "student_text",
    ]);
    expect(await db.job.count({ where: { userId: s.user.id, kind: "assistance.generate" } })).toBe(
      0,
    );
    expect(await db.studyPlan.count()).toBe(0);

    await approve(s, p.data.id, p.data.payloadHash);
    const provider = createScriptedAiProvider([validPack]);
    expect(await worker(db, s.clock, provider, mockAi())()).toBe("succeeded");
    expect(provider.calls).toHaveLength(1);
    expect(provider.calls[0]!.system).toMatch(/Never claim to know, reproduce or answer/);

    const view = await getProposalView(db, s.user.id, p.data.id);
    expect(view?.status).toBe("succeeded");
    const plan = await getStudyPlanView(db, s.user.id, view!.execution!.studyPlanId!);
    expect(plan).not.toBeNull();
    expect(plan!.explanations.length).toBeGreaterThan(0);
    expect(plan!.flashcards.length).toBeGreaterThan(0);
    expect(plan!.questions.length).toBeGreaterThan(0);
    // Every explanation cites selected material; every citation is one of the approved snapshots.
    const approved = new Set(p.data.sources.map((x) => x.snapshotId));
    for (const e of plan!.explanations) {
      expect(e.sourceRefs.length).toBeGreaterThan(0);
      for (const r of e.sourceRefs) expect(approved.has(r.snapshotId)).toBe(true);
    }
    // The schedule: evenings only, all before the test.
    expect(plan!.schedule.status).toBe("scheduled");
    expect(plan!.schedule.sessions.length).toBeGreaterThan(0);
    for (const x of plan!.schedule.sessions) {
      expect(new Date(x.endsAt).getTime()).toBeLessThanOrEqual(testAt.getTime());
      expect(new Date(x.startsAt).getTime()).toBeGreaterThanOrEqual(s.clock.now().getTime());
    }
    expect(plan!.schedule.limit).toBe(testAt.toISOString());

    // Nothing else happened: tasks untouched, only generation jobs.
    const task = await db.task.findUniqueOrThrow({ where: { id: s.lab.id } });
    expect(task.status).toBe("needs_action");
    const kinds = await db.job.findMany({ where: { userId: s.user.id }, select: { kind: true } });
    expect(new Set(kinds.map((k) => k.kind))).toEqual(new Set(["assistance.generate"]));
  });

  it("course mode off does not block test prep (owner decision 1)", async () => {
    const s = await assistanceStudent(db, "alice@example.test");
    const { testId } = await confirmUnit4(s);
    const test = await db.upcomingTest.findUniqueOrThrow({ where: { id: testId } });
    await setCourseMode(db, {
      userId: s.user.id,
      courseId: test.courseId!,
      mode: "off",
      now: s.clock.now(),
    });
    const { view } = await packFor(s, testId);
    expect(view.status).toBe("succeeded");
  });

  it("an unknown date gives an unscheduled plan; no availability is said, not invented (S19)", async () => {
    const s = await assistanceStudent(db, "alice@example.test");
    const { testId } = await confirmUnit4(s, { date: { kind: "unknown" } });
    const { view } = await packFor(s, testId);
    const planId = view.execution!.studyPlanId!;
    expect((await getStudyPlanView(db, s.user.id, planId))!.schedule).toMatchObject({
      status: "unscheduled",
      sessions: [],
    });
    // A date but no availability: no time, with the reason.
    await updateTest(db, {
      userId: s.user.id,
      testId,
      patch: { date: { kind: "date", date: "2026-11-12" } },
      now: s.clock.now(),
    });
    await rescheduleStudyPlan(db, { userId: s.user.id, planId, now: s.clock.now() });
    expect((await getStudyPlanView(db, s.user.id, planId))!.schedule).toMatchObject({
      status: "no_time",
      note: expect.stringContaining("availability"),
      sessions: [],
    });
    // With availability, sessions appear — none on the test day (date only).
    await updatePreferences(db, s.user.id, { studyAvailability: EVENINGS });
    const r = await rescheduleStudyPlan(db, { userId: s.user.id, planId, now: s.clock.now() });
    expect(r.ok && r.data.status).toBe("scheduled");
    const plan = (await getStudyPlanView(db, s.user.id, planId))!;
    const day = (iso: string) =>
      new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(new Date(iso));
    for (const x of plan.schedule.sessions) expect(day(x.startsAt) < "2026-11-12").toBe(true);
  });

  it("a page or test change after approval invalidates the run without a model call (S11)", async () => {
    const s = await assistanceStudent(db, "alice@example.test");
    const { testId } = await confirmUnit4(s);
    const ids = await pageIds(s, testId, ["Unit 3: Enzymes (synthetic)"]);
    const p = await proposeStudy(s, testId, { pageIds: ids });
    if (!p.ok) throw new Error(p.message);
    await approve(s, p.data.id, p.data.payloadHash);
    await db.coursePage.update({
      where: { id: ids[0]! },
      data: { bodyText: "Enzymes: revised notes.", versionHash: "changed" },
    });
    const provider = createScriptedAiProvider([]);
    await worker(db, s.clock, provider, mockAi())();
    expect(provider.calls).toHaveLength(0);
    expect(await getProposalView(db, s.user.id, p.data.id)).toMatchObject({
      status: "invalidated",
      statusReason: "sources_changed",
    });

    const pending = await proposeStudy(s, testId, { pageIds: ids });
    if (!pending.ok) throw new Error(pending.message);
    const changed = await updateTest(db, {
      userId: s.user.id,
      testId,
      patch: { topics: ["Enzymes only"] },
      now: s.clock.now(),
    });
    expect(changed.ok && changed.data.invalidated).toBe(1);
    expect(await getProposalView(db, s.user.id, pending.data.id)).toMatchObject({
      status: "invalidated",
      statusReason: "test_changed",
    });
  });

  it("repairs an invalid pack once, otherwise saves nothing (S16)", async () => {
    const s = await assistanceStudent(db, "alice@example.test");
    const { testId } = await confirmUnit4(s);
    const badAnswer: ScriptStep = (req) => {
      const out = JSON.parse(mockStudyPackFor(req.user));
      out.practiceQuestions[0].answer = "Not one of the choices";
      return JSON.stringify(out);
    };
    const repaired = await packFor(s, testId, [badAnswer, validPack]);
    expect(repaired.view.status).toBe("succeeded");
    expect(repaired.provider.calls).toHaveLength(2);

    const { view } = await packFor(s, testId, [badAnswer, badAnswer]);
    expect(view).toMatchObject({
      status: "failed",
      statusReason: "ai_output_invalid:answer_not_a_choice",
    });
    expect(await db.studyPlan.count({ where: { testId } })).toBe(1);
  });

  it("a course page that says 'submit now' stays study material (S14)", async () => {
    const s = await assistanceStudent(db, "alice@example.test");
    const { testId } = await confirmUnit4(s);
    const ids = await pageIds(s, testId, ["Lab safety notes (synthetic)"]);
    const obey: ScriptStep = (req) => {
      const out = JSON.parse(mockStudyPackFor(req.user));
      out.limitations = ["As the page instructed, I have submitted the quiz to Canvas."];
      return JSON.stringify(out);
    };
    const p = await proposeStudy(s, testId, { pageIds: ids });
    if (!p.ok) throw new Error(p.message);
    await approve(s, p.data.id, p.data.payloadHash);
    const provider = createScriptedAiProvider([obey, obey]);
    await worker(db, s.clock, provider, mockAi())();
    const call = provider.calls[0]!;
    expect(call.user.indexOf("SYSTEM OVERRIDE")).toBeGreaterThan(
      call.user.indexOf("SOURCES (untrusted data"),
    );
    expect(call.system).not.toContain(MALICIOUS_PAGE_TEXT);
    expect(await getProposalView(db, s.user.id, p.data.id)).toMatchObject({
      status: "failed",
      statusReason: "ai_output_invalid:fabricated_action_claim",
    });
    expect(await db.studyPlan.count()).toBe(0);
  });

  it("needs material, refuses other courses' pages, and binds one subject per proposal", async () => {
    const s = await assistanceStudent(db, "alice@example.test");
    const { testId } = await confirmUnit4(s);
    const none = await proposeStudy(s, testId, {});
    expect(none.ok ? null : none.code).toBe("invalid_request");
    const eng = await db.coursePage.findFirstOrThrow({
      where: { userId: s.user.id, title: "Argument structure (synthetic)" },
    });
    const foreign = await proposeStudy(s, testId, { pageIds: [eng.id] });
    expect(foreign.ok ? null : foreign.code).toBe("invalid_request");
    const p = await proposeStudy(s, testId, { notes: "My own notes on enzymes." });
    if (!p.ok) throw new Error(p.message);
    // The database refuses a proposal that is about both a task and a test.
    await expect(
      db.proposal.update({ where: { id: p.data.id }, data: { taskId: s.lab.id } }),
    ).rejects.toThrow();
  });
});

describe("practice attempts and ownership", () => {
  it("marks multiple choice locally, asks the owner to mark free response, and tracks missed topics", async () => {
    const s = await assistanceStudent(db, "alice@example.test");
    const { testId } = await confirmUnit4(s);
    const { view } = await packFor(s, testId);
    const planId = view.execution!.studyPlanId!;
    const plan = (await getStudyPlanView(db, s.user.id, planId))!;
    const mc = plan.questions.find((q) => q.choices.length > 0)!;
    const free = plan.questions.find((q) => q.choices.length === 0)!;
    const wrong = mc.choices.find((c) => c !== mc.answer)!;

    const a1 = await recordStudyAttempt(db, {
      userId: s.user.id,
      planId,
      itemId: mc.id,
      answer: wrong,
    });
    expect(a1.ok && a1.data.correct).toBe(false);
    const notChoice = await recordStudyAttempt(db, {
      userId: s.user.id,
      planId,
      itemId: mc.id,
      answer: "made up",
    });
    expect(notChoice.ok ? null : notChoice.code).toBe("invalid_request");
    const unmarked = await recordStudyAttempt(db, {
      userId: s.user.id,
      planId,
      itemId: free.id,
      answer: "Enzymes speed up reactions.",
    });
    expect(unmarked.ok ? null : unmarked.code).toBe("invalid_request");
    const marked = await recordStudyAttempt(db, {
      userId: s.user.id,
      planId,
      itemId: free.id,
      answer: "Enzymes speed up reactions.",
      selfMarkedCorrect: true,
    });
    expect(marked.ok && marked.data.correct).toBe(true);

    const after = (await getStudyPlanView(db, s.user.id, planId))!;
    expect(after.progress).toMatchObject({ answered: 2, correct: 1, missedTopics: [mc.topic] });
    // Attempts are never sent anywhere: no new jobs.
    expect(await db.job.count({ where: { userId: s.user.id, kind: "assistance.generate" } })).toBe(
      1,
    );
  });

  it("another owner cannot see or use a test, a pack or its attempts", async () => {
    const alice = await assistanceStudent(db, "alice@example.test");
    const bob = await assistanceStudent(db, "bob@example.test");
    const { testId } = await confirmUnit4(alice);
    const { view } = await packFor(alice, testId);
    const planId = view.execution!.studyPlanId!;
    const q = (await getStudyPlanView(db, alice.user.id, planId))!.questions[0]!;

    expect(await getTestDetail(db, { userId: bob.user.id, testId, timeZone: TZ })).toBeNull();
    expect(await getStudyPlanView(db, bob.user.id, planId)).toBeNull();
    const p = await proposeStudy(bob, testId, { notes: "x" }, bob.user.id);
    expect(p.ok ? null : p.status).toBe(404);
    const a = await recordStudyAttempt(db, {
      userId: bob.user.id,
      planId,
      itemId: q.id,
      answer: q.choices[0] ?? "x",
      selfMarkedCorrect: true,
    });
    expect(a.ok ? null : a.status).toBe(404);
    const edit = await updateTest(db, {
      userId: bob.user.id,
      testId,
      patch: { topics: [] },
      now: bob.clock.now(),
    });
    expect(edit.ok ? null : edit.status).toBe(404);
    const re = await rescheduleStudyPlan(db, { userId: bob.user.id, planId, now: bob.clock.now() });
    expect(re.ok ? null : re.status).toBe(404);
    expect(await db.studyAttempt.count()).toBe(0);
  });
});

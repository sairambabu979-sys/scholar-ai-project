/**
 * Test prep (SCHOLAR_AI_PLAN.md v2 §4.5, §8): test candidates, owner-confirmed tests, material
 * selection, study-pack proposals behind the same approvals and spending limits, plan views,
 * rescheduling and local practice attempts.
 *
 * Course modes do not apply here (owner decision 1: "off" blocks assignment help only). The
 * open-quiz rule still holds: the pack is study material and new practice questions, and the
 * prompt forbids claiming to know or answer the real test.
 */
import { randomUUID } from "node:crypto";
import { recordAudit, type Db, type Prisma } from "@scholar/db";
import {
  MATERIAL_BUDGET,
  PROPOSAL_DECISION_TTL_MS,
  computeStudySchedule,
  dateOnlyToDbDate,
  dbDateToDateOnly,
  formatDateOnly,
  formatInstant,
  hashCanonical,
  isValidDateOnly,
  looksLikeTest,
  parseAvailability,
  selectCourseMaterial,
  todayInTimeZone,
  type DateOnly,
  type TestDate,
} from "@scholar/domain";
import {
  MAX_PROMPT_BYTES,
  STUDY_PACK_JSON_SCHEMA,
  STUDY_PROMPT_VERSION,
  buildRepairInstruction,
  buildStudyPrompt,
  costCeilingUsd,
  utf8Bytes,
  type PromptSource,
  type ValidatedStudyPack,
} from "@scholar/ai";
import {
  closeOpenProposal,
  failOutcome,
  NOT_FOUND,
  okOutcome,
  type AiAvailability,
  type ServiceOutcome,
} from "./assistance-engine.ts";
import {
  captureSnapshot,
  contentHashOf,
  coursePageContent,
  MAX_STUDENT_TEXT,
  studentTextContent,
  type SourceContent,
} from "./assistance-sources.ts";
import {
  getProposalView,
  type ProposalPayloadSource,
  type ProposalView,
} from "./assistance-proposals.ts";

export const STUDY_ACTION = "study.generate" as const;
export const STUDY_PAYLOAD_VERSION = "study-payload.v1" as const;
export const MAX_STUDY_SOURCES = 12;
export const MAX_TOPICS = 12;

export type TestDateJson =
  { kind: "instant"; at: string } | { kind: "date"; date: DateOnly } | { kind: "unknown" };

/** Everything a study-pack approval binds. Built by the server only; hashed canonically. */
export interface StudyPayload {
  version: typeof STUDY_PAYLOAD_VERSION;
  action: typeof STUDY_ACTION;
  testId: string;
  parameters: { length: "brief" | "standard" };
  test: {
    title: string;
    date: TestDateJson;
    topics: string[];
    courseId: string | null;
    courseName: string | null;
  };
  sources: ProposalPayloadSource[];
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
  expectedArtifact: { kind: "study_pack" };
  effects: string[];
}

export const STUDY_EFFECTS = [
  "Sends the listed course material and notes to the AI provider once (plus at most one automatic format repair).",
  "Saves a study pack (explanations, flashcards, practice quiz) in DoMyDamnHW; the schedule is computed locally from your availability.",
  "Does not change Google Tasks or Canvas, does not open or answer any Canvas quiz, and does not submit anything.",
];

const MAX_OUTPUT_TOKENS = { brief: 6_000, standard: 12_000 } as const;

export const isStudyPayload = (p: unknown): p is StudyPayload =>
  typeof p === "object" && p !== null && (p as { action?: unknown }).action === STUDY_ACTION;

// ---------------------------------------------------------------------------------------
// Dates
// ---------------------------------------------------------------------------------------

export function testDateOf(row: { startsAt: Date | null; testDate: Date | null }): TestDate {
  if (row.startsAt) return { kind: "instant", at: row.startsAt };
  if (row.testDate) return { kind: "date", date: dbDateToDateOnly(row.testDate) };
  return { kind: "unknown" };
}

export function testDateJson(d: TestDate): TestDateJson {
  if (d.kind === "instant") return { kind: "instant", at: d.at.toISOString() };
  return d;
}

export function testDateLabel(d: TestDateJson, tz: string): string {
  if (d.kind === "instant") return formatInstant(new Date(d.at), tz);
  if (d.kind === "date") return `${formatDateOnly(d.date)} (time unknown)`;
  return "Date unknown";
}

function parseTestDateInput(
  d: TestDateJson,
): { ok: true; startsAt: Date | null; testDate: Date | null } | { ok: false; message: string } {
  if (d.kind === "unknown") return { ok: true, startsAt: null, testDate: null };
  if (d.kind === "date") {
    if (!isValidDateOnly(d.date)) return { ok: false, message: "The date must be YYYY-MM-DD." };
    return { ok: true, startsAt: null, testDate: dateOnlyToDbDate(d.date) };
  }
  const at = new Date(d.at);
  if (Number.isNaN(at.getTime())) return { ok: false, message: "The time is not valid." };
  return { ok: true, startsAt: at, testDate: null };
}

const cleanTopics = (topics: string[]) =>
  [...new Set(topics.map((t) => t.trim().replace(/\s+/g, " ")).filter(Boolean))]
    .slice(0, MAX_TOPICS)
    .map((t) => t.slice(0, 120));

// ---------------------------------------------------------------------------------------
// Candidates (suggestions only; nothing is created)
// ---------------------------------------------------------------------------------------

export interface TestCandidate {
  source: "canvas_quiz" | "calendar_event" | "google_task";
  sourceId: string;
  title: string;
  courseId: string | null;
  courseName: string | null;
  date: TestDateJson;
  dateLabel: string;
  why: string;
}

const courseLabel = (c: { name: string; courseCode: string | null }) =>
  [c.courseCode, c.name].filter(Boolean).join(" — ");

export async function listTestCandidates(
  db: Db,
  input: { userId: string; now: Date; timeZone: string },
): Promise<TestCandidate[]> {
  const today = todayInTimeZone(input.now, input.timeZone);
  const confirmed = await db.upcomingTest.findMany({
    where: { userId: input.userId, sourceId: { not: null } },
    select: { source: true, sourceId: true },
  });
  const taken = new Set(confirmed.map((t) => `${t.source}:${t.sourceId}`));
  const out: TestCandidate[] = [];

  const quizzes = await db.assignment.findMany({
    where: {
      userId: input.userId,
      available: true,
      integration: { status: { not: "disconnected" } },
      OR: [{ isQuiz: true }, { submissionTypes: { has: "online_quiz" } }],
    },
    select: {
      id: true,
      title: true,
      dueAt: true,
      lockAt: true,
      submission: { select: { submittedAt: true } },
      course: { select: { id: true, name: true, courseCode: true } },
    },
  });
  for (const q of quizzes) {
    const closesAt = q.dueAt ?? q.lockAt;
    if (closesAt && closesAt.getTime() <= input.now.getTime()) continue;
    if (q.submission?.submittedAt) continue;
    // Teachers also use Canvas quizzes for attendance and practice; undated ones never expire.
    if (!q.dueAt && !looksLikeTest(q.title)) continue;
    const date: TestDateJson = q.dueAt
      ? { kind: "instant", at: q.dueAt.toISOString() }
      : { kind: "unknown" };
    out.push({
      source: "canvas_quiz",
      sourceId: q.id,
      title: q.title,
      courseId: q.course.id,
      courseName: courseLabel(q.course),
      date,
      dateLabel: testDateLabel(date, input.timeZone),
      why: "A Canvas quiz assignment (its due time is used as the test time).",
    });
  }

  const events = await db.calendarItem.findMany({
    where: {
      userId: input.userId,
      available: true,
      integration: { status: { not: "disconnected" } },
    },
    select: {
      id: true,
      title: true,
      startAt: true,
      allDayDate: true,
      course: { select: { id: true, name: true, courseCode: true } },
    },
  });
  for (const e of events) {
    if (!looksLikeTest(e.title)) continue;
    let date: TestDateJson;
    if (e.allDayDate) {
      const d = dbDateToDateOnly(e.allDayDate);
      if (d < today) continue;
      date = { kind: "date", date: d };
    } else if (e.startAt) {
      if (e.startAt.getTime() <= input.now.getTime()) continue;
      date = { kind: "instant", at: e.startAt.toISOString() };
    } else date = { kind: "unknown" };
    out.push({
      source: "calendar_event",
      sourceId: e.id,
      title: e.title,
      courseId: e.course.id,
      courseName: courseLabel(e.course),
      date,
      dateLabel: testDateLabel(date, input.timeZone),
      why: "A Canvas calendar event whose title mentions a test, exam, quiz or midterm.",
    });
  }

  const tasks = await db.task.findMany({
    where: {
      userId: input.userId,
      deleted: false,
      status: "needs_action",
      taskList: { selected: true },
      integration: { status: { not: "disconnected" } },
    },
    select: { id: true, title: true, dueDate: true },
  });
  for (const t of tasks) {
    if (!looksLikeTest(t.title)) continue;
    let date: TestDateJson = { kind: "unknown" };
    if (t.dueDate) {
      const d = dbDateToDateOnly(t.dueDate);
      if (d < today) continue;
      date = { kind: "date", date: d };
    }
    out.push({
      source: "google_task",
      sourceId: t.id,
      title: t.title,
      courseId: null,
      courseName: null,
      date,
      dateLabel: testDateLabel(date, input.timeZone),
      why: "A Google task whose title mentions a test, exam, quiz or midterm (Google gives a date only).",
    });
  }

  const at = (c: TestCandidate) =>
    c.date.kind === "instant"
      ? new Date(c.date.at).getTime()
      : c.date.kind === "date"
        ? new Date(`${c.date.date}T00:00:00Z`).getTime()
        : Number.MAX_SAFE_INTEGER;
  return out
    .filter((c) => !taken.has(`${c.source}:${c.sourceId}`))
    .sort((a, b) => at(a) - at(b) || a.title.localeCompare(b.title, "en"))
    .slice(0, 50);
}

// ---------------------------------------------------------------------------------------
// Confirmed tests
// ---------------------------------------------------------------------------------------

export interface ConfirmTestInput {
  source: "canvas_quiz" | "calendar_event" | "google_task" | "manual";
  sourceId?: string | null;
  title: string;
  courseId?: string | null;
  date: TestDateJson;
  topics?: string[];
}

export interface TestView {
  id: string;
  title: string;
  source: string;
  sourceId: string | null;
  course: { id: string; name: string } | null;
  date: TestDateJson;
  dateLabel: string;
  topics: string[];
  createdAt: string;
  plans: Array<{ id: string; version: number; createdAt: string; scheduleStatus: string }>;
}

async function ownsSource(
  db: Db | Prisma.TransactionClient,
  userId: string,
  source: ConfirmTestInput["source"],
  sourceId: string,
): Promise<boolean> {
  if (source === "canvas_quiz")
    return (await db.assignment.count({ where: { id: sourceId, userId } })) === 1;
  if (source === "calendar_event")
    return (await db.calendarItem.count({ where: { id: sourceId, userId } })) === 1;
  if (source === "google_task")
    return (await db.task.count({ where: { id: sourceId, userId } })) === 1;
  return false;
}

export async function confirmTest(
  db: Db,
  input: { userId: string; test: ConfirmTestInput; now: Date; requestId?: string },
): Promise<ServiceOutcome<{ id: string }>> {
  const t = input.test;
  const title = t.title.trim().replace(/\s+/g, " ").slice(0, 200);
  if (!title) return failOutcome("invalid_request", "Give the test a title.");
  const date = parseTestDateInput(t.date);
  if (!date.ok) return failOutcome("invalid_request", date.message);
  if (t.source === "manual" && t.sourceId)
    return failOutcome("invalid_request", "A manual test has no source record.");
  if (t.source !== "manual" && !t.sourceId)
    return failOutcome("invalid_request", "A suggested test needs its source record.");
  return db.$transaction(async (tx) => {
    if (t.sourceId && !(await ownsSource(tx, input.userId, t.source, t.sourceId)))
      return NOT_FOUND();
    if (t.courseId) {
      const c = await tx.course.count({ where: { id: t.courseId, userId: input.userId } });
      if (c !== 1) return NOT_FOUND();
    }
    if (t.sourceId) {
      const existing = await tx.upcomingTest.findFirst({
        where: { userId: input.userId, source: t.source, sourceId: t.sourceId },
        select: { id: true },
      });
      if (existing)
        return failOutcome("conflict", "This test is already confirmed.", { testId: existing.id });
    }
    const row = await tx.upcomingTest.create({
      data: {
        userId: input.userId,
        courseId: t.courseId ?? null,
        title,
        source: t.source,
        sourceId: t.sourceId ?? null,
        startsAt: date.startsAt,
        testDate: date.testDate,
        topics: cleanTopics(t.topics ?? []),
      },
      select: { id: true },
    });
    await recordAudit(tx, {
      userId: input.userId,
      actor: "user",
      action: "test.confirmed",
      targetType: "test",
      targetId: row.id,
      metadata: { source: t.source, dateKind: t.date.kind, topics: (t.topics ?? []).length },
      requestId: input.requestId,
    });
    return okOutcome({ id: row.id }, 201);
  });
}

/** Lock an owned test row (serializes proposal creation and test edits). */
export async function lockTest(
  tx: Prisma.TransactionClient,
  userId: string,
  testId: string,
): Promise<boolean> {
  const rows = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM tests WHERE id = ${testId}::uuid AND user_id = ${userId}::uuid FOR UPDATE`;
  return rows.length === 1;
}

/** Invalidate open study proposals for a test (its details changed, or a new revision). */
export async function invalidateOpenProposalsForTest(
  tx: Prisma.TransactionClient,
  input: {
    userId: string;
    testId: string;
    reason: string;
    now: Date;
    actor: "user" | "system" | "worker";
    requestId?: string;
  },
): Promise<number> {
  const open = await tx.$queryRaw<Array<{ id: string; status: "draft" | "pending" | "approved" }>>`
    SELECT id, status::text AS status FROM proposals
    WHERE user_id = ${input.userId}::uuid AND test_id = ${input.testId}::uuid
      AND status IN ('draft', 'pending', 'approved')
    FOR UPDATE`;
  let n = 0;
  for (const p of open)
    if (
      await closeOpenProposal(tx, { ...input, proposalId: p.id, from: p.status, to: "invalidated" })
    )
      n++;
  return n;
}

/** Change a test's title, date or topics. Open study requests for it become invalid. */
export async function updateTest(
  db: Db,
  input: {
    userId: string;
    testId: string;
    patch: { title?: string; date?: TestDateJson; topics?: string[] };
    now: Date;
    requestId?: string;
  },
): Promise<ServiceOutcome<{ id: string; invalidated: number }>> {
  const data: Prisma.UpcomingTestUpdateInput = {};
  if (input.patch.title !== undefined) {
    const title = input.patch.title.trim().replace(/\s+/g, " ").slice(0, 200);
    if (!title) return failOutcome("invalid_request", "Give the test a title.");
    data.title = title;
  }
  if (input.patch.date !== undefined) {
    const d = parseTestDateInput(input.patch.date);
    if (!d.ok) return failOutcome("invalid_request", d.message);
    data.startsAt = d.startsAt;
    data.testDate = d.testDate;
  }
  if (input.patch.topics !== undefined) data.topics = cleanTopics(input.patch.topics);
  return db.$transaction(async (tx) => {
    if (!(await lockTest(tx, input.userId, input.testId))) return NOT_FOUND();
    await tx.upcomingTest.update({ where: { id: input.testId }, data });
    const invalidated = await invalidateOpenProposalsForTest(tx, {
      userId: input.userId,
      testId: input.testId,
      reason: "test_changed",
      now: input.now,
      actor: "user",
      requestId: input.requestId,
    });
    await recordAudit(tx, {
      userId: input.userId,
      actor: "user",
      action: "test.updated",
      targetType: "test",
      targetId: input.testId,
      metadata: { fields: Object.keys(input.patch), invalidatedProposals: invalidated },
      requestId: input.requestId,
    });
    return okOutcome({ id: input.testId, invalidated });
  });
}

async function loadTestRow(db: Db | Prisma.TransactionClient, userId: string, testId: string) {
  const t = await db.upcomingTest.findFirst({
    where: { id: testId, userId },
    select: {
      id: true,
      title: true,
      source: true,
      sourceId: true,
      courseId: true,
      startsAt: true,
      testDate: true,
      topics: true,
      createdAt: true,
    },
  });
  if (!t) return null;
  const course = t.courseId
    ? await db.course.findFirst({
        where: { id: t.courseId, userId },
        select: { id: true, name: true, courseCode: true },
      })
    : null;
  return { ...t, course };
}

function toTestView(
  t: NonNullable<Awaited<ReturnType<typeof loadTestRow>>>,
  plans: TestView["plans"],
  tz: string,
): TestView {
  const date = testDateJson(testDateOf(t));
  return {
    id: t.id,
    title: t.title,
    source: t.source,
    sourceId: t.sourceId,
    course: t.course ? { id: t.course.id, name: courseLabel(t.course) } : null,
    date,
    dateLabel: testDateLabel(date, tz),
    topics: t.topics,
    createdAt: t.createdAt.toISOString(),
    plans,
  };
}

async function plansFor(db: Db, userId: string, testId: string): Promise<TestView["plans"]> {
  const rows = await db.studyPlan.findMany({
    where: { userId, testId },
    orderBy: { version: "desc" },
    select: { id: true, version: true, createdAt: true, scheduleStatus: true },
  });
  return rows.map((p) => ({ ...p, createdAt: p.createdAt.toISOString() }));
}

export async function listTests(db: Db, userId: string, tz: string): Promise<TestView[]> {
  const rows = await db.upcomingTest.findMany({
    where: { userId },
    orderBy: { createdAt: "desc" },
    select: { id: true },
    take: 50,
  });
  const out: TestView[] = [];
  for (const r of rows) {
    const t = await loadTestRow(db, userId, r.id);
    if (t) out.push(toTestView(t, await plansFor(db, userId, r.id), tz));
  }
  return out;
}

// ---------------------------------------------------------------------------------------
// Material
// ---------------------------------------------------------------------------------------

export interface MaterialOption {
  kind: "course_page" | "canvas_assignment";
  id: string;
  title: string;
  characters: number;
  suggested: boolean;
}

function assignmentMaterialContent(a: {
  id: string;
  title: string;
  descriptionText: string;
  htmlUrl: string | null;
  courseLabel: string;
}): SourceContent {
  return {
    kind: "canvas_assignment",
    sourceId: a.id,
    title: a.title,
    canonicalUrl: a.htmlUrl,
    text: [`Course: ${a.courseLabel}`, `Assignment: ${a.title}`, "", a.descriptionText.trim()].join(
      "\n",
    ),
  };
}

async function courseMaterial(
  db: Db | Prisma.TransactionClient,
  userId: string,
  course: { id: string; name: string; courseCode: string | null } | null,
): Promise<{ pages: SourceContent[]; assignments: SourceContent[] }> {
  if (!course) return { pages: [], assignments: [] };
  const label = courseLabel(course);
  const pages = await db.coursePage.findMany({
    where: { userId, courseId: course.id, available: true, bodyText: { not: null } },
    select: { id: true, title: true, bodyText: true, htmlUrl: true },
    orderBy: [{ title: "asc" }, { id: "asc" }],
  });
  const assignments = await db.assignment.findMany({
    where: { userId, courseId: course.id, available: true, descriptionText: { not: null } },
    select: { id: true, title: true, descriptionText: true, htmlUrl: true },
    orderBy: [{ title: "asc" }, { id: "asc" }],
  });
  return {
    pages: pages.map((p) =>
      coursePageContent({ ...p, bodyText: p.bodyText ?? "", courseLabel: label }),
    ),
    assignments: assignments.map((a) =>
      assignmentMaterialContent({
        ...a,
        descriptionText: a.descriptionText ?? "",
        courseLabel: label,
      }),
    ),
  };
}

export interface TestDetailView {
  test: TestView;
  material: MaterialOption[];
  proposals: ProposalView[];
}

export async function getTestDetail(
  db: Db,
  input: { userId: string; testId: string; timeZone: string },
): Promise<TestDetailView | null> {
  const t = await loadTestRow(db, input.userId, input.testId);
  if (!t) return null;
  const { pages, assignments } = await courseMaterial(db, input.userId, t.course);
  const suggested = new Set(
    selectCourseMaterial(
      pages.map((p) => ({ id: p.sourceId, title: p.title, text: p.text })),
      [t.title, ...t.topics].join("\n"),
      MATERIAL_BUDGET.sources,
    ).included.map((p) => p.id),
  );
  const material: MaterialOption[] = [
    ...pages.map((p) => ({
      kind: "course_page" as const,
      id: p.sourceId,
      title: p.title,
      characters: p.text.length,
      suggested: suggested.has(p.sourceId),
    })),
    ...assignments.map((a) => ({
      kind: "canvas_assignment" as const,
      id: a.sourceId,
      title: a.title,
      characters: a.text.length,
      suggested: false,
    })),
  ];
  const proposalRows = await db.proposal.findMany({
    where: { userId: input.userId, testId: t.id },
    orderBy: { createdAt: "desc" },
    take: 5,
    select: { id: true },
  });
  const proposals: ProposalView[] = [];
  for (const p of proposalRows) {
    const v = await getProposalView(db, input.userId, p.id);
    if (v) proposals.push(v);
  }
  return {
    test: toTestView(t, await plansFor(db, input.userId, t.id), input.timeZone),
    material,
    proposals,
  };
}

// ---------------------------------------------------------------------------------------
// Study proposals
// ---------------------------------------------------------------------------------------

export interface CreateStudyProposalInput {
  userId: string;
  testId: string;
  parameters?: {
    length?: "brief" | "standard";
    pageIds?: string[];
    assignmentIds?: string[];
    notes?: string;
  };
  maxCostUsd?: string;
  requestId?: string;
}

export function studyPromptForPayload(
  payload: StudyPayload,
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
  const prompt = buildStudyPrompt({
    test: {
      title: payload.test.title,
      date:
        payload.test.date.kind === "instant"
          ? payload.test.date.at
          : payload.test.date.kind === "date"
            ? payload.test.date.date
            : "unknown",
      topics: payload.test.topics,
      course: payload.test.courseName,
    },
    length: payload.parameters.length,
    sources,
  });
  return { ...prompt, sources };
}

export async function createStudyProposal(
  deps: { db: Db; now: Date; ai: AiAvailability },
  input: CreateStudyProposalInput,
): Promise<ServiceOutcome<ProposalView>> {
  if (!deps.ai.available) return failOutcome("capability_unavailable", deps.ai.message);
  const plan = deps.ai.plan;
  const length = input.parameters?.length ?? "brief";
  const pageIds = [...new Set(input.parameters?.pageIds ?? [])];
  const assignmentIds = [...new Set(input.parameters?.assignmentIds ?? [])];
  const notes = input.parameters?.notes?.trim() ?? "";
  if (notes.length > MAX_STUDENT_TEXT)
    return failOutcome("invalid_request", `Notes are limited to ${MAX_STUDENT_TEXT} characters.`);
  const count = pageIds.length + assignmentIds.length + (notes ? 1 : 0);
  if (count === 0)
    return failOutcome(
      "invalid_request",
      "Choose at least one course page or assignment, or paste notes: explanations must cite your material.",
    );
  if (count > MAX_STUDY_SOURCES)
    return failOutcome("invalid_request", `Choose at most ${MAX_STUDY_SOURCES} sources.`);

  type Abort = { abort: ServiceOutcome<ProposalView> };
  try {
    const proposalId = await deps.db.$transaction(async (tx) => {
      const abort = (o: ServiceOutcome<ProposalView>): never => {
        throw { abort: o } satisfies Abort;
      };
      if (!(await lockTest(tx, input.userId, input.testId))) abort(NOT_FOUND());
      const t = await loadTestRow(tx, input.userId, input.testId);
      if (!t) return abort(NOT_FOUND());
      const { pages, assignments } = await courseMaterial(tx, input.userId, t.course);
      const pageById = new Map(pages.map((p) => [p.sourceId, p]));
      const assignmentById = new Map(assignments.map((a) => [a.sourceId, a]));
      const contents: SourceContent[] = [];
      for (const id of pageIds) {
        const p = pageById.get(id);
        if (!p)
          abort(
            failOutcome(
              "invalid_request",
              "A chosen course page is not available for this test's course.",
            ),
          );
        contents.push(p!);
      }
      for (const id of assignmentIds) {
        const a = assignmentById.get(id);
        if (!a)
          abort(
            failOutcome(
              "invalid_request",
              "A chosen assignment is not available for this test's course.",
            ),
          );
        contents.push(a!);
      }
      contents.sort(
        (a, b) =>
          a.kind.localeCompare(b.kind) ||
          a.title.localeCompare(b.title, "en") ||
          a.sourceId.localeCompare(b.sourceId),
      );
      if (notes) contents.push(studentTextContent(randomUUID(), notes));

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

      const maxOutputTokens = MAX_OUTPUT_TOKENS[length];
      const payloadBase = {
        version: STUDY_PAYLOAD_VERSION,
        action: STUDY_ACTION,
        testId: t.id,
        parameters: { length },
        test: {
          title: t.title,
          date: testDateJson(testDateOf(t)),
          topics: t.topics,
          courseId: t.course?.id ?? null,
          courseName: t.course ? courseLabel(t.course) : null,
        },
        sources,
        ai: {
          provider: plan.providerId,
          model: plan.model,
          simulated: plan.simulated,
          promptVersion: STUDY_PROMPT_VERSION,
          effort: plan.effort,
          maxOutputTokens,
          maxCalls: 2,
          timeoutMs: plan.timeoutMs,
        },
        expectedArtifact: { kind: "study_pack" as const },
        effects: STUDY_EFFECTS,
      };
      const prompt = studyPromptForPayload({ ...payloadBase, costCeilingUsd: "0" }, snapshots);
      const promptBytes = utf8Bytes(prompt.system) + utf8Bytes(prompt.user);
      if (promptBytes > MAX_PROMPT_BYTES)
        abort(
          failOutcome(
            "invalid_request",
            "The chosen material is too large to send in one request. Choose fewer pages or shorten your notes; DoMyDamnHW does not silently cut material.",
            { promptBytes, maxPromptBytes: MAX_PROMPT_BYTES },
          ),
        );
      const ceiling = costCeilingUsd({
        price: plan.price,
        promptBytes,
        schemaBytes: utf8Bytes(JSON.stringify(STUDY_PACK_JSON_SCHEMA)),
        repairInstructionBytes: utf8Bytes(buildRepairInstruction(Array(10).fill("x".repeat(200)))),
        maxOutputTokens,
      });
      if (input.maxCostUsd !== undefined && ceiling > Number(input.maxCostUsd))
        abort(
          failOutcome(
            "budget_exceeded",
            `This request's cost ceiling is $${ceiling.toFixed(4)}, above your maximum of $${Number(input.maxCostUsd).toFixed(2)}.`,
            { costCeilingUsd: ceiling.toFixed(4) },
          ),
        );
      const payload: StudyPayload = { ...payloadBase, costCeilingUsd: ceiling.toFixed(4) };
      const payloadHash = hashCanonical(payload);

      const previous = await tx.proposal.findFirst({
        where: { userId: input.userId, testId: t.id, action: "study_generate" },
        orderBy: { revision: "desc" },
        select: { lineageId: true, revision: true },
      });
      await invalidateOpenProposalsForTest(tx, {
        userId: input.userId,
        testId: t.id,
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
          testId: t.id,
          lineageId: previous?.lineageId ?? id,
          revision: (previous?.revision ?? 0) + 1,
          action: "study_generate",
          status: "pending",
          payload: payload as unknown as Prisma.InputJsonValue,
          payloadHash,
          costCeilingUsd: payload.costCeilingUsd,
          provider: plan.providerId,
          model: plan.model,
          promptVersion: STUDY_PROMPT_VERSION,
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
          action: STUDY_ACTION,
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

/**
 * Check that what the owner approved still matches the live test and material. Returns the
 * reason the proposal must be invalidated, or null when nothing changed.
 */
export async function studyDriftReason(
  db: Db | Prisma.TransactionClient,
  input: { userId: string; payload: StudyPayload },
): Promise<string | null> {
  const p = input.payload;
  if (p.version !== STUDY_PAYLOAD_VERSION) return "payload_version_retired";
  const t = await loadTestRow(db, input.userId, p.testId);
  if (!t) return "test_unavailable";
  const live = {
    title: t.title,
    date: testDateJson(testDateOf(t)),
    topics: t.topics,
    courseId: t.course?.id ?? null,
    courseName: t.course ? courseLabel(t.course) : null,
  };
  if (hashCanonical(live) !== hashCanonical(p.test)) return "test_changed";
  const { pages, assignments } = await courseMaterial(db, input.userId, t.course);
  const liveHash = new Map(
    [...pages, ...assignments].map((c) => [`${c.kind}:${c.sourceId}`, contentHashOf(c)]),
  );
  for (const ref of p.sources) {
    if (ref.kind === "student_text") continue; // immutable by construction
    const snapshot = await db.sourceSnapshot.findFirst({
      where: { id: ref.snapshotId, userId: input.userId },
      select: { sourceId: true, contentHash: true },
    });
    if (!snapshot || snapshot.contentHash !== ref.contentHash) return "snapshot_mismatch";
    if (liveHash.get(`${ref.kind}:${snapshot.sourceId}`) !== ref.contentHash)
      return "sources_changed";
  }
  return null;
}

// ---------------------------------------------------------------------------------------
// Saving a validated pack (called by the executor inside its transaction)
// ---------------------------------------------------------------------------------------

export async function scheduleFor(
  tx: Db | Prisma.TransactionClient,
  input: { userId: string; testId: string; topics: string[]; now: Date },
) {
  const user = await tx.user.findUniqueOrThrow({
    where: { id: input.userId },
    select: { timezone: true },
  });
  const prefs = await tx.preference.findFirst({
    where: { userId: input.userId },
    select: { studyAvailability: true },
  });
  const t = await tx.upcomingTest.findFirstOrThrow({
    where: { id: input.testId, userId: input.userId },
    select: { startsAt: true, testDate: true },
  });
  const parsed = parseAvailability(prefs?.studyAvailability ?? null);
  return computeStudySchedule({
    now: input.now,
    timeZone: user.timezone ?? "UTC",
    // Stored availability is validated on write; anything unreadable counts as none.
    availability: parsed.ok
      ? parsed.availability
      : { mon: [], tue: [], wed: [], thu: [], fri: [], sat: [], sun: [] },
    test: testDateOf(t),
    topics: input.topics,
  });
}

export async function writeStudyPlan(
  tx: Prisma.TransactionClient,
  a: {
    userId: string;
    testId: string;
    proposalId: string;
    executionId: string;
    payload: StudyPayload;
    pack: ValidatedStudyPack;
    repaired: boolean;
    servedModel: string;
    now: Date;
  },
): Promise<{ id: string; version: number; scheduleStatus: string; sessions: number }> {
  const latest = await tx.studyPlan.findFirst({
    where: { userId: a.userId, testId: a.testId },
    orderBy: { version: "desc" },
    select: { version: true },
  });
  const topics = a.payload.test.topics.length ? a.payload.test.topics : a.pack.topics;
  const schedule = await scheduleFor(tx, {
    userId: a.userId,
    testId: a.testId,
    topics,
    now: a.now,
  });
  const plan = await tx.studyPlan.create({
    data: {
      userId: a.userId,
      testId: a.testId,
      version: (latest?.version ?? 0) + 1,
      title: a.pack.title,
      topics: a.pack.topics,
      limitations: a.pack.limitations,
      scheduleStatus: schedule.status,
      scheduleNote: schedule.note,
      scheduleLimit: schedule.limit,
      scheduledAt: a.now,
      simulated: a.payload.ai.simulated,
      model: a.servedModel,
      promptVersion: a.payload.ai.promptVersion,
      details: {
        schemaVersion: "study-pack.v1",
        proposalId: a.proposalId,
        repaired: a.repaired,
      } as Prisma.InputJsonValue,
      executionId: a.executionId,
    },
    select: { id: true, version: true },
  });
  const items: Prisma.StudyItemCreateManyInput[] = [
    ...a.pack.explanations.map((e, position) => ({
      userId: a.userId,
      planId: plan.id,
      kind: "explanation" as const,
      position,
      topic: e.topic,
      content: { contentMarkdown: e.contentMarkdown, generatedExamples: e.generatedExamples },
      sourceRefs: e.sourceRefs as unknown as Prisma.InputJsonValue,
    })),
    ...a.pack.flashcards.map((f, position) => ({
      userId: a.userId,
      planId: plan.id,
      kind: "flashcard" as const,
      position,
      topic: null,
      content: { front: f.front, back: f.back },
      sourceRefs: f.sourceRefs as unknown as Prisma.InputJsonValue,
    })),
    ...a.pack.practiceQuestions.map((q, position) => ({
      userId: a.userId,
      planId: plan.id,
      kind: "practice_question" as const,
      position,
      topic: q.topic,
      content: {
        prompt: q.prompt,
        choices: q.choices,
        answer: q.answer,
        explanation: q.explanation,
      },
      sourceRefs: q.sourceRefs as unknown as Prisma.InputJsonValue,
    })),
  ];
  await tx.studyItem.createMany({ data: items });
  if (schedule.blocks.length)
    await tx.studySession.createMany({
      data: schedule.blocks.map((b, position) => ({
        userId: a.userId,
        planId: plan.id,
        position,
        startsAt: b.startsAt,
        endsAt: b.endsAt,
        focus: b.focus,
      })),
    });
  return {
    id: plan.id,
    version: plan.version,
    scheduleStatus: schedule.status,
    sessions: schedule.blocks.length,
  };
}

// ---------------------------------------------------------------------------------------
// Plan view, rescheduling and practice attempts
// ---------------------------------------------------------------------------------------

interface Ref {
  snapshotId: string;
  label: string;
  excerpt: string;
}

export interface StudyPlanView {
  id: string;
  testId: string;
  testTitle: string;
  version: number;
  title: string;
  topics: string[];
  limitations: string[];
  simulated: boolean;
  model: string;
  createdAt: string;
  schedule: {
    status: "scheduled" | "unscheduled" | "no_time";
    note: string | null;
    limit: string | null;
    scheduledAt: string;
    sessions: Array<{ startsAt: string; endsAt: string; focus: string }>;
  };
  explanations: Array<{
    id: string;
    topic: string | null;
    contentMarkdown: string;
    generatedExamples: string[];
    sourceRefs: Ref[];
  }>;
  flashcards: Array<{ id: string; front: string; back: string; sourceRefs: Ref[] }>;
  questions: Array<{
    id: string;
    topic: string | null;
    prompt: string;
    choices: string[];
    /** Shown by the UI only after an attempt (the owner's own practice; nothing is secret). */
    answer: string;
    explanation: string;
    sourceRefs: Ref[];
    attempts: number;
    lastCorrect: boolean | null;
  }>;
  sources: Array<{ snapshotId: string; title: string; kind: string; canonicalUrl: string | null }>;
  progress: { answered: number; correct: number; missedTopics: string[] };
}

export async function getStudyPlanView(
  db: Db,
  userId: string,
  planId: string,
): Promise<StudyPlanView | null> {
  const plan = await db.studyPlan.findFirst({
    where: { id: planId, userId },
    select: {
      id: true,
      testId: true,
      version: true,
      title: true,
      topics: true,
      limitations: true,
      simulated: true,
      model: true,
      createdAt: true,
      scheduleStatus: true,
      scheduleNote: true,
      scheduleLimit: true,
      scheduledAt: true,
    },
  });
  if (!plan) return null;
  const test = await db.upcomingTest.findFirstOrThrow({
    where: { id: plan.testId, userId },
    select: { title: true },
  });
  const items = await db.studyItem.findMany({
    where: { userId, planId },
    orderBy: [{ kind: "asc" }, { position: "asc" }],
    select: { id: true, kind: true, topic: true, content: true, sourceRefs: true },
  });
  const sessions = await db.studySession.findMany({
    where: { userId, planId },
    orderBy: { position: "asc" },
    select: { startsAt: true, endsAt: true, focus: true },
  });
  const attempts = await db.studyAttempt.findMany({
    where: { userId, planId },
    orderBy: { createdAt: "asc" },
    select: { itemId: true, correct: true },
  });
  const refsOf = (v: unknown) => (Array.isArray(v) ? (v as Ref[]) : []);
  const snapshotIds = [
    ...new Set(items.flatMap((i) => refsOf(i.sourceRefs).map((r) => r.snapshotId))),
  ];
  const snaps = await db.sourceSnapshot.findMany({
    where: { userId, id: { in: snapshotIds } },
    select: { id: true, title: true, kind: true, canonicalUrl: true },
  });
  const byItem = new Map<string, boolean[]>();
  for (const a of attempts) byItem.set(a.itemId, [...(byItem.get(a.itemId) ?? []), a.correct]);

  const questions = items
    .filter((i) => i.kind === "practice_question")
    .map((i) => {
      const c = i.content as {
        prompt: string;
        choices: string[];
        answer: string;
        explanation: string;
      };
      const history = byItem.get(i.id) ?? [];
      return {
        id: i.id,
        topic: i.topic,
        prompt: c.prompt,
        choices: c.choices,
        answer: c.answer,
        explanation: c.explanation,
        sourceRefs: refsOf(i.sourceRefs),
        attempts: history.length,
        lastCorrect: history.length ? history[history.length - 1]! : null,
      };
    });
  const answered = questions.filter((q) => q.lastCorrect !== null);
  return {
    id: plan.id,
    testId: plan.testId,
    testTitle: test.title,
    version: plan.version,
    title: plan.title,
    topics: plan.topics,
    limitations: plan.limitations,
    simulated: plan.simulated,
    model: plan.model,
    createdAt: plan.createdAt.toISOString(),
    schedule: {
      status: plan.scheduleStatus,
      note: plan.scheduleNote,
      limit: plan.scheduleLimit?.toISOString() ?? null,
      scheduledAt: plan.scheduledAt.toISOString(),
      sessions: sessions.map((s) => ({
        startsAt: s.startsAt.toISOString(),
        endsAt: s.endsAt.toISOString(),
        focus: s.focus,
      })),
    },
    explanations: items
      .filter((i) => i.kind === "explanation")
      .map((i) => {
        const c = i.content as { contentMarkdown: string; generatedExamples: string[] };
        return { id: i.id, topic: i.topic, ...c, sourceRefs: refsOf(i.sourceRefs) };
      }),
    flashcards: items
      .filter((i) => i.kind === "flashcard")
      .map((i) => {
        const c = i.content as { front: string; back: string };
        return { id: i.id, ...c, sourceRefs: refsOf(i.sourceRefs) };
      }),
    questions,
    sources: snaps.map((s) => ({
      snapshotId: s.id,
      title: s.title,
      kind: s.kind,
      canonicalUrl: s.canonicalUrl,
    })),
    progress: {
      answered: answered.length,
      correct: answered.filter((q) => q.lastCorrect).length,
      missedTopics: [
        ...new Set(answered.filter((q) => !q.lastCorrect).map((q) => q.topic ?? "General")),
      ],
    },
  };
}

/** Recompute the schedule from current availability, timezone and test date. No AI call. */
export async function rescheduleStudyPlan(
  db: Db,
  input: { userId: string; planId: string; now: Date; requestId?: string },
): Promise<ServiceOutcome<{ status: string; sessions: number }>> {
  return db.$transaction(async (tx) => {
    const plan = await tx.studyPlan.findFirst({
      where: { id: input.planId, userId: input.userId },
      select: { id: true, testId: true, topics: true },
    });
    if (!plan) return NOT_FOUND();
    await lockTest(tx, input.userId, plan.testId);
    const t = await tx.upcomingTest.findFirstOrThrow({
      where: { id: plan.testId, userId: input.userId },
      select: { topics: true },
    });
    const schedule = await scheduleFor(tx, {
      userId: input.userId,
      testId: plan.testId,
      topics: t.topics.length ? t.topics : plan.topics,
      now: input.now,
    });
    await tx.studySession.deleteMany({ where: { userId: input.userId, planId: plan.id } });
    if (schedule.blocks.length)
      await tx.studySession.createMany({
        data: schedule.blocks.map((b, position) => ({
          userId: input.userId,
          planId: plan.id,
          position,
          startsAt: b.startsAt,
          endsAt: b.endsAt,
          focus: b.focus,
        })),
      });
    await tx.studyPlan.update({
      where: { id: plan.id },
      data: {
        scheduleStatus: schedule.status,
        scheduleNote: schedule.note,
        scheduleLimit: schedule.limit,
        scheduledAt: input.now,
      },
    });
    await recordAudit(tx, {
      userId: input.userId,
      actor: "user",
      action: "study_plan.rescheduled",
      targetType: "study_plan",
      targetId: plan.id,
      metadata: { status: schedule.status, sessions: schedule.blocks.length },
      requestId: input.requestId,
    });
    return okOutcome({ status: schedule.status, sessions: schedule.blocks.length });
  });
}

const sameAnswer = (a: string, b: string) =>
  a.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase() ===
  b.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();

/** Record a practice answer locally. Multiple choice is marked here; free response by the owner. */
export async function recordStudyAttempt(
  db: Db,
  input: {
    userId: string;
    planId: string;
    itemId: string;
    answer: string;
    selfMarkedCorrect?: boolean;
    requestId?: string;
  },
): Promise<ServiceOutcome<{ correct: boolean; answer: string; explanation: string }>> {
  const answer = input.answer.trim().slice(0, 2_000);
  if (!answer) return failOutcome("invalid_request", "Enter an answer first.");
  const item = await db.studyItem.findFirst({
    where: { id: input.itemId, planId: input.planId, userId: input.userId },
    select: { id: true, kind: true, content: true },
  });
  if (!item || item.kind !== "practice_question") return NOT_FOUND();
  const c = item.content as { choices: string[]; answer: string; explanation: string };
  let correct: boolean;
  if (c.choices.length > 0) {
    if (!c.choices.some((x) => sameAnswer(x, answer)))
      return failOutcome("invalid_request", "Pick one of the choices.");
    correct = sameAnswer(answer, c.answer);
  } else {
    if (input.selfMarkedCorrect === undefined)
      return failOutcome(
        "invalid_request",
        "Free-response practice: compare with the model answer and mark yourself right or wrong.",
      );
    correct = input.selfMarkedCorrect;
  }
  await db.studyAttempt.create({
    data: { userId: input.userId, planId: input.planId, itemId: item.id, answer, correct },
  });
  return okOutcome({ correct, answer: c.answer, explanation: c.explanation });
}

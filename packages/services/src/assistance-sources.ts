/**
 * Assignment context for assistance (SCHOLAR_AI_PLAN.md v2 §4.4 steps 1–2, §7 source_snapshots).
 *
 * Builds, from owned records only, the bounded text that may be sent to the AI provider, one
 * entry per source, and resolves the course mode that governs the request. The same functions
 * run when a proposal is created and again right before execution: if any content hash or the
 * course mode differs, the approval no longer matches what the owner reviewed and execution is
 * invalidated.
 */
import type { Db, Prisma } from "@scholar/db";
import {
  DEFAULT_COURSE_MODE,
  EXCLUSION_LABEL,
  MATERIAL_BUDGET,
  MAX_REPORTED_EXCLUSIONS,
  dbDateToDateOnly,
  effectiveDeadline,
  hashCanonical,
  isRestrictedAssessment,
  selectCourseMaterial,
  type AssistanceAction,
  type CourseModeValue,
} from "@scholar/domain";
import type { AssignmentBrief } from "@scholar/ai";

export type SourceKindValue =
  | "google_task"
  | "canvas_assignment"
  | "manual_context"
  | "assistance_policy"
  | "student_text"
  | "course_page";

export interface SourceContent {
  kind: SourceKindValue;
  sourceId: string;
  title: string;
  text: string;
  canonicalUrl: string | null;
}

export const SOURCE_KIND_LABEL: Record<SourceKindValue, string> = {
  google_task: "Google Task",
  canvas_assignment: "Canvas assignment",
  manual_context: "Your assignment context",
  assistance_policy: "Assistance policy (earlier version)",
  student_text: "Your work (pasted for review)",
  course_page: "Canvas course page",
};

/** Bound for text the student pastes for review. */
export const MAX_STUDENT_TEXT = 20_000;

export const contentHashOf = (c: SourceContent) =>
  hashCanonical({
    kind: c.kind,
    sourceId: c.sourceId,
    title: c.title,
    text: c.text,
    canonicalUrl: c.canonicalUrl,
  });

const assignmentFieldsSelect = {
  id: true,
  title: true,
  descriptionText: true,
  htmlUrl: true,
  dueAt: true,
  unlockAt: true,
  lockAt: true,
  submissionTypes: true,
  pointsPossible: true,
  rubric: true,
  isQuiz: true,
  available: true,
  syncedAt: true,
} as const;

/** Shape of the loaded context (used for typing; loaded by `loadTaskRow`, not as one query). */
const taskSelect = {
  id: true,
  title: true,
  notes: true,
  status: true,
  dueDate: true,
  deleted: true,
  webViewLink: true,
  syncedAt: true,
  taskList: { select: { title: true } },
  integration: { select: { mode: true } },
  link: {
    select: {
      assignment: {
        select: {
          ...assignmentFieldsSelect,
          course: { select: { id: true, name: true, courseCode: true } },
          integration: { select: { mode: true } },
        },
      },
    },
  },
  manualContext: {
    select: {
      id: true,
      title: true,
      requirements: true,
      sources: true,
      dueDate: true,
      dueAt: true,
    },
  },
} as const;

type TaskRow = Prisma.TaskGetPayload<{ select: typeof taskSelect }>;

/**
 * Build a `TaskRow` with one flat, awaited query per record. Prisma loads sibling relations of
 * a nested select as concurrent queries; inside an interactive transaction those overlap on
 * the transaction's single connection, which pg 8 only warns about and pg 9 will reject. This
 * loader runs inside the approval and execution transactions, so it must not do that.
 */
async function loadTaskRow(
  db: Db | Prisma.TransactionClient,
  userId: string,
  taskId: string,
): Promise<TaskRow | null> {
  const t = await db.task.findFirst({
    where: { id: taskId, userId },
    select: {
      id: true,
      title: true,
      notes: true,
      status: true,
      dueDate: true,
      deleted: true,
      webViewLink: true,
      syncedAt: true,
      taskListId: true,
      integrationId: true,
    },
  });
  if (!t) return null;
  const { taskListId, integrationId, ...taskFields } = t;
  const taskList = await db.taskList.findFirstOrThrow({
    where: { id: taskListId, userId },
    select: { title: true },
  });
  const integration = await db.integration.findFirstOrThrow({
    where: { id: integrationId, userId },
    select: { mode: true },
  });
  const linkRow = await db.taskLink.findFirst({
    where: { taskId, userId },
    select: { assignmentId: true },
  });
  let link: TaskRow["link"] = null;
  if (linkRow) {
    const a = await db.assignment.findFirst({
      where: { id: linkRow.assignmentId, userId },
      select: { ...assignmentFieldsSelect, courseId: true, integrationId: true },
    });
    if (a) {
      const { courseId, integrationId: assignmentIntegrationId, ...assignmentFields } = a;
      const course = await db.course.findFirstOrThrow({
        where: { id: courseId, userId },
        select: { id: true, name: true, courseCode: true },
      });
      const assignmentIntegration = await db.integration.findFirstOrThrow({
        where: { id: assignmentIntegrationId, userId },
        select: { mode: true },
      });
      link = { assignment: { ...assignmentFields, course, integration: assignmentIntegration } };
    }
  }
  const manualContext = await db.manualContext.findFirst({
    where: { taskId, userId },
    select: taskSelect.manualContext.select,
  });
  return { ...taskFields, taskList, integration, link, manualContext };
}

/** The mode that governs a task: its linked course's mode, else the owner's "No course" mode. */
export interface ModeState {
  mode: CourseModeValue;
  scope: "course" | "no_course";
  courseId: string | null;
  courseName: string | null;
}

async function loadModeState(
  db: Db | Prisma.TransactionClient,
  userId: string,
  course: { id: string; name: string; courseCode: string | null } | null,
): Promise<ModeState> {
  if (course) {
    const row = await db.courseAiMode.findFirst({
      where: { userId, courseId: course.id },
      select: { mode: true },
    });
    return {
      mode: row?.mode ?? DEFAULT_COURSE_MODE,
      scope: "course",
      courseId: course.id,
      courseName: [course.courseCode, course.name].filter(Boolean).join(" — "),
    };
  }
  const prefs = await db.preference.findFirst({
    where: { userId },
    select: { noCourseMode: true },
  });
  return {
    mode: prefs?.noCourseMode ?? DEFAULT_COURSE_MODE,
    scope: "no_course",
    courseId: null,
    courseName: null,
  };
}

export function coursePageContent(p: {
  id: string;
  title: string;
  bodyText: string;
  htmlUrl: string | null;
  courseLabel: string;
}): SourceContent {
  return {
    kind: "course_page",
    sourceId: p.id,
    title: p.title,
    canonicalUrl: p.htmlUrl,
    text: [`Course: ${p.courseLabel}`, `Page: ${p.title}`, "", p.bodyText.trim()].join("\n"),
  };
}

const iso = (d: Date | null | undefined) => (d ? d.toISOString() : "none");

function rubricItems(rubric: unknown): Array<{ description: string; points: number | null }> {
  if (!Array.isArray(rubric)) return [];
  return rubric
    .map((r) => {
      const o = (r ?? {}) as { description?: unknown; points?: unknown };
      return {
        description: typeof o.description === "string" ? o.description : "",
        points: typeof o.points === "number" ? o.points : null,
      };
    })
    .filter((r) => r.description.length > 0);
}

function taskContent(t: TaskRow): SourceContent {
  return {
    kind: "google_task",
    sourceId: t.id,
    title: t.title,
    canonicalUrl: t.webViewLink,
    text: [
      `List: ${t.taskList.title}`,
      `Status: ${t.status === "completed" ? "completed" : "needs action"}`,
      `Google due date (date only): ${t.dueDate ? dbDateToDateOnly(t.dueDate) : "none"}`,
      "Notes:",
      t.notes?.trim() || "(none)",
    ].join("\n"),
  };
}

type AssignmentRow = NonNullable<TaskRow["link"]>["assignment"];

function assignmentContent(a: AssignmentRow): SourceContent {
  const rubric = rubricItems(a.rubric);
  return {
    kind: "canvas_assignment",
    sourceId: a.id,
    title: a.title,
    canonicalUrl: a.htmlUrl,
    text: [
      `Course: ${[a.course.courseCode, a.course.name].filter(Boolean).join(" — ")}`,
      `Due (student-effective): ${iso(a.dueAt)}`,
      `Available from: ${iso(a.unlockAt)}`,
      `Locks: ${iso(a.lockAt)}`,
      `Submission types: ${a.submissionTypes.join(", ") || "none listed"}`,
      `Points possible: ${a.pointsPossible ?? "not listed"}`,
      `Quiz or test: ${a.isQuiz ? "yes" : "no"}`,
      "Rubric:",
      ...(rubric.length
        ? rubric.map((r) => `- ${r.description}${r.points !== null ? ` (${r.points} pts)` : ""}`)
        : ["(none provided)"]),
      "Description:",
      a.descriptionText?.trim() || "(none provided)",
    ].join("\n"),
  };
}

function manualContent(m: NonNullable<TaskRow["manualContext"]>): SourceContent {
  return {
    kind: "manual_context",
    sourceId: m.id,
    title: m.title,
    canonicalUrl: null,
    text: [
      "Requirements (student-supplied):",
      m.requirements.trim() || "(none)",
      "Sources the student listed (not fetched by Scholar AI):",
      ...(m.sources.length ? m.sources.map((s) => `- ${s}`) : ["(none)"]),
      `Due (student override): ${m.dueAt ? m.dueAt.toISOString() : m.dueDate ? dbDateToDateOnly(m.dueDate) : "none"}`,
    ].join("\n"),
  };
}

export function studentTextContent(snapshotId: string, text: string): SourceContent {
  return {
    kind: "student_text",
    sourceId: snapshotId,
    title: SOURCE_KIND_LABEL.student_text,
    canonicalUrl: null,
    text,
  };
}

export interface LiveAssistanceContext {
  taskId: string;
  taskTitle: string;
  taskDeleted: boolean;
  /** True when any input is synthetic mock data. */
  mock: boolean;
  mode: ModeState;
  restrictedAssessment: boolean;
  /** Sources in fixed order (task, assignment, manual context, ranked course pages). */
  sources: SourceContent[];
  brief: AssignmentBrief;
}

/**
 * Load an owned task's live context. Returns null for absent or foreign tasks. `action` sets
 * how much course material is included (a source list may carry more); omitted, the standard
 * budget applies.
 */
export async function loadAssistanceContext(
  db: Db | Prisma.TransactionClient,
  input: {
    userId: string;
    taskId: string;
    now: Date;
    timeZone: string;
    action?: AssistanceAction;
  },
): Promise<LiveAssistanceContext | null> {
  const task = await loadTaskRow(db, input.userId, input.taskId);
  if (!task) return null;

  const assignment = task.link?.assignment ?? null;
  const usableAssignment = assignment && assignment.available ? assignment : null;
  // A linked task follows its course's mode even when the assignment became unavailable.
  const mode = await loadModeState(db, input.userId, assignment?.course ?? null);

  const sources: SourceContent[] = [taskContent(task)];
  if (usableAssignment) sources.push(assignmentContent(usableAssignment));
  if (task.manualContext) sources.push(manualContent(task.manualContext));

  // Course material: published pages of the linked course, ranked against the assignment.
  const course = assignment?.course ?? null;
  const pageRows = course
    ? await db.coursePage.findMany({
        where: {
          userId: input.userId,
          courseId: course.id,
          available: true,
          bodyText: { not: null },
        },
        select: { id: true, title: true, bodyText: true, htmlUrl: true },
        orderBy: { id: "asc" },
      })
    : [];
  const courseLabel = mode.courseName ?? "";
  const pageContents = pageRows.map((p) =>
    coursePageContent({ ...p, bodyText: p.bodyText ?? "", courseLabel }),
  );
  const materialQuery = [
    task.title,
    task.notes ?? "",
    usableAssignment?.title ?? "",
    usableAssignment?.descriptionText ?? "",
    task.manualContext?.title ?? "",
    task.manualContext?.requirements ?? "",
  ].join("\n");
  const selection = selectCourseMaterial(
    pageContents.map((c, i) => ({ ...c, id: c.sourceId, rankText: pageRows[i]!.bodyText ?? "" })),
    materialQuery,
    input.action === "assignment.sources" ? MATERIAL_BUDGET.sources : MATERIAL_BUDGET.standard,
  );
  for (const c of selection.included) {
    const { id: _id, rankText: _rank, ...content } = c;
    sources.push(content);
  }

  const restrictedAssessment = usableAssignment
    ? isRestrictedAssessment(usableAssignment, input.now)
    : false;

  const deadline = effectiveDeadline(
    {
      manualDueAt: task.manualContext?.dueAt ?? null,
      manualDueDate: task.manualContext?.dueDate
        ? dbDateToDateOnly(task.manualContext.dueDate)
        : null,
      canvasDueAt: usableAssignment?.dueAt ?? null,
      googleDueDate: task.dueDate ? dbDateToDateOnly(task.dueDate) : null,
    },
    input.timeZone,
  );

  const requirementLines = [
    ...(task.manualContext?.requirements ?? "").split("\n"),
    ...(usableAssignment?.descriptionText ?? "").split("\n"),
  ]
    .map((l) => l.replace(/^[-*•\d.)\s]+/, "").trim())
    .filter((l) => l.length > 0)
    .slice(0, 20)
    .map((l) => (l.length > 300 ? `${l.slice(0, 297)}...` : l));

  const missingInputs: string[] = [];
  if (!usableAssignment && !task.manualContext)
    missingInputs.push(
      "No assignment details: confirm the Canvas assignment or add your own context.",
    );
  if (assignment && !assignment.available)
    missingInputs.push("The linked Canvas assignment is no longer available to your account.");
  if (usableAssignment && !usableAssignment.descriptionText)
    missingInputs.push("The Canvas assignment has no description.");
  if (!rubricItems(usableAssignment?.rubric).length) missingInputs.push("No rubric available.");
  if (!deadline) missingInputs.push("No due date from any source.");
  if (course && pageRows.length === 0)
    missingInputs.push("No course pages from this course are available in Scholar AI.");
  else if (course && selection.included.length === 0)
    missingInputs.push("No course page matched this assignment's keywords.");

  const uncertainty: string[] = [];
  for (const c of deadline?.conflicts ?? [])
    uncertainty.push(`The ${c.source} due date (${c.date}) differs from the one shown.`);
  if (usableAssignment && input.now.getTime() - usableAssignment.syncedAt.getTime() > 86_400_000)
    uncertainty.push("Canvas details were last synced more than a day ago.");
  const mock =
    task.integration.mode === "mock" || (usableAssignment?.integration.mode ?? "live") === "mock";
  if (mock) uncertainty.push("Some inputs are synthetic mock data.");

  const brief: AssignmentBrief = {
    version: "assignment-brief.v2",
    title: usableAssignment?.title ?? task.manualContext?.title ?? task.title,
    requirements: requirementLines,
    rubric: rubricItems(usableAssignment?.rubric),
    dueInfo: {
      source: deadline?.source ?? null,
      date: deadline?.date ?? null,
      instant: deadline?.instant ? deadline.instant.toISOString() : null,
      conflicts: deadline?.conflicts ?? [],
    },
    missingInputs,
    allowedAssistance: {
      mode: mode.mode,
      scope: mode.scope,
      courseName: mode.courseName,
      restrictedAssessment,
    },
    courseMaterial: {
      included: selection.included.map((c) => c.title),
      excluded: selection.excluded.slice(0, MAX_REPORTED_EXCLUSIONS).map((e) => ({
        title: e.item.title,
        reason: EXCLUSION_LABEL[e.reason],
      })),
    },
    sourceRefs: sources.map((s) => ({
      kind: s.kind,
      title: s.title,
      canonicalUrl: s.canonicalUrl,
    })),
    uncertainty,
    freshness: {
      canvasSyncedAt: usableAssignment ? usableAssignment.syncedAt.toISOString() : null,
      taskSyncedAt: task.syncedAt.toISOString(),
    },
  };

  return {
    taskId: task.id,
    taskTitle: task.title,
    taskDeleted: task.deleted,
    mock,
    mode,
    restrictedAssessment,
    sources,
    brief,
  };
}

/** Store (or reuse) an immutable snapshot for exactly this content. */
export async function captureSnapshot(
  tx: Prisma.TransactionClient,
  userId: string,
  content: SourceContent,
  now: Date,
): Promise<{ id: string; contentHash: string }> {
  const contentHash = contentHashOf(content);
  const row = await tx.sourceSnapshot.upsert({
    where: {
      userId_kind_sourceId_contentHash: {
        userId,
        kind: content.kind,
        sourceId: content.sourceId,
        contentHash,
      },
    },
    create: {
      userId,
      kind: content.kind,
      sourceId: content.sourceId,
      contentHash,
      title: content.title,
      text: content.text,
      canonicalUrl: content.canonicalUrl,
      capturedAt: now,
    },
    update: {},
    select: { id: true },
  });
  return { id: row.id, contentHash };
}

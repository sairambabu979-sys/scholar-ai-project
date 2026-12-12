/**
 * Assistance proposals (SCHOLAR_AI_PLAN.md §4.4 steps 3–4, §5, §8 POST /proposals).
 *
 * Creating a proposal makes no AI call and no provider write. The server resolves ownership,
 * the course mode, model configuration, the cost ceiling, expiry and the canonical payload hash itself;
 * client-supplied values for any of those are never trusted. A new proposal for the same task
 * and action is a new revision of the same lineage and invalidates the previous open one.
 */
import { randomUUID } from "node:crypto";
import { recordAudit, type Db, type Prisma } from "@scholar/db";
import {
  ACTION_LABEL,
  ARTIFACT_KIND_FOR_ACTION,
  CONSTRAINT_LABEL,
  COURSE_MODES,
  COURSE_MODE_LABEL,
  DEFERRED_ACTIONS,
  POLICY_BLOCK_MESSAGE,
  PROPOSAL_DECISION_TTL_MS,
  RETIRED_ACTIONS,
  actionFromDb,
  actionToDb,
  evaluateAssistance,
  hashCanonical,
  isAssistanceAction,
  type AssistanceAction,
  type AssistanceActionDb,
  type AssistanceConstraint,
  type CourseModeValue,
  type ProposalStatusValue,
  type StoredAssistanceAction,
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
  MAX_STUDENT_TEXT,
  SOURCE_KIND_LABEL,
  studentTextContent,
  type SourceContent,
  type SourceKindValue,
} from "./assistance-sources.ts";
import type { StudyPayload } from "./study.ts";

/** v2 binds the course mode (plan v2). Open v1 proposals are invalidated, never executed. */
export const PAYLOAD_VERSION = "proposal-payload.v2";
export const STUDY_ACTION_LABEL = "Build a study pack for this test";

const MAX_OUTPUT_TOKENS: Record<AssistanceAction, Record<"brief" | "standard", number>> = {
  "assignment.outline": { brief: 2_000, standard: 4_000 },
  "assignment.sources": { brief: 2_000, standard: 4_000 },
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
  /** The course mode that governed the request when it was created (shown on approval). */
  policy: {
    mode: CourseModeValue;
    scope: "course" | "no_course";
    courseId: string | null;
    courseName: string | null;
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
    if (input.action === "study.generate")
      return failOutcome(
        "invalid_request",
        "A study pack is requested for a confirmed test (testId), not for a task.",
      );
    if (Object.hasOwn(RETIRED_ACTIONS, input.action))
      return failOutcome("invalid_request", RETIRED_ACTIONS[input.action]!);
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
        action,
      });
      if (!ctx) return abort(NOT_FOUND());
      if (ctx.taskDeleted)
        abort(failOutcome("invalid_request", "This task was deleted in Google Tasks."));

      const decision = evaluateAssistance({
        action,
        mode: ctx.mode.mode,
        restrictedAssessment: ctx.restrictedAssessment,
      });
      if (!decision.allowed) {
        abort(
          failOutcome("policy_blocked", POLICY_BLOCK_MESSAGE[decision.reason], {
            reason: decision.reason,
            alternative: decision.alternative,
            mode: ctx.mode.mode,
            scope: ctx.mode.scope,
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
          mode: ctx.mode.mode,
          scope: ctx.mode.scope,
          courseId: ctx.mode.courseId,
          courseName: ctx.mode.courseName,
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
          courseMode: ctx.mode.mode,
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
// Course modes (plan v2 §2)
// ---------------------------------------------------------------------------------------

const isCourseMode = (v: string): v is CourseModeValue =>
  (COURSE_MODES as readonly string[]).includes(v);

/** Invalidate open proposals for the given tasks (each task row is locked first). */
async function invalidateForTasks(
  tx: Prisma.TransactionClient,
  input: { userId: string; taskIds: string[]; now: Date; requestId?: string },
): Promise<number> {
  let n = 0;
  for (const taskId of [...input.taskIds].sort()) {
    if (!(await lockTask(tx, input.userId, taskId))) continue;
    n += await invalidateOpenProposalsForTask(tx, {
      userId: input.userId,
      taskId,
      reason: "course_mode_changed",
      now: input.now,
      actor: "user",
      requestId: input.requestId,
    });
  }
  return n;
}

/** Tasks with an open proposal, optionally narrowed to one course or to unlinked tasks. */
async function tasksWithOpenProposals(
  tx: Prisma.TransactionClient,
  userId: string,
  scope: { courseId: string } | { noCourse: true },
): Promise<string[]> {
  const rows = await tx.proposal.findMany({
    where: { userId, status: { in: ["draft", "pending", "approved"] }, taskId: { not: null } },
    select: { taskId: true },
    distinct: ["taskId"],
  });
  const out: string[] = [];
  for (const row of rows) {
    const taskId = row.taskId!;
    const link = await tx.taskLink.findFirst({
      where: { userId, taskId },
      select: { assignmentId: true },
    });
    if ("noCourse" in scope) {
      if (!link) out.push(taskId);
      continue;
    }
    if (!link) continue;
    const a = await tx.assignment.findFirst({
      where: { userId, id: link.assignmentId },
      select: { courseId: true },
    });
    if (a?.courseId === scope.courseId) out.push(taskId);
  }
  return out;
}

export async function setCourseMode(
  db: Db,
  input: { userId: string; courseId: string; mode: string; now: Date; requestId?: string },
): Promise<ServiceOutcome<{ mode: CourseModeValue; invalidated: number }>> {
  if (!isCourseMode(input.mode)) return failOutcome("invalid_request", "Unknown course mode");
  const mode = input.mode;
  return db.$transaction(async (tx) => {
    const course = await tx.course.findFirst({
      where: { id: input.courseId, userId: input.userId },
      select: { id: true },
    });
    if (!course) return NOT_FOUND();
    const existing = await tx.courseAiMode.findFirst({
      where: { userId: input.userId, courseId: course.id },
      select: { mode: true },
    });
    const previous = existing?.mode ?? null;
    if (existing && previous === mode) return okOutcome({ mode, invalidated: 0 });
    await tx.courseAiMode.upsert({
      where: { userId_courseId: { userId: input.userId, courseId: course.id } },
      create: { userId: input.userId, courseId: course.id, mode },
      update: { mode },
    });
    const taskIds = await tasksWithOpenProposals(tx, input.userId, { courseId: course.id });
    const invalidated = await invalidateForTasks(tx, {
      userId: input.userId,
      taskIds,
      now: input.now,
      requestId: input.requestId,
    });
    await recordAudit(tx, {
      userId: input.userId,
      actor: "user",
      action: "course_mode.updated",
      targetType: "course",
      targetId: course.id,
      metadata: { from: previous ?? "default", to: mode, invalidatedProposals: invalidated },
      requestId: input.requestId,
    });
    return okOutcome({ mode, invalidated });
  });
}

/** The mode for tasks that are not linked to a Canvas course. */
export async function setNoCourseMode(
  db: Db,
  input: { userId: string; mode: string; now: Date; requestId?: string },
): Promise<ServiceOutcome<{ mode: CourseModeValue; invalidated: number }>> {
  if (!isCourseMode(input.mode)) return failOutcome("invalid_request", "Unknown course mode");
  const mode = input.mode;
  return db.$transaction(async (tx) => {
    const prefs = await tx.preference.findFirst({
      where: { userId: input.userId },
      select: { noCourseMode: true },
    });
    if (prefs?.noCourseMode === mode) return okOutcome({ mode, invalidated: 0 });
    await tx.preference.upsert({
      where: { userId: input.userId },
      create: { userId: input.userId, noCourseMode: mode },
      update: { noCourseMode: mode },
    });
    const taskIds = await tasksWithOpenProposals(tx, input.userId, { noCourse: true });
    const invalidated = await invalidateForTasks(tx, {
      userId: input.userId,
      taskIds,
      now: input.now,
      requestId: input.requestId,
    });
    await recordAudit(tx, {
      userId: input.userId,
      actor: "user",
      action: "course_mode.updated",
      targetType: "preference",
      targetId: input.userId,
      metadata: {
        scope: "no_course",
        from: prefs?.noCourseMode ?? "default",
        to: mode,
        invalidatedProposals: invalidated,
      },
      requestId: input.requestId,
    });
    return okOutcome({ mode, invalidated });
  });
}

/** Mode label for views ("Outline only", …); earlier proposals may carry retired values. */
export const modeLabel = (mode: string) =>
  isCourseMode(mode) ? COURSE_MODE_LABEL[mode] : `${mode} (earlier policy)`;

// ---------------------------------------------------------------------------------------
// Views
// ---------------------------------------------------------------------------------------

export interface ProposalView {
  id: string;
  /** Exactly one of taskId (assignment help) and testId (test prep) is set. */
  taskId: string | null;
  testId: string | null;
  lineageId: string;
  revision: number;
  action: StoredAssistanceAction | "study.generate";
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
  parameters: { length: "brief" | "standard"; focus?: string | null };
  /** The course mode that governed an assignment-help request; null for test prep. */
  policy: (ProposalPayload["policy"] & { constraintLabel: string; modeLabel: string }) | null;
  /** The confirmed test a study pack is for; null for assignment help. */
  test: StudyPayload["test"] | null;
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
    studyPlanId: string | null;
  } | null;
}

const proposalViewSelect = {
  id: true,
  taskId: true,
  testId: true,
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
      studyPlan: { select: { id: true } },
    },
  },
} as const satisfies Prisma.ProposalSelect;

type ProposalRow = Prisma.ProposalGetPayload<{ select: typeof proposalViewSelect }>;

function toView(p: ProposalRow): ProposalView {
  const raw = p.payload as unknown as ProposalPayload | StudyPayload;
  const study = raw.action === "study.generate" ? (raw as StudyPayload) : null;
  const payload = raw as ProposalPayload;
  const action: StoredAssistanceAction | "study.generate" = study
    ? "study.generate"
    : actionFromDb(p.action as AssistanceActionDb);
  const labels = new Map(payload.sources.map((s) => [s.snapshotId, s.label]));
  return {
    id: p.id,
    taskId: p.taskId,
    testId: p.testId,
    lineageId: p.lineageId,
    revision: p.revision,
    action,
    actionLabel: action === "study.generate" ? STUDY_ACTION_LABEL : ACTION_LABEL[action],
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
    parameters: raw.parameters,
    policy: study
      ? null
      : {
          ...payload.policy,
          scope: payload.policy.scope ?? "no_course",
          courseId: payload.policy.courseId ?? null,
          courseName: payload.policy.courseName ?? null,
          constraintLabel: CONSTRAINT_LABEL[payload.policy.constraint],
          modeLabel: modeLabel(payload.policy.mode),
        },
    test: study ? study.test : null,
    expectedArtifact: raw.expectedArtifact,
    effects: raw.effects,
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
          studyPlanId: p.execution.studyPlan?.id ?? null,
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

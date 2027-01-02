/**
 * Artifacts and read views (SCHOLAR_AI_PLAN.md §4.4 steps 7–8, §8 artifacts/executions).
 *
 * Artifacts are served as escaped text/Markdown (the UI never renders model HTML). A student
 * edit creates a new version without any model call; a new AI revision always needs a new
 * approved proposal.
 */
import { recordAudit, type Db, type Prisma } from "@scholar/db";
import {
  ACTION_LABEL,
  ASSISTANCE_ACTIONS,
  COURSE_MODE_LABEL,
  POLICY_BLOCK_MESSAGE,
  evaluateAssistance,
  type ArtifactKindValue,
  type AssistanceAction,
  type PolicyBlockReason,
} from "@scholar/domain";
import {
  budgetStatus,
  failOutcome,
  hasAiConsent,
  NOT_FOUND,
  okOutcome,
  type AiAvailability,
  type BudgetStatus,
  type ServiceOutcome,
} from "./assistance-engine.ts";
import { loadAssistanceContext, type LiveAssistanceContext } from "./assistance-sources.ts";
import { listTaskProposals, type ProposalView } from "./assistance-proposals.ts";

export const MAX_ARTIFACT_MARKDOWN = 40_000;

interface ArtifactDetails {
  schemaVersion?: string;
  sourceRefs?: Array<{ snapshotId: string; label: string; excerpt: string; location: string }>;
  assumptions?: string[];
  limitations?: string[];
  studentReviewChecklist?: string[];
  constraint?: string;
  courseMode?: string;
  simulated?: boolean;
  repaired?: boolean;
  proposalId?: string;
}

export interface ArtifactView {
  id: string;
  taskId: string;
  kind: ArtifactKindValue;
  version: number;
  origin: "ai" | "student_edit";
  title: string;
  contentMarkdown: string;
  reviewStatus: "unreviewed" | "reviewed";
  model: string | null;
  promptVersion: string | null;
  simulated: boolean;
  constraint: string | null;
  executionId: string | null;
  parentArtifactId: string | null;
  createdAt: string;
  assumptions: string[];
  limitations: string[];
  studentReviewChecklist: string[];
  citations: Array<{
    label: string;
    snapshotId: string;
    excerpt: string;
    location: string;
    sourceTitle: string;
    sourceKind: string;
    canonicalUrl: string | null;
  }>;
}

const artifactSelect = {
  id: true,
  taskId: true,
  kind: true,
  version: true,
  origin: true,
  title: true,
  contentMarkdown: true,
  details: true,
  reviewStatus: true,
  model: true,
  promptVersion: true,
  executionId: true,
  parentArtifactId: true,
  createdAt: true,
} as const satisfies Prisma.ArtifactSelect;

type ArtifactRow = Prisma.ArtifactGetPayload<{ select: typeof artifactSelect }>;

async function toArtifactView(
  db: Db | Prisma.TransactionClient,
  userId: string,
  a: ArtifactRow,
): Promise<ArtifactView> {
  const d = (a.details ?? {}) as ArtifactDetails;
  const refs = d.sourceRefs ?? [];
  const snaps = refs.length
    ? await db.sourceSnapshot.findMany({
        where: { userId, id: { in: refs.map((r) => r.snapshotId) } },
        select: { id: true, title: true, kind: true, canonicalUrl: true },
      })
    : [];
  const byId = new Map(snaps.map((s) => [s.id, s]));
  return {
    id: a.id,
    taskId: a.taskId,
    kind: a.kind,
    version: a.version,
    origin: a.origin,
    title: a.title,
    contentMarkdown: a.contentMarkdown,
    reviewStatus: a.reviewStatus,
    model: a.model,
    promptVersion: a.promptVersion,
    simulated: d.simulated === true,
    constraint: d.constraint ?? null,
    executionId: a.executionId,
    parentArtifactId: a.parentArtifactId,
    createdAt: a.createdAt.toISOString(),
    assumptions: d.assumptions ?? [],
    limitations: d.limitations ?? [],
    studentReviewChecklist: d.studentReviewChecklist ?? [],
    citations: refs
      .filter((r) => byId.has(r.snapshotId))
      .map((r) => {
        const s = byId.get(r.snapshotId)!;
        return {
          label: r.label,
          snapshotId: r.snapshotId,
          excerpt: r.excerpt,
          location: r.location,
          sourceTitle: s.title,
          sourceKind: s.kind,
          canonicalUrl: s.canonicalUrl,
        };
      }),
  };
}

export async function getArtifactView(
  db: Db,
  userId: string,
  artifactId: string,
): Promise<ArtifactView | null> {
  const a = await db.artifact.findFirst({
    where: { id: artifactId, userId },
    select: artifactSelect,
  });
  return a ? toArtifactView(db, userId, a) : null;
}

export async function listTaskArtifacts(db: Db, userId: string, taskId: string, limit = 20) {
  const rows = await db.artifact.findMany({
    where: { userId, taskId },
    orderBy: [{ createdAt: "desc" }],
    take: limit,
    select: artifactSelect,
  });
  return Promise.all(rows.map((a) => toArtifactView(db, userId, a)));
}

/** A local edit by the student: new version, no model call, no approval needed. */
export async function editArtifact(
  db: Db,
  input: {
    userId: string;
    artifactId: string;
    title?: string;
    contentMarkdown?: string;
    reviewStatus?: "unreviewed" | "reviewed";
    requestId?: string;
  },
): Promise<ServiceOutcome<ArtifactView>> {
  const content = input.contentMarkdown;
  if (
    content !== undefined &&
    (content.trim().length === 0 || content.length > MAX_ARTIFACT_MARKDOWN)
  )
    return failOutcome("invalid_request", `Content must be 1–${MAX_ARTIFACT_MARKDOWN} characters.`);
  if (input.title !== undefined && (input.title.trim().length === 0 || input.title.length > 200))
    return failOutcome("invalid_request", "Title must be 1–200 characters.");
  return db.$transaction(async (tx) => {
    const a = await tx.artifact.findFirst({
      where: { id: input.artifactId, userId: input.userId },
      select: artifactSelect,
    });
    if (!a) return NOT_FOUND();
    const changesContent =
      (content !== undefined && content !== a.contentMarkdown) ||
      (input.title !== undefined && input.title !== a.title);
    if (!changesContent) {
      if (input.reviewStatus && input.reviewStatus !== a.reviewStatus) {
        const updated = await tx.artifact.update({
          where: { id: a.id },
          data: { reviewStatus: input.reviewStatus },
          select: artifactSelect,
        });
        await recordAudit(tx, {
          userId: input.userId,
          actor: "user",
          action: "artifact.review_status_changed",
          targetType: "artifact",
          targetId: a.id,
          metadata: { reviewStatus: input.reviewStatus },
          requestId: input.requestId,
        });
        return okOutcome(await toArtifactView(tx, input.userId, updated));
      }
      return okOutcome(await toArtifactView(tx, input.userId, a));
    }
    // Lock the task so concurrent versions of the same kind get distinct numbers.
    await tx.$queryRaw`SELECT id FROM tasks WHERE id = ${a.taskId}::uuid AND user_id = ${input.userId}::uuid FOR UPDATE`;
    const latest = await tx.artifact.findFirst({
      where: { userId: input.userId, taskId: a.taskId, kind: a.kind },
      orderBy: { version: "desc" },
      select: { version: true },
    });
    const created = await tx.artifact.create({
      data: {
        userId: input.userId,
        taskId: a.taskId,
        kind: a.kind,
        version: (latest?.version ?? a.version) + 1,
        origin: "student_edit",
        title: input.title ?? a.title,
        contentMarkdown: content ?? a.contentMarkdown,
        details: a.details as Prisma.InputJsonValue,
        parentArtifactId: a.id,
        model: a.model,
        promptVersion: a.promptVersion,
        reviewStatus: input.reviewStatus ?? "unreviewed",
      },
      select: artifactSelect,
    });
    await recordAudit(tx, {
      userId: input.userId,
      actor: "user",
      action: "artifact.edited",
      targetType: "artifact",
      targetId: created.id,
      metadata: { parentArtifactId: a.id, version: created.version },
      requestId: input.requestId,
    });
    return okOutcome(await toArtifactView(tx, input.userId, created), 201);
  });
}

/** Lowercase ASCII slug; never contains path separators or dots. */
export function safeFilename(base: string): string {
  const slug = base
    .normalize("NFKD")
    .replace(/[^\x20-\x7e]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return slug || "artifact";
}

export function exportArtifactMarkdown(a: ArtifactView): { filename: string; markdown: string } {
  const label = a.simulated
    ? "MOCK OUTPUT — synthetic, no AI model was called."
    : a.origin === "ai"
      ? `AI-generated draft (${a.model ?? "model unknown"}) for your review.`
      : "Edited by you from an AI-generated draft.";
  const lines = [
    `# ${a.title}`,
    "",
    `> ${label} DoMyDamnHW did not submit anything to Canvas or change any task.`,
    `> Kind: ${a.kind} · Version ${a.version} · Created ${a.createdAt}${a.constraint ? ` · Assistance rule: ${a.constraint}` : ""}`,
    "",
    a.contentMarkdown,
    "",
    "## Sources cited",
    "",
    ...(a.citations.length
      ? a.citations.map(
          (c) =>
            `- **${c.label}** — ${c.sourceTitle}${c.location ? ` (${c.location})` : ""}: "${c.excerpt}"`,
        )
      : ["- (none)"]),
  ];
  const section = (title: string, items: string[]) =>
    items.length ? ["", `## ${title}`, "", ...items.map((i) => `- ${i}`)] : [];
  lines.push(
    ...section("Assumptions", a.assumptions),
    ...section("Limitations", a.limitations),
    ...section("Before you use this, check", a.studentReviewChecklist),
    "",
  );
  return {
    filename: `domydamnhw-${a.kind}-v${a.version}-${safeFilename(a.title)}.md`,
    markdown: lines.join("\n"),
  };
}

export interface ExecutionView {
  id: string;
  proposalId: string;
  status: string;
  safeErrorCode: string | null;
  attempts: number;
  startedAt: string | null;
  finishedAt: string | null;
  artifactIds: string[];
  studyPlanId: string | null;
  usage: {
    state: string;
    reservedUsd: string;
    actualUsd: string | null;
    inputTokens: number | null;
    outputTokens: number | null;
    calls: number;
  } | null;
}

export async function getExecutionView(
  db: Db,
  userId: string,
  executionId: string,
): Promise<ExecutionView | null> {
  const e = await db.execution.findFirst({
    where: { id: executionId, userId },
    select: {
      id: true,
      proposalId: true,
      status: true,
      safeErrorCode: true,
      attempts: true,
      startedAt: true,
      finishedAt: true,
      artifacts: { select: { id: true } },
      studyPlan: { select: { id: true } },
      usage: {
        select: {
          state: true,
          reservedUsd: true,
          actualUsd: true,
          inputTokens: true,
          outputTokens: true,
          calls: true,
        },
      },
    },
  });
  if (!e) return null;
  return {
    id: e.id,
    proposalId: e.proposalId,
    status: e.status,
    safeErrorCode: e.safeErrorCode,
    attempts: e.attempts,
    startedAt: e.startedAt?.toISOString() ?? null,
    finishedAt: e.finishedAt?.toISOString() ?? null,
    artifactIds: e.artifacts.map((a) => a.id),
    studyPlanId: e.studyPlan?.id ?? null,
    usage: e.usage
      ? {
          state: e.usage.state,
          reservedUsd: e.usage.reservedUsd.toFixed(4),
          actualUsd: e.usage.actualUsd?.toFixed(4) ?? null,
          inputTokens: e.usage.inputTokens,
          outputTokens: e.usage.outputTokens,
          calls: e.usage.calls,
        }
      : null,
  };
}

export interface TaskAssistanceView {
  ai: { available: boolean; simulated: boolean; model: string | null; message: string | null };
  consent: boolean;
  budget: BudgetStatus;
  context: Pick<LiveAssistanceContext, "mode" | "restrictedAssessment" | "brief" | "mock"> & {
    modeLabel: string;
  };
  /** What the course mode allows right now, per action (re-checked on every request). */
  actions: Array<{
    action: AssistanceAction;
    label: string;
    allowed: boolean;
    reason: PolicyBlockReason | null;
    message: string | null;
    alternative: string | null;
  }>;
  proposals: ProposalView[];
  artifacts: ArtifactView[];
}

export async function getTaskAssistance(
  deps: { db: Db; now: Date; ai: AiAvailability },
  input: { userId: string; taskId: string; timeZone: string },
): Promise<TaskAssistanceView | null> {
  const ctx = await loadAssistanceContext(deps.db, { ...input, now: deps.now });
  if (!ctx) return null;
  const [consent, budget, proposals, artifacts] = await Promise.all([
    hasAiConsent(deps.db, input.userId),
    budgetStatus(deps.db, {
      userId: input.userId,
      now: deps.now,
      deploymentLimitUsd: deps.ai.available ? deps.ai.plan.dailyLimitUsd : deps.ai.dailyLimitUsd,
    }),
    listTaskProposals(deps.db, input.userId, input.taskId),
    listTaskArtifacts(deps.db, input.userId, input.taskId),
  ]);
  return {
    ai: deps.ai.available
      ? {
          available: true,
          simulated: deps.ai.plan.simulated,
          model: deps.ai.plan.model,
          message: null,
        }
      : { available: false, simulated: false, model: null, message: deps.ai.message },
    consent,
    budget,
    context: {
      mode: ctx.mode,
      modeLabel: COURSE_MODE_LABEL[ctx.mode.mode],
      restrictedAssessment: ctx.restrictedAssessment,
      brief: ctx.brief,
      mock: ctx.mock,
    },
    actions: ASSISTANCE_ACTIONS.map((action) => {
      const d = evaluateAssistance({
        action,
        mode: ctx.mode.mode,
        restrictedAssessment: ctx.restrictedAssessment,
      });
      return d.allowed
        ? {
            action,
            label: ACTION_LABEL[action],
            allowed: true,
            reason: null,
            message: null,
            alternative: null,
          }
        : {
            action,
            label: ACTION_LABEL[action],
            allowed: false,
            reason: d.reason,
            message: POLICY_BLOCK_MESSAGE[d.reason],
            alternative: d.alternative,
          };
    }),
    proposals,
    artifacts,
  };
}

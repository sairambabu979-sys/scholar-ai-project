/**
 * The single decision-and-enqueue entry point (SCHOLAR_AI_PLAN.md §5 immutable approvals,
 * §8 POST /proposals/:id/decision).
 *
 * In one transaction holding the proposal row lock:
 *  - an `Idempotency-Key` seen before replays its stored outcome (same body) or is refused
 *    (different body);
 *  - the client's `expectedHash` must equal the stored payload hash (no tampered or stale
 *    approvals);
 *  - expiry, source drift, the live course mode, consent, AI configuration and budget are all
 *    checked;
 *  - approving creates the approval, the execution (unique per proposal and per execution
 *    key), the budget reservation and the queued job together — or none of them.
 */
import { randomUUID } from "node:crypto";
import { enqueueJob, Prisma, recordAudit, type Db } from "@scholar/db";
import {
  APPROVAL_EXECUTION_TTL_MS,
  evaluateAssistance,
  hashCanonical,
  isAssistanceAction,
  type ProposalStatusValue,
} from "@scholar/domain";
import {
  closeOpenProposal,
  failOutcome,
  hasAiConsent,
  lockProposal,
  NOT_FOUND,
  okOutcome,
  reserveBudget,
  type AiAvailability,
  type ServiceOutcome,
} from "./assistance-engine.ts";
import { contentHashOf, loadAssistanceContext } from "./assistance-sources.ts";
import { PAYLOAD_VERSION, type ProposalPayload } from "./assistance-proposals.ts";
import { isStudyPayload, studyDriftReason, type StudyPayload } from "./study.ts";

export const ASSISTANCE_JOB = "assistance.generate";
export const DECISION_ROUTE = "proposals.decision";
export const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;
/** Model retries are bounded separately; the job allows a few attempts for transient errors. */
export const ASSISTANCE_JOB_MAX_ATTEMPTS = 3;

export const executionKeyFor = (proposalId: string) => `proposal:${proposalId}`;

export interface DecisionData {
  proposalId: string;
  status: ProposalStatusValue;
  executionId?: string;
  jobId?: string;
  approvalExpiresAt?: string;
}

export interface DecisionInput {
  userId: string;
  sessionId: string;
  proposalId: string;
  decision: "approve" | "reject";
  expectedHash: string;
  idempotencyKey: string;
  timeZone: string;
  requestId?: string;
}

/**
 * Check that what the owner reviewed still matches the live records and the live course mode.
 * Returns the reason the proposal must be invalidated, or null when nothing changed.
 */
export async function sourceDriftReason(
  db: Db | Prisma.TransactionClient,
  input: { userId: string; payload: ProposalPayload | StudyPayload; now: Date; timeZone: string },
): Promise<string | null> {
  if (isStudyPayload(input.payload))
    return studyDriftReason(db, { userId: input.userId, payload: input.payload });
  return assignmentDriftReason(db, { ...input, payload: input.payload });
}

async function assignmentDriftReason(
  db: Db | Prisma.TransactionClient,
  input: { userId: string; payload: ProposalPayload; now: Date; timeZone: string },
): Promise<string | null> {
  // Proposals from before course modes bind a different policy shape: never run them.
  if (input.payload.version !== PAYLOAD_VERSION || !isAssistanceAction(input.payload.action))
    return "payload_version_retired";
  const ctx = await loadAssistanceContext(db, {
    userId: input.userId,
    taskId: input.payload.taskId,
    now: input.now,
    timeZone: input.timeZone,
    action: input.payload.action,
  });
  if (!ctx) return "task_unavailable";
  if (ctx.taskDeleted) return "task_deleted";
  const live = new Map(ctx.sources.map((s) => [`${s.kind}:${s.sourceId}`, contentHashOf(s)]));
  const liveKinds = new Set(ctx.sources.map((s) => s.kind));
  for (const ref of input.payload.sources) {
    if (ref.kind === "student_text") continue; // immutable by construction
    const snapshot = await db.sourceSnapshot.findFirst({
      where: { id: ref.snapshotId, userId: input.userId },
      select: { sourceId: true, contentHash: true },
    });
    if (!snapshot || snapshot.contentHash !== ref.contentHash) return "snapshot_mismatch";
    const current = live.get(`${ref.kind}:${snapshot.sourceId}`);
    if (current !== ref.contentHash) return "sources_changed";
  }
  // A source that appeared since (e.g. a newly confirmed Canvas link) also changes the inputs.
  const approvedKinds = new Set(input.payload.sources.map((s) => s.kind));
  for (const kind of liveKinds) if (!approvedKinds.has(kind)) return "sources_changed";
  const bound = input.payload.policy;
  if (ctx.restrictedAssessment !== bound.restrictedAssessment) return "policy_changed";
  if (
    ctx.mode.mode !== bound.mode ||
    ctx.mode.scope !== bound.scope ||
    ctx.mode.courseId !== bound.courseId
  )
    return "course_mode_changed";
  // The live mode must still allow this action with the same constraint.
  const liveDecision = evaluateAssistance({
    action: input.payload.action,
    mode: ctx.mode.mode,
    restrictedAssessment: ctx.restrictedAssessment,
  });
  if (!liveDecision.allowed || liveDecision.constraint !== bound.constraint)
    return "course_mode_changed";
  return null;
}

export async function decideProposal(
  deps: { db: Db; now: Date; ai: AiAvailability },
  input: DecisionInput,
): Promise<ServiceOutcome<DecisionData>> {
  const requestHash = hashCanonical({
    proposalId: input.proposalId,
    decision: input.decision,
    expectedHash: input.expectedHash,
  });
  const now = deps.now;

  type Abort = { abort: ServiceOutcome<DecisionData> };
  try {
    return await deps.db.$transaction(async (tx) => {
      const locked = await lockProposal(tx, input.userId, input.proposalId);
      if (!locked) return NOT_FOUND();

      // Read the key only after taking the lock: a concurrent request with the same key has
      // either committed its record (replay it) or not started deciding.
      const prior = await tx.idempotencyKey.findUnique({
        where: {
          userId_route_key: {
            userId: input.userId,
            route: DECISION_ROUTE,
            key: input.idempotencyKey,
          },
        },
        select: { requestHash: true, responseBody: true },
      });
      if (prior) {
        if (prior.requestHash !== requestHash) {
          return failOutcome(
            "idempotency_key_reused",
            "This Idempotency-Key was already used for a different request.",
          );
        }
        return prior.responseBody as unknown as ServiceOutcome<DecisionData>;
      }

      /** Persist a final outcome for replay, then return it. */
      const remember = async (outcome: ServiceOutcome<DecisionData>) => {
        await tx.idempotencyKey.create({
          data: {
            userId: input.userId,
            route: DECISION_ROUTE,
            key: input.idempotencyKey,
            requestHash,
            responseStatus: outcome.status,
            responseBody: outcome as unknown as Prisma.InputJsonValue,
            expiresAt: new Date(now.getTime() + IDEMPOTENCY_TTL_MS),
          },
        });
        return outcome;
      };

      const proposal = await tx.proposal.findUniqueOrThrow({
        where: { id: input.proposalId },
        select: {
          id: true,
          taskId: true,
          status: true,
          payload: true,
          payloadHash: true,
          costCeilingUsd: true,
          provider: true,
          model: true,
          expiresAt: true,
        },
      });

      if (input.expectedHash !== proposal.payloadHash) {
        return remember(
          failOutcome(
            "stale",
            "The proposal you reviewed does not match the stored request. Reload and review it again.",
          ),
        );
      }
      const payload = proposal.payload as unknown as ProposalPayload | StudyPayload;
      if (hashCanonical(payload) !== proposal.payloadHash) {
        // Stored payload no longer matches its own hash: never approve it.
        await closeOpenProposal(tx, {
          userId: input.userId,
          proposalId: proposal.id,
          from: proposal.status,
          to: "invalidated",
          reason: "payload_integrity",
          now,
          actor: "system",
          requestId: input.requestId,
        });
        return remember(failOutcome("stale", "This proposal failed an integrity check."));
      }
      if (proposal.status !== "pending") {
        if (proposal.status === "expired")
          return remember(failOutcome("expired", "This proposal expired. Create a new one."));
        return remember(
          failOutcome("conflict", `This proposal was already ${proposal.status}.`, {
            status: proposal.status,
          }),
        );
      }
      if (now.getTime() >= proposal.expiresAt.getTime()) {
        await closeOpenProposal(tx, {
          userId: input.userId,
          proposalId: proposal.id,
          from: "pending",
          to: "expired",
          reason: "decision_window_passed",
          now,
          actor: "system",
          requestId: input.requestId,
        });
        return remember(failOutcome("expired", "This proposal expired. Create a new one."));
      }

      const drift = await sourceDriftReason(tx, {
        userId: input.userId,
        payload,
        now,
        timeZone: input.timeZone,
      });
      if (drift) {
        await closeOpenProposal(tx, {
          userId: input.userId,
          proposalId: proposal.id,
          from: "pending",
          to: "invalidated",
          reason: drift,
          now,
          actor: "system",
          requestId: input.requestId,
        });
        return remember(
          failOutcome(
            "stale",
            "Something this request depends on changed since it was created (the material, the test, the course mode or your context). Review a new request.",
            { reason: drift },
          ),
        );
      }

      if (input.decision === "reject") {
        await tx.approval.create({
          data: {
            userId: input.userId,
            proposalId: proposal.id,
            payloadHash: proposal.payloadHash,
            decision: "rejected",
            actor: "user",
            sessionId: input.sessionId,
            decidedAt: now,
            requestId: input.requestId,
          },
        });
        await tx.proposal.update({
          where: { id: proposal.id },
          data: { status: "rejected", statusReason: "rejected_by_student", statusChangedAt: now },
        });
        await recordAudit(tx, {
          userId: input.userId,
          actor: "user",
          action: "proposal.rejected",
          targetType: "proposal",
          targetId: proposal.id,
          requestId: input.requestId,
        });
        return remember(okOutcome({ proposalId: proposal.id, status: "rejected" }));
      }

      // --- approve: preconditions that may change later are not remembered -------------
      const abort = (o: ServiceOutcome<DecisionData>): never => {
        throw { abort: o } satisfies Abort;
      };
      if (!(await hasAiConsent(tx, input.userId))) {
        abort(
          failOutcome(
            "consent_required",
            "Allow Scholar AI to send the selected material to the AI provider before approving.",
          ),
        );
      }
      if (!deps.ai.available) abort(failOutcome("capability_unavailable", deps.ai.message));
      const plan = deps.ai.available ? deps.ai.plan : null;
      if (!plan || plan.providerId !== proposal.provider || plan.model !== proposal.model) {
        await closeOpenProposal(tx, {
          userId: input.userId,
          proposalId: proposal.id,
          from: "pending",
          to: "invalidated",
          reason: "ai_configuration_changed",
          now,
          actor: "system",
          requestId: input.requestId,
        });
        return remember(
          failOutcome(
            "stale",
            "The AI configuration changed since this proposal was created. Review a new proposal.",
          ),
        );
      }

      const approvalId = randomUUID();
      const executionId = randomUUID();
      const approvalExpiresAt = new Date(now.getTime() + APPROVAL_EXECUTION_TTL_MS);
      await tx.approval.create({
        data: {
          id: approvalId,
          userId: input.userId,
          proposalId: proposal.id,
          payloadHash: proposal.payloadHash,
          decision: "approved",
          actor: "user",
          sessionId: input.sessionId,
          decidedAt: now,
          expiresAt: approvalExpiresAt,
          requestId: input.requestId,
        },
      });
      await tx.execution.create({
        data: {
          id: executionId,
          userId: input.userId,
          proposalId: proposal.id,
          approvalId,
          executionKey: executionKeyFor(proposal.id),
          payloadHash: proposal.payloadHash,
          status: "queued",
        },
      });
      const budget = await reserveBudget(tx, {
        userId: input.userId,
        executionId,
        provider: proposal.provider,
        model: proposal.model,
        amountUsd: Number(proposal.costCeilingUsd),
        now,
        deploymentLimitUsd: plan.dailyLimitUsd,
      });
      if (!budget.ok) {
        abort(
          failOutcome(
            "budget_exceeded",
            `Approving would exceed the AI spending limit: this request may cost up to $${Number(proposal.costCeilingUsd).toFixed(4)} and $${budget.status.remainingUsd.toFixed(4)} remains in the current 24-hour window.`,
            {
              costCeilingUsd: Number(proposal.costCeilingUsd).toFixed(4),
              remainingUsd: budget.status.remainingUsd.toFixed(4),
            },
          ),
        );
      }
      const job = await enqueueJob(tx, {
        userId: input.userId,
        kind: ASSISTANCE_JOB,
        dedupeKey: `execution:${executionId}`,
        payload: { executionId },
        runAt: now,
        maxAttempts: ASSISTANCE_JOB_MAX_ATTEMPTS,
      });
      await tx.execution.update({ where: { id: executionId }, data: { jobId: job.id } });
      await tx.proposal.update({
        where: { id: proposal.id },
        data: { status: "approved", statusReason: null, statusChangedAt: now },
      });
      await recordAudit(tx, {
        userId: input.userId,
        actor: "user",
        action: "proposal.approved",
        targetType: "proposal",
        targetId: proposal.id,
        metadata: {
          executionId,
          jobId: job.id,
          costCeilingUsd: Number(proposal.costCeilingUsd).toFixed(4),
          approvalExpiresAt: approvalExpiresAt.toISOString(),
        },
        requestId: input.requestId,
      });
      return remember(
        okOutcome(
          {
            proposalId: proposal.id,
            status: "approved",
            executionId,
            jobId: job.id,
            approvalExpiresAt: approvalExpiresAt.toISOString(),
          },
          202,
        ),
      );
    });
  } catch (e) {
    if (e && typeof e === "object" && "abort" in e) return (e as Abort).abort;
    // The same key was committed concurrently for a different proposal: nothing was applied.
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
      return failOutcome(
        "idempotency_key_reused",
        "This Idempotency-Key was already used for a different request.",
      );
    }
    throw e;
  }
}

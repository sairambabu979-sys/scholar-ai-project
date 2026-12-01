/**
 * Shared pieces of the approval engine (SCHOLAR_AI_PLAN.md §5): AI configuration, data-use
 * consent, budget reservations and the cleanup that closes an open proposal.
 */
import type { AppEnv } from "@scholar/config";
import { cancelJob, recordAudit, type Db, type Prisma } from "@scholar/db";
import { MOCK_MODEL_ID, priceFor, type ModelPrice } from "@scholar/ai";
import { canTransition, type ProposalStatusValue } from "@scholar/domain";

// ---------------------------------------------------------------------------------------
// Outcomes
// ---------------------------------------------------------------------------------------

export type ServiceErrorCode =
  | "not_found"
  | "invalid_request"
  | "capability_unavailable"
  | "consent_required"
  | "policy_blocked"
  | "budget_exceeded"
  | "stale"
  | "conflict"
  | "expired"
  | "idempotency_key_reused";

export type ServiceOutcome<T> =
  | { ok: true; status: 200 | 201 | 202; data: T }
  | {
      ok: false;
      status: 403 | 404 | 409 | 410 | 422;
      code: ServiceErrorCode;
      message: string;
      details?: Record<string, unknown>;
    };

export const okOutcome = <T>(data: T, status: 200 | 201 | 202 = 200): ServiceOutcome<T> => ({
  ok: true,
  status,
  data,
});

const STATUS_FOR: Record<ServiceErrorCode, 403 | 404 | 409 | 410 | 422> = {
  not_found: 404,
  invalid_request: 422,
  capability_unavailable: 403,
  consent_required: 403,
  policy_blocked: 422,
  budget_exceeded: 422,
  stale: 409,
  conflict: 409,
  expired: 410,
  idempotency_key_reused: 409,
};

export function failOutcome<T = never>(
  code: ServiceErrorCode,
  message: string,
  details?: Record<string, unknown>,
): ServiceOutcome<T> {
  return { ok: false, status: STATUS_FOR[code], code, message, details };
}

export const NOT_FOUND = () => failOutcome("not_found", "Not found");

// ---------------------------------------------------------------------------------------
// AI configuration
// ---------------------------------------------------------------------------------------

export interface AiPlan {
  /** Provider id the worker must present ("mock" or "anthropic"). */
  providerId: string;
  model: string;
  price: ModelPrice;
  effort: "low" | "medium" | "high";
  timeoutMs: number;
  /** True when no real model is called; shown to the student on every proposal. */
  simulated: boolean;
  /** Deployment-wide ceiling over a rolling 24 hours. */
  dailyLimitUsd: number;
}

export type AiAvailability =
  | { available: true; plan: AiPlan }
  | {
      available: false;
      reason: "ai_not_configured" | "ai_model_unpriced";
      message: string;
      dailyLimitUsd: number;
    };

export function aiAvailabilityFromEnv(
  env: Pick<AppEnv, "ai" | "integrationsMode">,
): AiAvailability {
  if (env.integrationsMode === "mock") {
    return {
      available: true,
      plan: {
        providerId: "mock",
        model: MOCK_MODEL_ID,
        price: priceFor(MOCK_MODEL_ID)!,
        effort: env.ai.effort,
        timeoutMs: env.ai.timeoutMs,
        simulated: true,
        dailyLimitUsd: env.ai.dailyLimitUsd,
      },
    };
  }
  if (!env.ai.apiKeyConfigured) {
    return {
      available: false,
      reason: "ai_not_configured",
      message:
        "AI assistance is unavailable: no AI provider API key is configured for this deployment.",
      dailyLimitUsd: env.ai.dailyLimitUsd,
    };
  }
  const price = priceFor(env.ai.model);
  if (!price) {
    return {
      available: false,
      reason: "ai_model_unpriced",
      message: `AI assistance is unavailable: no price is recorded for model ${env.ai.model}, so a cost ceiling cannot be computed.`,
      dailyLimitUsd: env.ai.dailyLimitUsd,
    };
  }
  return {
    available: true,
    plan: {
      providerId: env.ai.provider,
      model: env.ai.model,
      price,
      effort: env.ai.effort,
      timeoutMs: env.ai.timeoutMs,
      simulated: false,
      dailyLimitUsd: env.ai.dailyLimitUsd,
    },
  };
}

// ---------------------------------------------------------------------------------------
// Data-use consent (plan §4.1 step 7)
// ---------------------------------------------------------------------------------------

export const AI_DATA_USE_NOTICE_VERSION = "2026-11-24.v1";

export const AI_DATA_USE_NOTICE = [
  "When you approve an assistance request, Scholar AI sends only the sources listed on that request — the task, the confirmed assignment details, your own context or pasted work, and your assistance policy — to the configured AI provider (Anthropic's Claude API in live mode).",
  "It never sends passwords, sign-in tokens, other tasks, or other courses' material.",
  "The provider's data retention depends on the deployment's account settings; Scholar AI makes no zero-retention claim.",
  "You can withdraw this permission at any time in Settings; approved requests that have not started will then not run.",
];

export async function hasAiConsent(
  db: Db | Prisma.TransactionClient,
  userId: string,
): Promise<boolean> {
  const p = await db.preference.findUnique({
    where: { userId },
    select: { aiDataUseConsent: true, aiDataUseNoticeVersion: true },
  });
  return p?.aiDataUseConsent === true && p.aiDataUseNoticeVersion === AI_DATA_USE_NOTICE_VERSION;
}

export async function setAiConsent(
  db: Db,
  input: { userId: string; consent: boolean; now: Date; requestId?: string },
): Promise<void> {
  await db.$transaction(async (tx) => {
    await tx.preference.upsert({
      where: { userId: input.userId },
      create: {
        userId: input.userId,
        aiDataUseConsent: input.consent,
        aiDataUseNoticeVersion: AI_DATA_USE_NOTICE_VERSION,
        aiDataUseDecidedAt: input.now,
      },
      update: {
        aiDataUseConsent: input.consent,
        aiDataUseNoticeVersion: AI_DATA_USE_NOTICE_VERSION,
        aiDataUseDecidedAt: input.now,
      },
    });
    await recordAudit(tx, {
      userId: input.userId,
      actor: "user",
      action: input.consent ? "ai_consent.granted" : "ai_consent.withdrawn",
      metadata: { noticeVersion: AI_DATA_USE_NOTICE_VERSION },
      requestId: input.requestId,
    });
  });
}

// ---------------------------------------------------------------------------------------
// Budget reservations (plan §5: atomic reservation across concurrent jobs)
// ---------------------------------------------------------------------------------------

export const BUDGET_WINDOW_MS = 24 * 60 * 60 * 1000;
/** Arbitrary constant naming the single advisory lock that serializes reservations. */
const BUDGET_LOCK_KEY = 735_201_104;

const toNumber = (v: Prisma.Decimal | number | string | null | undefined) =>
  v === null || v === undefined ? 0 : Number(v);

async function spentSince(
  tx: Db | Prisma.TransactionClient,
  since: Date,
  userId?: string,
): Promise<number> {
  const rows = await tx.$queryRaw<Array<{ total: Prisma.Decimal | null }>>`
    SELECT COALESCE(SUM(CASE WHEN state = 'reserved' THEN reserved_usd
                             WHEN state = 'settled' THEN COALESCE(actual_usd, reserved_usd)
                             ELSE 0 END), 0) AS total
    FROM ai_usage
    WHERE reserved_at > ${since}::timestamptz
      AND (${userId ?? null}::uuid IS NULL OR user_id = ${userId ?? null}::uuid)`;
  return toNumber(rows[0]?.total);
}

export interface BudgetStatus {
  windowHours: number;
  userLimitUsd: number;
  deploymentLimitUsd: number;
  userSpentUsd: number;
  deploymentSpentUsd: number;
  remainingUsd: number;
}

export async function budgetStatus(
  db: Db | Prisma.TransactionClient,
  input: { userId: string; now: Date; deploymentLimitUsd: number },
): Promise<BudgetStatus> {
  const since = new Date(input.now.getTime() - BUDGET_WINDOW_MS);
  const pref = await db.preference.findUnique({
    where: { userId: input.userId },
    select: { aiDailyLimitUsd: true },
  });
  const userLimitUsd = Math.min(
    pref?.aiDailyLimitUsd != null ? toNumber(pref.aiDailyLimitUsd) : input.deploymentLimitUsd,
    input.deploymentLimitUsd,
  );
  // Sequential on purpose: inside a transaction both queries share one connection.
  const userSpentUsd = await spentSince(db, since, input.userId);
  const deploymentSpentUsd = await spentSince(db, since);
  return {
    windowHours: 24,
    userLimitUsd,
    deploymentLimitUsd: input.deploymentLimitUsd,
    userSpentUsd,
    deploymentSpentUsd,
    remainingUsd: Math.max(
      0,
      Math.min(userLimitUsd - userSpentUsd, input.deploymentLimitUsd - deploymentSpentUsd),
    ),
  };
}

/**
 * Reserve `amountUsd` for an execution, or refuse. Runs inside the approval transaction under
 * a transaction-scoped advisory lock, so concurrent approvals cannot jointly overspend.
 */
export async function reserveBudget(
  tx: Prisma.TransactionClient,
  input: {
    userId: string;
    executionId: string;
    provider: string;
    model: string;
    amountUsd: number;
    now: Date;
    deploymentLimitUsd: number;
  },
): Promise<{ ok: true } | { ok: false; status: BudgetStatus }> {
  await tx.$queryRaw`SELECT 1 AS locked FROM (SELECT pg_advisory_xact_lock(${BUDGET_LOCK_KEY}::bigint)) AS l`;
  const status = await budgetStatus(tx, input);
  // Compare in ten-thousandths of a dollar to avoid floating-point drift.
  const units = (usd: number) => Math.round(usd * 10_000);
  if (units(input.amountUsd) > units(status.remainingUsd)) return { ok: false, status };
  await tx.aiUsage.create({
    data: {
      userId: input.userId,
      executionId: input.executionId,
      provider: input.provider,
      model: input.model,
      state: "reserved",
      reservedUsd: input.amountUsd.toFixed(4),
      reservedAt: input.now,
    },
  });
  return { ok: true };
}

/** Return an unused reservation (no paid call was made). */
export async function releaseUsage(
  tx: Db | Prisma.TransactionClient,
  userId: string,
  executionId: string,
  now: Date,
): Promise<void> {
  await tx.aiUsage.updateMany({
    where: { userId, executionId, state: "reserved" },
    data: { state: "released", actualUsd: "0", settledAt: now },
  });
}

/** Record actual usage for an execution whose model calls happened (or may have happened). */
export async function settleUsage(
  tx: Db | Prisma.TransactionClient,
  input: {
    userId: string;
    executionId: string;
    now: Date;
    actualUsd: number;
    inputTokens: number;
    outputTokens: number;
    calls: number;
  },
): Promise<void> {
  await tx.aiUsage.updateMany({
    where: { userId: input.userId, executionId: input.executionId, state: "reserved" },
    data: {
      state: "settled",
      actualUsd: input.actualUsd.toFixed(4),
      inputTokens: input.inputTokens,
      outputTokens: input.outputTokens,
      calls: input.calls,
      settledAt: input.now,
    },
  });
}

// ---------------------------------------------------------------------------------------
// Closing open proposals (supersede, policy change, cancel, expiry)
// ---------------------------------------------------------------------------------------

/**
 * Move an open (draft/pending/approved) proposal to a terminal status, cancelling its queued
 * execution and job and releasing any reservation. Returns false when the proposal had already
 * moved on (the caller must hold the proposal row lock).
 */
export async function closeOpenProposal(
  tx: Prisma.TransactionClient,
  input: {
    userId: string;
    proposalId: string;
    from: ProposalStatusValue;
    to: "cancelled" | "expired" | "invalidated";
    reason: string;
    now: Date;
    actor: "user" | "system" | "worker";
    requestId?: string;
  },
): Promise<boolean> {
  if (!canTransition(input.from, input.to)) return false;
  const moved = await tx.proposal.updateMany({
    where: { id: input.proposalId, userId: input.userId, status: input.from },
    data: { status: input.to, statusReason: input.reason, statusChangedAt: input.now },
  });
  if (moved.count !== 1) return false;
  const execution = await tx.execution.findFirst({
    where: { proposalId: input.proposalId, userId: input.userId, status: "queued" },
    select: { id: true, jobId: true },
  });
  if (execution) {
    await tx.execution.update({
      where: { id: execution.id },
      data: {
        status: input.to,
        safeErrorCode: input.reason,
        finishedAt: input.now,
        cancelRequested: true,
      },
    });
    if (execution.jobId) await cancelJob(tx, input.userId, execution.jobId, input.now);
    await releaseUsage(tx, input.userId, execution.id, input.now);
  }
  await recordAudit(tx, {
    userId: input.userId,
    actor: input.actor,
    action: `proposal.${input.to}`,
    targetType: "proposal",
    targetId: input.proposalId,
    metadata: { from: input.from, reason: input.reason },
    requestId: input.requestId,
  });
  return true;
}

/** Lock an owned proposal row for the rest of the transaction; null if absent or foreign. */
export async function lockProposal(
  tx: Prisma.TransactionClient,
  userId: string,
  proposalId: string,
): Promise<{ id: string; status: ProposalStatusValue } | null> {
  const rows = await tx.$queryRaw<Array<{ id: string; status: ProposalStatusValue }>>`
    SELECT id, status::text AS status FROM proposals
    WHERE id = ${proposalId}::uuid AND user_id = ${userId}::uuid
    FOR UPDATE`;
  return rows[0] ?? null;
}

/** Lock an owned task row (serializes proposal creation and policy changes per task). */
export async function lockTask(
  tx: Prisma.TransactionClient,
  userId: string,
  taskId: string,
): Promise<boolean> {
  const rows = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM tasks WHERE id = ${taskId}::uuid AND user_id = ${userId}::uuid FOR UPDATE`;
  return rows.length === 1;
}

/** Invalidate every open proposal for a task (its inputs or policy changed). */
export async function invalidateOpenProposalsForTask(
  tx: Prisma.TransactionClient,
  input: {
    userId: string;
    taskId: string;
    reason: string;
    now: Date;
    actor: "user" | "system" | "worker";
    requestId?: string;
    action?: string;
  },
): Promise<number> {
  const open = await tx.$queryRaw<Array<{ id: string; status: ProposalStatusValue }>>`
    SELECT id, status::text AS status FROM proposals
    WHERE user_id = ${input.userId}::uuid AND task_id = ${input.taskId}::uuid
      AND status IN ('draft', 'pending', 'approved')
      AND (${input.action ?? null}::text IS NULL OR action::text = ${input.action ?? null}::text)
    FOR UPDATE`;
  let n = 0;
  for (const p of open) {
    if (
      await closeOpenProposal(tx, {
        userId: input.userId,
        proposalId: p.id,
        from: p.status,
        to: "invalidated",
        reason: input.reason,
        now: input.now,
        actor: input.actor,
        requestId: input.requestId,
      })
    )
      n++;
  }
  return n;
}

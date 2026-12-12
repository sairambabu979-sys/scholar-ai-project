/**
 * Worker-side execution of an approved assistance proposal (SCHOLAR_AI_PLAN.md §4.4 steps 5–7,
 * §5, §9).
 *
 * Phase A (one transaction, proposal row locked) rechecks everything the approval bound —
 * ownership, payload integrity, approval expiry and single use, data-use consent, source and
 * course-mode drift, AI configuration and the budget reservation — then claims the approval
 * (approved → executing). Any failed check ends the proposal without a model call.
 *
 * Phase B sends exactly the approved snapshots (never re-read live records) to the provider,
 * validates the output, allows at most one repair within the reservation, and saves a
 * versioned artifact. `model_call_started_at` is written before every paid call: if a worker
 * dies mid-call, the next attempt records `unknown_outcome` instead of calling again.
 */
import { recordAudit, type Db, type Prisma } from "@scholar/db";
import {
  ARTIFACT_KIND_FOR_ACTION,
  evaluateAssistance,
  hashCanonical,
  type Clock,
} from "@scholar/domain";
import {
  ASSISTANCE_ARTIFACT_JSON_SCHEMA,
  ARTIFACT_SCHEMA_VERSION,
  PROMPT_VERSION,
  actualCostUsd,
  buildRepairPrompt,
  callCeilingUsd,
  isAiProviderError,
  priceFor,
  utf8Bytes,
  validateAssistanceOutput,
  type AiGenerateResult,
  type AiProvider,
  type ValidatedArtifact,
} from "@scholar/ai";
import { ProviderError } from "@scholar/integrations";
import type { Logger } from "@scholar/security";
import {
  closeOpenProposal,
  hasAiConsent,
  lockProposal,
  lockTask,
  releaseUsage,
  settleUsage,
  type AiAvailability,
} from "./assistance-engine.ts";
import { sourceDriftReason } from "./assistance-decision.ts";
import { promptForPayload, type ProposalPayload } from "./assistance-proposals.ts";

export interface ExecuteDeps {
  db: Db;
  clock: Clock;
  logger: Logger;
  provider: AiProvider;
  ai: AiAvailability;
}

export interface ExecuteInput {
  userId: string;
  executionId: string;
  /** Cooperative cancellation (job cancel flag or lost lease). */
  isCancelled: () => Promise<boolean>;
  /** True on the job's last allowed attempt: retryable errors then end the execution. */
  finalAttempt: boolean;
}

export interface ExecuteResult {
  executionStatus: string;
  artifactId?: string;
  code?: string;
}

interface Snapshot {
  id: string;
  kind: string;
  title: string;
  text: string;
  canonicalUrl: string | null;
}

type Claim =
  | { done: ExecuteResult }
  | {
      run: {
        proposalId: string;
        taskId: string;
        payload: ProposalPayload;
        snapshots: Snapshot[];
        reservedUsd: number;
      };
    };

const TERMINAL = new Set([
  "succeeded",
  "failed",
  "unknown_outcome",
  "cancelled",
  "invalidated",
  "expired",
]);

async function claimExecution(deps: ExecuteDeps, input: ExecuteInput, now: Date): Promise<Claim> {
  const { db } = deps;
  return db.$transaction(async (tx) => {
    const head = await tx.execution.findFirst({
      where: { id: input.executionId, userId: input.userId },
      select: { proposalId: true },
    });
    if (!head) return { done: { executionStatus: "not_found" } };
    await lockProposal(tx, input.userId, head.proposalId);
    // Flat, sequential reads: nested selects would run concurrent queries on this
    // transaction's single connection (see loadTaskRow in assistance-sources.ts).
    const ex = await tx.execution.findUniqueOrThrow({
      where: { id: input.executionId },
      select: {
        id: true,
        status: true,
        payloadHash: true,
        cancelRequested: true,
        modelCallStartedAt: true,
        approvalId: true,
      },
    });
    const approval = await tx.approval.findFirstOrThrow({
      where: { id: ex.approvalId, userId: input.userId },
      select: { id: true, decision: true, payloadHash: true, expiresAt: true, consumedAt: true },
    });
    const usage = await tx.aiUsage.findFirst({
      where: { executionId: ex.id, userId: input.userId },
      select: { state: true, reservedUsd: true },
    });
    const proposal = await tx.proposal.findFirstOrThrow({
      where: { id: head.proposalId, userId: input.userId },
      select: { id: true, taskId: true, status: true, payload: true, payloadHash: true },
    });
    const links = await tx.proposalSource.findMany({
      where: { proposalId: proposal.id, userId: input.userId },
      orderBy: { position: "asc" },
      select: { snapshotId: true },
    });
    const snapshotRows = await tx.sourceSnapshot.findMany({
      where: { id: { in: links.map((l) => l.snapshotId) }, userId: input.userId },
      select: { id: true, kind: true, title: true, text: true, canonicalUrl: true },
    });
    const byId = new Map(snapshotRows.map((r) => [r.id, r]));
    const payload = proposal.payload as unknown as ProposalPayload;
    const run = {
      proposalId: proposal.id,
      taskId: proposal.taskId,
      payload,
      snapshots: links.flatMap((l) => {
        const row = byId.get(l.snapshotId);
        return row ? [row] : [];
      }),
      reservedUsd: Number(usage?.reservedUsd ?? 0),
    };

    if (TERMINAL.has(ex.status)) return { done: { executionStatus: ex.status } };

    if (ex.status === "running") {
      if (ex.modelCallStartedAt) {
        // A previous attempt died during a paid call: the model may have run. Never repeat.
        await finishExecution(tx, deps, {
          userId: input.userId,
          executionId: ex.id,
          proposalId: proposal.id,
          to: "unknown_outcome",
          code: "worker_lost_during_model_call",
          now,
          usage: {
            settle: true,
            actualUsd: run.reservedUsd,
            inputTokens: 0,
            outputTokens: 0,
            calls: 1,
          },
        });
        return {
          done: { executionStatus: "unknown_outcome", code: "worker_lost_during_model_call" },
        };
      }
      if (ex.cancelRequested) {
        await finishExecution(tx, deps, {
          userId: input.userId,
          executionId: ex.id,
          proposalId: proposal.id,
          to: "cancelled",
          code: "cancelled_by_student",
          now,
          usage: { settle: false },
        });
        return { done: { executionStatus: "cancelled" } };
      }
      // Failed before any paid call (e.g. provider 503): resume the same execution.
      await tx.execution.update({ where: { id: ex.id }, data: { attempts: { increment: 1 } } });
      return { run };
    }

    // --- status queued: recheck every binding before claiming the approval --------------
    const close = async (to: "cancelled" | "expired" | "invalidated", reason: string) => {
      await closeOpenProposal(tx, {
        userId: input.userId,
        proposalId: proposal.id,
        from: "approved",
        to,
        reason,
        now,
        actor: "worker",
      });
      deps.logger.warn("assistance.execution_refused", { executionId: ex.id, reason });
      return { done: { executionStatus: to, code: reason } } as Claim;
    };

    if (proposal.status !== "approved") return { done: { executionStatus: proposal.status } };
    if (ex.cancelRequested) return close("cancelled", "cancelled_by_student");
    if (approval.decision !== "approved" || approval.consumedAt)
      return close("invalidated", "approval_not_usable");
    if (!approval.expiresAt || now.getTime() >= approval.expiresAt.getTime())
      return close("expired", "approval_window_passed");
    const hash = hashCanonical(payload);
    if (
      hash !== proposal.payloadHash ||
      approval.payloadHash !== proposal.payloadHash ||
      ex.payloadHash !== proposal.payloadHash
    )
      return close("invalidated", "payload_integrity");
    if (!(await hasAiConsent(tx, input.userId))) return close("invalidated", "consent_withdrawn");

    const user = await tx.user.findUniqueOrThrow({
      where: { id: input.userId },
      select: { timezone: true },
    });
    const drift = await sourceDriftReason(tx, {
      userId: input.userId,
      payload,
      now,
      timeZone: user.timezone ?? "UTC",
    });
    if (drift) return close("invalidated", drift);
    const policy = evaluateAssistance({
      action: payload.action,
      mode: payload.policy.mode,
      restrictedAssessment: payload.policy.restrictedAssessment,
    });
    if (!policy.allowed || policy.constraint !== payload.policy.constraint)
      return close("invalidated", "policy_changed");

    const plan = deps.ai.available ? deps.ai.plan : null;
    if (
      !plan ||
      deps.provider.id !== payload.ai.provider ||
      deps.provider.simulated !== payload.ai.simulated ||
      plan.model !== payload.ai.model ||
      payload.ai.promptVersion !== PROMPT_VERSION
    )
      return close("invalidated", "ai_configuration_changed");
    if (usage?.state !== "reserved" || run.reservedUsd < Number(payload.costCeilingUsd))
      return close("invalidated", "budget_reservation_missing");

    const claimed = await tx.proposal.updateMany({
      where: { id: proposal.id, status: "approved" },
      data: { status: "executing", statusChangedAt: now },
    });
    const consumed = await tx.approval.updateMany({
      where: { id: approval.id, consumedAt: null },
      data: { consumedAt: now },
    });
    if (claimed.count !== 1 || consumed.count !== 1) throw new Error("approval claim raced");
    await tx.execution.update({
      where: { id: ex.id },
      data: { status: "running", startedAt: now, attempts: { increment: 1 } },
    });
    await recordAudit(tx, {
      userId: input.userId,
      actor: "worker",
      action: "execution.started",
      targetType: "execution",
      targetId: ex.id,
      metadata: { proposalId: proposal.id },
    });
    return { run };
  });
}

type UsageOutcome =
  | { settle: false }
  | {
      settle: true;
      actualUsd: number;
      inputTokens: number;
      outputTokens: number;
      calls: number;
    };

/** Move executing → terminal (fenced on current status). Returns false if already moved. */
async function finishExecution(
  tx: Prisma.TransactionClient,
  deps: Pick<ExecuteDeps, "logger">,
  input: {
    userId: string;
    executionId: string;
    proposalId: string;
    to: "failed" | "unknown_outcome" | "cancelled" | "succeeded";
    code: string | null;
    now: Date;
    usage: UsageOutcome;
    modelCallFinished?: boolean;
    auditMetadata?: Record<string, unknown>;
  },
): Promise<boolean> {
  const moved = await tx.proposal.updateMany({
    where: { id: input.proposalId, userId: input.userId, status: "executing" },
    data: { status: input.to, statusReason: input.code, statusChangedAt: input.now },
  });
  const exMoved = await tx.execution.updateMany({
    where: { id: input.executionId, userId: input.userId, status: "running" },
    data: {
      status: input.to,
      safeErrorCode: input.code,
      finishedAt: input.now,
      ...(input.modelCallFinished ? { modelCallFinishedAt: input.now } : {}),
    },
  });
  if (moved.count !== 1 || exMoved.count !== 1) {
    deps.logger.warn("assistance.execution_fenced", { executionId: input.executionId });
    return false;
  }
  if (input.usage.settle) {
    await settleUsage(tx, {
      userId: input.userId,
      executionId: input.executionId,
      now: input.now,
      actualUsd: input.usage.actualUsd,
      inputTokens: input.usage.inputTokens,
      outputTokens: input.usage.outputTokens,
      calls: input.usage.calls,
    });
  } else {
    await releaseUsage(tx, input.userId, input.executionId, input.now);
  }
  await recordAudit(tx, {
    userId: input.userId,
    actor: "worker",
    action: `execution.${input.to}`,
    targetType: "execution",
    targetId: input.executionId,
    metadata: {
      proposalId: input.proposalId,
      code: input.code,
      ...(input.usage.settle
        ? {
            calls: input.usage.calls,
            inputTokens: input.usage.inputTokens,
            outputTokens: input.usage.outputTokens,
            actualUsd: input.usage.actualUsd.toFixed(4),
          }
        : { calls: 0 }),
      ...input.auditMetadata,
    },
  });
  return true;
}

export async function runAssistanceExecution(
  deps: ExecuteDeps,
  input: ExecuteInput,
): Promise<ExecuteResult> {
  const { db, logger } = deps;
  const claim = await claimExecution(deps, input, deps.clock.now());
  if ("done" in claim) return claim.done;
  const { payload, snapshots, reservedUsd, proposalId, taskId } = claim.run;
  const price = priceFor(payload.ai.model);
  const base = { userId: input.userId, executionId: input.executionId, proposalId };

  const finish = async (
    to: "failed" | "unknown_outcome" | "cancelled",
    code: string,
    usage: UsageOutcome,
  ): Promise<ExecuteResult> => {
    await db.$transaction(async (tx) => {
      await lockTask(tx, input.userId, taskId);
      await lockProposal(tx, input.userId, proposalId);
      await finishExecution(tx, deps, {
        ...base,
        to,
        code,
        now: deps.clock.now(),
        usage,
        modelCallFinished: to !== "unknown_outcome" && usage.settle,
      });
    });
    logger.info("assistance.execution_finished", {
      executionId: input.executionId,
      status: to,
      code,
    });
    return { executionStatus: to, code };
  };

  if (!price) return finish("failed", "ai_model_unpriced", { settle: false });

  const kind = ARTIFACT_KIND_FOR_ACTION[payload.action];
  const original = promptForPayload(payload, snapshots);
  const schemaBytes = utf8Bytes(JSON.stringify(ASSISTANCE_ARTIFACT_JSON_SCHEMA));
  const validationSources = original.sources.map((s) => ({
    label: s.label,
    snapshotId: s.snapshotId,
    text: s.text,
    title: s.title,
  }));

  const spent = { inputTokens: 0, outputTokens: 0, calls: 0, usd: 0 };
  const settled = (extraUsd = 0): UsageOutcome => ({
    settle: true,
    actualUsd: Math.min(reservedUsd, spent.usd + extraUsd),
    inputTokens: spent.inputTokens,
    outputTokens: spent.outputTokens,
    calls: spent.calls,
  });

  let prompt = original;
  let lastProblems: string[] = [];
  let lastCode = "";
  let lastText = "";
  for (let call = 0; call < payload.ai.maxCalls; call++) {
    if (await input.isCancelled()) {
      return finish(
        "cancelled",
        "cancelled_by_student",
        spent.calls ? settled() : { settle: false },
      );
    }
    if (call > 0) {
      prompt = { ...original, ...buildRepairPrompt(original, lastText, lastProblems) };
    }
    const ceiling = callCeilingUsd({
      price,
      promptBytes: utf8Bytes(prompt.system) + utf8Bytes(prompt.user),
      schemaBytes,
      maxOutputTokens: payload.ai.maxOutputTokens,
    });
    if (spent.usd + ceiling > reservedUsd + 1e-9) {
      // Only possible for the repair call: it would not fit in what was approved.
      return finish("failed", `ai_output_invalid:${lastCode}`, settled());
    }
    await db.execution.updateMany({
      where: { id: input.executionId, userId: input.userId, status: "running" },
      data: { modelCallStartedAt: deps.clock.now() },
    });

    let result: AiGenerateResult;
    try {
      result = await deps.provider.generate({
        model: payload.ai.model,
        system: prompt.system,
        user: prompt.user,
        maxOutputTokens: payload.ai.maxOutputTokens,
        jsonSchema: ASSISTANCE_ARTIFACT_JSON_SCHEMA,
        timeoutMs: payload.ai.timeoutMs,
        effort: payload.ai.effort,
      });
    } catch (error) {
      const e = isAiProviderError(error) ? error : null;
      if (!e || e.kind === "unknown_outcome") {
        // The request may have been processed and billed: charge the call's ceiling and stop.
        return finish("unknown_outcome", e?.code ?? "ai_unexpected_error", {
          ...(settled(ceiling) as Extract<UsageOutcome, { settle: true }>),
          calls: spent.calls + 1,
        });
      }
      if (e.kind === "retryable" && spent.calls === 0) {
        // The provider refused before doing work: safe to retry this execution later.
        await db.execution.updateMany({
          where: { id: input.executionId, userId: input.userId, status: "running" },
          data: { modelCallStartedAt: null },
        });
        if (input.finalAttempt) return finish("failed", e.code, { settle: false });
        throw new ProviderError("retryable", e.code, undefined, e.retryAfterMs);
      }
      return finish("failed", e.code, spent.calls ? settled() : { settle: false });
    }

    spent.calls += 1;
    spent.inputTokens += result.usage.inputTokens;
    spent.outputTokens += result.usage.outputTokens;
    spent.usd += actualCostUsd(price, result.usage);

    if (result.stopReason === "refusal") return finish("failed", "ai_refused", settled());

    const validation = validateAssistanceOutput(result.text, {
      expectedKind: kind,
      sources: validationSources,
    });
    if (validation.ok) {
      return saveArtifact(deps, input, {
        ...base,
        taskId,
        payload,
        artifact: validation.artifact,
        usage: settled(),
        repaired: call > 0,
        servedModel: result.model,
      });
    }
    lastProblems = validation.problems;
    lastCode = validation.code;
    lastText = result.text;
    logger.warn("assistance.output_rejected", {
      executionId: input.executionId,
      code: validation.code,
      call,
    });
  }
  return finish("failed", `ai_output_invalid:${lastCode}`, settled());
}

async function saveArtifact(
  deps: ExecuteDeps,
  input: ExecuteInput,
  a: {
    userId: string;
    executionId: string;
    proposalId: string;
    taskId: string;
    payload: ProposalPayload;
    artifact: ValidatedArtifact;
    usage: UsageOutcome;
    repaired: boolean;
    servedModel: string;
  },
): Promise<ExecuteResult> {
  const now = deps.clock.now();
  // Last cooperative check before publishing anything.
  const cancelled = await input.isCancelled();
  return deps.db.$transaction(async (tx) => {
    await lockTask(tx, a.userId, a.taskId);
    await lockProposal(tx, a.userId, a.proposalId);
    const ex = await tx.execution.findUniqueOrThrow({
      where: { id: a.executionId },
      select: { cancelRequested: true, status: true },
    });
    if (cancelled || ex.cancelRequested) {
      await finishExecution(tx, deps, {
        ...a,
        to: "cancelled",
        code: "cancelled_by_student",
        now,
        usage: a.usage,
        modelCallFinished: true,
      });
      return { executionStatus: "cancelled", code: "cancelled_by_student" };
    }
    const kind = ARTIFACT_KIND_FOR_ACTION[a.payload.action];
    const latest = await tx.artifact.findFirst({
      where: { userId: a.userId, taskId: a.taskId, kind },
      orderBy: { version: "desc" },
      select: { version: true },
    });
    const artifact = await tx.artifact.create({
      data: {
        userId: a.userId,
        taskId: a.taskId,
        kind,
        version: (latest?.version ?? 0) + 1,
        origin: "ai",
        title: a.artifact.title,
        contentMarkdown: a.artifact.contentMarkdown,
        details: {
          schemaVersion: ARTIFACT_SCHEMA_VERSION,
          sourceRefs: a.artifact.sourceRefs,
          assumptions: a.artifact.assumptions,
          limitations: a.artifact.limitations,
          studentReviewChecklist: a.artifact.studentReviewChecklist,
          constraint: a.payload.policy.constraint,
          courseMode: a.payload.policy.mode,
          simulated: a.payload.ai.simulated,
          repaired: a.repaired,
          proposalId: a.proposalId,
        } as unknown as Prisma.InputJsonValue,
        executionId: a.executionId,
        model: a.servedModel,
        promptVersion: a.payload.ai.promptVersion,
      },
      select: { id: true, version: true },
    });
    const ok = await finishExecution(tx, deps, {
      ...a,
      to: "succeeded",
      code: null,
      now,
      usage: a.usage,
      modelCallFinished: true,
      auditMetadata: {
        artifactId: artifact.id,
        kind,
        version: artifact.version,
        repaired: a.repaired,
      },
    });
    if (!ok) throw new Error("execution finished concurrently; artifact discarded");
    return { executionStatus: "succeeded", artifactId: artifact.id };
  });
}

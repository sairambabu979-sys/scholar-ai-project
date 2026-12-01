/**
 * Cancellation and expiry (SCHOLAR_AI_PLAN.md §5 state machine, §8 POST /proposals/:id/cancel).
 *
 * Before execution starts, cancelling is immediate: the queued job is cancelled and the budget
 * reservation released. While running, cancellation is cooperative: the worker checks before
 * each model call and before saving, and discards the result if cancellation arrived.
 */
import { cancelJob, recordAudit, type Db } from "@scholar/db";
import {
  closeOpenProposal,
  failOutcome,
  lockProposal,
  NOT_FOUND,
  okOutcome,
  type ServiceOutcome,
} from "./assistance-engine.ts";

export async function cancelProposal(
  db: Db,
  input: { userId: string; proposalId: string; now: Date; requestId?: string },
): Promise<ServiceOutcome<{ proposalId: string; status: string }>> {
  return db.$transaction(async (tx) => {
    const p = await lockProposal(tx, input.userId, input.proposalId);
    if (!p) return NOT_FOUND();
    if (p.status === "draft" || p.status === "pending" || p.status === "approved") {
      await closeOpenProposal(tx, {
        userId: input.userId,
        proposalId: p.id,
        from: p.status,
        to: "cancelled",
        reason: "cancelled_by_student",
        now: input.now,
        actor: "user",
        requestId: input.requestId,
      });
      return okOutcome({ proposalId: p.id, status: "cancelled" });
    }
    if (p.status === "executing") {
      const execution = await tx.execution.findFirst({
        where: { proposalId: p.id, userId: input.userId },
        select: { id: true, jobId: true },
      });
      if (execution) {
        await tx.execution.update({
          where: { id: execution.id },
          data: { cancelRequested: true },
        });
        if (execution.jobId) await cancelJob(tx, input.userId, execution.jobId, input.now);
      }
      await recordAudit(tx, {
        userId: input.userId,
        actor: "user",
        action: "proposal.cancel_requested",
        targetType: "proposal",
        targetId: p.id,
        requestId: input.requestId,
      });
      return okOutcome({ proposalId: p.id, status: "cancelling" }, 202);
    }
    return failOutcome("conflict", `This proposal already finished (${p.status}).`, {
      status: p.status,
    });
  });
}

/**
 * Expire pending proposals past their decision window and approved proposals whose execution
 * never started within the approval window. Run periodically by the worker.
 */
export async function expireDueProposals(db: Db, now: Date): Promise<number> {
  const due = await db.$queryRaw<
    Array<{ id: string; user_id: string; status: "pending" | "approved" }>
  >`
    SELECT p.id, p.user_id, p.status::text AS status
    FROM proposals p
    LEFT JOIN approvals a ON a.proposal_id = p.id
    WHERE (p.status = 'pending' AND p.expires_at <= ${now}::timestamptz)
       OR (p.status = 'approved' AND a.expires_at <= ${now}::timestamptz AND a.consumed_at IS NULL)
    LIMIT 200`;
  let expired = 0;
  for (const row of due) {
    const done = await db.$transaction(async (tx) => {
      const p = await lockProposal(tx, row.user_id, row.id);
      if (!p || p.status !== row.status) return false;
      return closeOpenProposal(tx, {
        userId: row.user_id,
        proposalId: row.id,
        from: row.status,
        to: "expired",
        reason: row.status === "pending" ? "decision_window_passed" : "approval_window_passed",
        now,
        actor: "system",
      });
    });
    if (done) expired++;
  }
  return expired;
}

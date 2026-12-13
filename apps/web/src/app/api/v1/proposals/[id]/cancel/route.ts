import { systemClock } from "@scholar/domain";
import { cancelProposal } from "@scholar/services";
import { apiRoute, outcomeResponse, parseId } from "@/lib/api";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";

/** Cancel before execution, or request cooperative cancellation while it runs. */
export const POST = apiRoute<{ id: string }>(
  { mutation: true },
  async ({ user, requestId }, params) => {
    const r = await cancelProposal(db(), {
      userId: user.id,
      proposalId: parseId(params.id),
      now: systemClock.now(),
      requestId,
    });
    return outcomeResponse(r, requestId);
  },
);

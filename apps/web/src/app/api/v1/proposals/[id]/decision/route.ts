import { z } from "zod";
import { systemClock } from "@scholar/domain";
import { decideProposal } from "@scholar/services";
import { apiRoute, ApiError, outcomeResponse, parseId, readJson } from "@/lib/api";
import { db } from "@/lib/db";
import { aiAvailability, userTimeZone } from "@/lib/services";

export const dynamic = "force-dynamic";

const body = z
  .object({
    decision: z.enum(["approve", "reject"]),
    /** The payload hash the student reviewed; any difference is a 409. */
    expectedHash: z.string().regex(/^[0-9a-f]{64}$/),
  })
  .strict();

const KEY = /^[A-Za-z0-9_.:-]{8,128}$/;

/**
 * The only route that approves work. Requires an authenticated session, same-origin request
 * and an `Idempotency-Key`; approval and job creation happen in one transaction.
 */
export const POST = apiRoute<{ id: string }>(
  { mutation: true, rateLimit: { bucket: "decision", limit: 20, windowMs: 60_000 } },
  async ({ req, user, requestId }, params) => {
    const proposalId = parseId(params.id);
    const key = req.headers.get("idempotency-key");
    if (!key || !KEY.test(key)) {
      throw new ApiError(
        "invalid_request",
        "An Idempotency-Key header (8–128 characters) is required",
      );
    }
    const input = await readJson(req, body);
    const r = await decideProposal(
      { db: db(), now: systemClock.now(), ai: aiAvailability() },
      {
        userId: user.id,
        sessionId: user.sessionId,
        proposalId,
        decision: input.decision,
        expectedHash: input.expectedHash,
        idempotencyKey: key,
        timeZone: await userTimeZone(user.id),
        requestId,
      },
    );
    return outcomeResponse(r, requestId);
  },
);

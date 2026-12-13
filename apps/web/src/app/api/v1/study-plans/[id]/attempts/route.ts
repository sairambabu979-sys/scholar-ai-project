import { z } from "zod";
import { recordStudyAttempt } from "@scholar/services";
import { apiRoute, outcomeResponse, parseId, readJson } from "@/lib/api";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";

const body = z
  .object({
    itemId: z.uuid(),
    answer: z.string().min(1).max(2_000),
    /** Free-response questions only: the owner's own mark after comparing with the answer. */
    selfMarkedCorrect: z.boolean().optional(),
  })
  .strict();

/** Record a practice answer locally. Never changes Canvas or Google Tasks. */
export const POST = apiRoute<{ id: string }>(
  { mutation: true },
  async ({ req, user, requestId }, params) => {
    const input = await readJson(req, body);
    const r = await recordStudyAttempt(db(), {
      userId: user.id,
      planId: parseId(params.id),
      itemId: input.itemId,
      answer: input.answer,
      selfMarkedCorrect: input.selfMarkedCorrect,
      requestId,
    });
    return outcomeResponse(r, requestId);
  },
);

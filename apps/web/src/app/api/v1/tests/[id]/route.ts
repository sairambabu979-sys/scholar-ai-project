import { z } from "zod";
import { systemClock } from "@scholar/domain";
import { getTestDetail, updateTest } from "@scholar/services";
import { apiRoute, jsonData, notFound, outcomeResponse, parseId, readJson } from "@/lib/api";
import { db } from "@/lib/db";
import { userTimeZone } from "@/lib/services";
import { testDateSchema, topicsSchema } from "../schemas";

export const dynamic = "force-dynamic";

/** A confirmed test with its material options, study requests and study packs. */
export const GET = apiRoute<{ id: string }>({}, async ({ user, requestId }, params) => {
  const detail = await getTestDetail(db(), {
    userId: user.id,
    testId: parseId(params.id),
    timeZone: await userTimeZone(user.id),
  });
  if (!detail) throw notFound();
  return jsonData(detail, requestId);
});

const patch = z
  .object({
    title: z.string().min(1).max(200).optional(),
    date: testDateSchema.optional(),
    topics: topicsSchema.optional(),
  })
  .strict();

/** Change the title, date or topics; open study requests for the test become invalid. */
export const PATCH = apiRoute<{ id: string }>(
  { mutation: true },
  async ({ req, user, requestId }, params) => {
    const input = await readJson(req, patch);
    const r = await updateTest(db(), {
      userId: user.id,
      testId: parseId(params.id),
      patch: input,
      now: systemClock.now(),
      requestId,
    });
    return outcomeResponse(r, requestId);
  },
);

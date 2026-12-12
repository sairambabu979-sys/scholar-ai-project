import { z } from "zod";
import { systemClock } from "@scholar/domain";
import { confirmTest, listTests } from "@scholar/services";
import { apiRoute, jsonData, outcomeResponse, readJson } from "@/lib/api";
import { db } from "@/lib/db";
import { userTimeZone } from "@/lib/services";
import { testDateSchema, topicsSchema } from "./schemas";

export const dynamic = "force-dynamic";

export const GET = apiRoute({}, async ({ user, requestId }) =>
  jsonData(await listTests(db(), user.id, await userTimeZone(user.id)), requestId),
);

const body = z
  .object({
    source: z.enum(["canvas_quiz", "calendar_event", "google_task", "manual"]),
    sourceId: z.uuid().nullable().optional(),
    title: z.string().min(1).max(200),
    courseId: z.uuid().nullable().optional(),
    date: testDateSchema,
    topics: topicsSchema.optional(),
  })
  .strict();

/** Confirm a test (course, date or unknown, topics). Detection only ever suggests. */
export const POST = apiRoute({ mutation: true }, async ({ req, user, requestId }) => {
  const input = await readJson(req, body);
  const r = await confirmTest(db(), {
    userId: user.id,
    test: input,
    now: systemClock.now(),
    requestId,
  });
  return outcomeResponse(r, requestId);
});

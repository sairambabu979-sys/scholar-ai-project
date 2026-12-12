import { z } from "zod";
import { COURSE_MODES, systemClock } from "@scholar/domain";
import { setCourseMode } from "@scholar/services";
import { apiRoute, outcomeResponse, parseId, readJson } from "@/lib/api";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";

const body = z.object({ mode: z.enum(COURSE_MODES as [string, ...string[]]) }).strict();

/**
 * Set a course's AI mode (plan v2 §2, §8). Open requests for tasks linked to the course are
 * invalidated; a request is re-checked against the live mode again before any AI call.
 */
export const PUT = apiRoute<{ id: string }>(
  { mutation: true },
  async ({ req, user, requestId }, params) => {
    const courseId = parseId(params.id);
    const input = await readJson(req, body);
    const r = await setCourseMode(db(), {
      userId: user.id,
      courseId,
      mode: input.mode,
      now: systemClock.now(),
      requestId,
    });
    return outcomeResponse(r, requestId);
  },
);

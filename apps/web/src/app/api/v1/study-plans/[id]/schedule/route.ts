import { z } from "zod";
import { systemClock } from "@scholar/domain";
import { rescheduleStudyPlan } from "@scholar/services";
import { apiRoute, outcomeResponse, parseId, readJson } from "@/lib/api";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";

/** Recompute the schedule from current availability and test date. No AI call. */
export const POST = apiRoute<{ id: string }>(
  { mutation: true },
  async ({ req, user, requestId }, params) => {
    await readJson(req, z.object({}).strict());
    const r = await rescheduleStudyPlan(db(), {
      userId: user.id,
      planId: parseId(params.id),
      now: systemClock.now(),
      requestId,
    });
    return outcomeResponse(r, requestId);
  },
);

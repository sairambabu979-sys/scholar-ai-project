import { systemClock } from "@scholar/domain";
import { listTestCandidates } from "@scholar/services";
import { apiRoute, jsonData } from "@/lib/api";
import { db } from "@/lib/db";
import { userTimeZone } from "@/lib/services";

export const dynamic = "force-dynamic";

/** Suggested upcoming tests with their source. Suggestions only: nothing is created, no AI. */
export const GET = apiRoute({}, async ({ user, requestId }) =>
  jsonData(
    await listTestCandidates(db(), {
      userId: user.id,
      now: systemClock.now(),
      timeZone: await userTimeZone(user.id),
    }),
    requestId,
  ),
);

import { systemClock } from "@scholar/domain";
import { getTaskAssistance } from "@scholar/services";
import { apiRoute, jsonData, notFound, parseId } from "@/lib/api";
import { db } from "@/lib/db";
import { aiAvailability, userTimeZone } from "@/lib/services";

export const dynamic = "force-dynamic";

/**
 * Deterministic assignment brief, assistance policy, proposals and artifacts for one owned
 * task, plus AI availability, consent and budget. Makes no AI call.
 */
export const GET = apiRoute<{ id: string }>({}, async ({ user, requestId }, params) => {
  const taskId = parseId(params.id);
  const view = await getTaskAssistance(
    { db: db(), now: systemClock.now(), ai: aiAvailability() },
    { userId: user.id, taskId, timeZone: await userTimeZone(user.id) },
  );
  if (!view) throw notFound();
  return jsonData(view, requestId);
});

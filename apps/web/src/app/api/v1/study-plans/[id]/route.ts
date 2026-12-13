import { getStudyPlanView } from "@scholar/services";
import { apiRoute, jsonData, notFound, parseId } from "@/lib/api";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";

/** A study pack, its schedule and practice progress. */
export const GET = apiRoute<{ id: string }>({}, async ({ user, requestId }, params) => {
  const view = await getStudyPlanView(db(), user.id, parseId(params.id));
  if (!view) throw notFound();
  return jsonData(view, requestId);
});

import { getProposalView } from "@scholar/services";
import { apiRoute, jsonData, notFound, parseId } from "@/lib/api";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";

/** Reviewable payload: action, sources and their hashes, cost ceiling, expiry, effects. */
export const GET = apiRoute<{ id: string }>({}, async ({ user, requestId }, params) => {
  const view = await getProposalView(db(), user.id, parseId(params.id));
  if (!view) throw notFound();
  return jsonData(view, requestId);
});

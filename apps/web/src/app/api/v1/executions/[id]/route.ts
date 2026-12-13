import { getExecutionView } from "@scholar/services";
import { apiRoute, jsonData, notFound, parseId } from "@/lib/api";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";

export const GET = apiRoute<{ id: string }>({}, async ({ user, requestId }, params) => {
  const view = await getExecutionView(db(), user.id, parseId(params.id));
  if (!view) throw notFound();
  return jsonData(view, requestId);
});

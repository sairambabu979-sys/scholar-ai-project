import { z } from "zod";
import { editArtifact, getArtifactView, MAX_ARTIFACT_MARKDOWN } from "@scholar/services";
import { apiRoute, jsonData, notFound, outcomeResponse, parseId, readJson } from "@/lib/api";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";

export const GET = apiRoute<{ id: string }>({}, async ({ user, requestId }, params) => {
  const view = await getArtifactView(db(), user.id, parseId(params.id));
  if (!view) throw notFound();
  return jsonData(view, requestId);
});

const body = z
  .object({
    title: z.string().min(1).max(200).optional(),
    contentMarkdown: z.string().min(1).max(MAX_ARTIFACT_MARKDOWN).optional(),
    reviewStatus: z.enum(["unreviewed", "reviewed"]).optional(),
  })
  .strict();

/** Local student edits create a new version; no AI call and no approval are involved. */
export const PATCH = apiRoute<{ id: string }>(
  { mutation: true },
  async ({ req, user, requestId }, params) => {
    const input = await readJson(req, body);
    const r = await editArtifact(db(), {
      userId: user.id,
      artifactId: parseId(params.id),
      ...input,
      requestId,
    });
    return outcomeResponse(r, requestId);
  },
);

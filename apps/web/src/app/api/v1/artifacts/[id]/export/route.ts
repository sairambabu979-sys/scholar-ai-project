import { exportArtifactMarkdown, getArtifactView } from "@scholar/services";
import { apiRoute, notFound, parseId } from "@/lib/api";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";

/** Markdown download with a sanitized filename. Served as an attachment, never rendered. */
export const GET = apiRoute<{ id: string }>({}, async ({ user, requestId }, params) => {
  const view = await getArtifactView(db(), user.id, parseId(params.id));
  if (!view) throw notFound();
  const { filename, markdown } = exportArtifactMarkdown(view);
  return new Response(markdown, {
    status: 200,
    headers: {
      "content-type": "text/markdown; charset=utf-8",
      "content-disposition": `attachment; filename="${filename}"`,
      "x-content-type-options": "nosniff",
      "cache-control": "no-store",
      "x-request-id": requestId,
    },
  });
});

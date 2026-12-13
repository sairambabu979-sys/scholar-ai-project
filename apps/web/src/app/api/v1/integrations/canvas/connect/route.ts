import { z } from "zod";
import { getProfile } from "@scholar/db";
import { RETURN_PATHS } from "@scholar/services";
import { apiRoute, jsonData, notFound, readJson } from "@/lib/api";
import { db } from "@/lib/db";
import { connectCanvas } from "@/lib/services";

export const dynamic = "force-dynamic";

const body = z.object({ returnTo: z.enum(RETURN_PATHS).default("/onboarding") }).strict();

/**
 * Mock mode: connects the labelled synthetic Canvas. Live mode with CANVAS_BASE_URL and the
 * owner's CANVAS_ACCESS_TOKEN: verifies the token (GET /users/self), connects, queues the first
 * sync. Otherwise 403 `capability_unavailable` — manual assignment details still work.
 * `returnTo` is accepted for the shared connect button and ignored (there is no redirect).
 */
export const POST = apiRoute(
  { mutation: true, rateLimit: { bucket: "connect", limit: 10, windowMs: 60_000 } },
  async ({ req, user, requestId }) => {
    await readJson(req, body);
    const profile = await getProfile(db(), user.id);
    if (!profile) throw notFound();
    const result = await connectCanvas(user, profile.timezone, requestId);
    return jsonData(result, requestId, result.kind === "connected" ? 201 : 200);
  },
);

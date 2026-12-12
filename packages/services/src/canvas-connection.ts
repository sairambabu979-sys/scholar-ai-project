/**
 * Canvas connection with the owner's personal access token (plan v2 §3).
 *
 * The token lives only in `.env.local`. Connecting verifies it by reading the owner's own
 * profile (`GET /api/v1/users/self`), records an integration for that Canvas account and
 * origin, retires any synthetic Canvas data, and queues the first sync. Nothing about the
 * token is stored in the database; disconnecting stops its use, and only the owner can delete
 * it in Canvas.
 */
import {
  cancelJobsForIntegration,
  enqueueJob,
  recordAudit,
  syncDedupeKey,
  type Db,
} from "@scholar/db";
import type { Clock } from "@scholar/domain";
import { canvasProfileSchema, isProviderError, type CanvasReadClient } from "@scholar/integrations";
import type { Logger } from "@scholar/security";

export const CANVAS_PROVIDER = "canvas";
export const CANVAS_SYNC_JOB = "canvas.sync";

export interface CanvasTokenDeps {
  db: Db;
  clock: Clock;
  /** Live client for the configured origin, authenticated with the owner's token. */
  client: CanvasReadClient;
  origin: string;
  logger?: Logger;
}

export type CanvasConnectFailure =
  "token_rejected" | "unreachable" | "url_policy" | "unexpected_response";

export type CanvasConnectResult =
  { ok: true; integrationId: string; jobId: string } | { ok: false; reason: CanvasConnectFailure };

export async function connectCanvasWithToken(
  deps: CanvasTokenDeps,
  input: { userId: string; requestId?: string },
): Promise<CanvasConnectResult> {
  const now = deps.clock.now();
  const fail = async (reason: CanvasConnectFailure): Promise<CanvasConnectResult> => {
    await recordAudit(deps.db, {
      userId: input.userId,
      actor: "user",
      action: "integration.connect_failed",
      metadata: { provider: "canvas", reason },
      requestId: input.requestId,
    }).catch(() => undefined);
    return { ok: false, reason };
  };

  let canvasUserId: string;
  try {
    canvasUserId = canvasProfileSchema.parse(await deps.client.getProfile()).id;
  } catch (e) {
    deps.logger?.warn("canvas.connect.profile_failed", {
      code: isProviderError(e) ? e.code : "invalid_response",
    });
    if (isProviderError(e)) {
      if (e.kind === "auth") return fail("token_rejected");
      if (e.code === "canvas_url_policy" || e.code === "canvas_foreign_url_refused")
        return fail("url_policy");
      if (e.kind === "retryable") return fail("unreachable");
    }
    return fail("unexpected_response");
  }
  const externalAccountId = `canvas:${canvasUserId}`;

  const integrationId = await deps.db.$transaction(async (tx) => {
    const integration = await tx.integration.upsert({
      where: {
        userId_provider_externalAccountId: {
          userId: input.userId,
          provider: "canvas",
          externalAccountId,
        },
      },
      create: {
        userId: input.userId,
        provider: "canvas",
        mode: "live",
        status: "active",
        externalAccountId,
        baseUrl: deps.origin,
        scopes: [],
        config: { auth: "personal_token" },
      },
      update: {
        mode: "live",
        status: "active",
        baseUrl: deps.origin,
        scopes: [],
        config: { auth: "personal_token" },
        connectedAt: now,
        disconnectedAt: null,
        lastErrorCode: null,
        lastErrorAt: null,
      },
      select: { id: true },
    });
    // A token is never stored; clear any credential left from an earlier OAuth build.
    await tx.tokenEnvelope.deleteMany({
      where: { userId: input.userId, integrationId: integration.id },
    });
    // Synthetic Canvas fixtures never mix with a real account.
    const mocks = await tx.integration.findMany({
      where: {
        userId: input.userId,
        provider: "canvas",
        mode: "mock",
        status: { not: "disconnected" },
      },
      select: { id: true },
    });
    for (const m of mocks) {
      await tx.integration.update({
        where: { id: m.id },
        data: { status: "disconnected", disconnectedAt: now },
      });
      await cancelJobsForIntegration(tx, input.userId, m.id, now);
      await tx.taskLink.deleteMany({
        where: { userId: input.userId, assignment: { integrationId: m.id } },
      });
      await tx.coursePage.deleteMany({ where: { userId: input.userId, integrationId: m.id } });
      await tx.calendarItem.deleteMany({ where: { userId: input.userId, integrationId: m.id } });
      await tx.assignment.deleteMany({ where: { userId: input.userId, integrationId: m.id } });
      await tx.course.deleteMany({ where: { userId: input.userId, integrationId: m.id } });
    }
    await recordAudit(tx, {
      userId: input.userId,
      actor: "user",
      action: "integration.connected",
      targetType: "integration",
      targetId: integration.id,
      metadata: {
        provider: "canvas",
        mode: "live",
        auth: "personal_token",
        origin: deps.origin,
        retiredMockIntegrations: mocks.length,
      },
      requestId: input.requestId,
    });
    return integration.id;
  });

  const job = await enqueueJob(deps.db, {
    userId: input.userId,
    kind: CANVAS_SYNC_JOB,
    dedupeKey: syncDedupeKey(integrationId),
    payload: { integrationId, trigger: "initial" },
    runAt: now,
  });
  return { ok: true, integrationId, jobId: job.id };
}

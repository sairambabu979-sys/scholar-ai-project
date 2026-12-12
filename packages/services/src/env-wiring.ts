import type { AppEnv } from "@scholar/config";
import {
  LiveCanvasClient,
  staticCanvasToken,
  type CanvasReadClient,
  type FetchLike,
  type GoogleOAuthClientConfig,
} from "@scholar/integrations";
import { createGuardedFetch, Keyring } from "@scholar/security";

/** The token keyring, or null when no encryption key is configured (mock mode only). */
export function keyringFromEnv(env: AppEnv): Keyring | null {
  if (!env.tokenEncryption.keyBase64) return null;
  return Keyring.fromConfig({
    keyId: env.tokenEncryption.keyId,
    keyBase64: env.tokenEncryption.keyBase64,
    previous: env.tokenEncryption.previousKeys,
  });
}

/** Google OAuth client settings for the Tasks connection; null unless fully configured. */
export function googleTasksOAuthFromEnv(env: AppEnv): GoogleOAuthClientConfig | null {
  const g = env.google;
  if (!g.clientId || !g.clientSecret || !g.tasksRedirectUri) return null;
  return { clientId: g.clientId, clientSecret: g.clientSecret, redirectUri: g.tasksRedirectUri };
}

export interface CanvasTokenConfig {
  origin: string;
  /** Sensitive: never log or store. */
  token: string;
}

/** The owner's Canvas origin and token; null unless live mode has both. */
export function canvasTokenFromEnv(env: AppEnv): CanvasTokenConfig | null {
  const c = env.canvas;
  if (env.integrationsMode !== "live" || !c.configured || !c.origin || !c.accessToken) return null;
  return { origin: c.origin, token: c.accessToken };
}

/**
 * The live Canvas client: GET-only transport (always), origin-guarded fetch with DNS checks and
 * no redirects (by default), the owner's token. `fetch` is injectable for tests only.
 */
export function createLiveCanvasClient(
  config: CanvasTokenConfig,
  fetch: FetchLike = createGuardedFetch({ allowedOrigins: [config.origin] }),
): CanvasReadClient {
  return new LiveCanvasClient({
    origin: config.origin,
    fetch,
    tokens: staticCanvasToken(config.token),
  });
}

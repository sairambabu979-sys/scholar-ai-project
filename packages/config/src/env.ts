import { z } from "zod";

/** Fallback used only outside production so a fresh checkout boots. Never valid in production. */
export const DEV_FALLBACK_AUTH_SECRET = "scholar-ai-insecure-development-secret-do-not-use";
/** Documented local default for the synthetic demo accounts (mock mode only). */
export const DEFAULT_DEMO_PASSWORD = "scholar-demo-local";
const LOCAL_DB_PASSWORD_MARKER = "local-development-only";
/** Default live model when AI_MODEL is empty (must also be priced in @scholar/ai). */
export const DEFAULT_AI_MODEL = "claude-opus-5-5";

const emptyToUndefined = (v: unknown) => (typeof v === "string" && v.trim() === "" ? undefined : v);
const optionalString = z.preprocess(emptyToUndefined, z.string().optional());
const booleanFlag = z.preprocess(
  emptyToUndefined,
  z
    .enum(["true", "false", "1", "0"])
    .default("false")
    .transform((v) => v === "true" || v === "1"),
);

const rawSchema = z.object({
  NODE_ENV: z.preprocess(
    emptyToUndefined,
    z.enum(["development", "test", "production"]).default("development"),
  ),
  APP_URL: z.preprocess(emptyToUndefined, z.url().default("http://localhost:3000")),
  DATABASE_URL: z.preprocess(
    emptyToUndefined,
    z.string({ error: "DATABASE_URL is required" }).regex(/^postgres(ql)?:\/\//, {
      error: "DATABASE_URL must be a postgresql:// URL",
    }),
  ),
  AUTH_SECRET: optionalString,
  AUTH_ALLOWED_EMAILS: optionalString,
  GOOGLE_CLIENT_ID: optionalString,
  GOOGLE_CLIENT_SECRET: optionalString,
  GOOGLE_AUTH_REDIRECT_URI: optionalString,
  GOOGLE_TASKS_REDIRECT_URI: optionalString,
  CANVAS_ENABLED: booleanFlag,
  CANVAS_BASE_URL: optionalString,
  CANVAS_CLIENT_ID: optionalString,
  CANVAS_CLIENT_SECRET: optionalString,
  CANVAS_REDIRECT_URI: optionalString,
  /** Space- or comma-separated Canvas scopes; must match the developer key's enabled scopes. */
  CANVAS_SCOPES: optionalString,
  TOKEN_KEY_ID: z.preprocess(
    emptyToUndefined,
    z
      .string()
      .regex(/^[A-Za-z0-9_-]{1,64}$/, { error: "TOKEN_KEY_ID must match [A-Za-z0-9_-]{1,64}" })
      .default("local-v1"),
  ),
  TOKEN_ENCRYPTION_KEY_BASE64: optionalString,
  TOKEN_ENCRYPTION_PREVIOUS_KEYS: optionalString,
  AI_PROVIDER: z.preprocess(emptyToUndefined, z.enum(["anthropic"]).default("anthropic")),
  ANTHROPIC_API_KEY: optionalString,
  AI_MODEL: z.preprocess(
    emptyToUndefined,
    z
      .string()
      .regex(/^[a-z0-9][a-z0-9._-]{0,99}$/, { error: "AI_MODEL must be a plain model id" })
      .optional(),
  ),
  AI_EFFORT: z.preprocess(emptyToUndefined, z.enum(["low", "medium", "high"]).default("medium")),
  AI_TIMEOUT_SECONDS: z.preprocess(
    emptyToUndefined,
    z.coerce.number().int().min(10).max(600).default(120),
  ),
  AI_DAILY_LIMIT_USD: z.preprocess(emptyToUndefined, z.coerce.number().min(0).max(1000).default(2)),
  SYNC_INTERVAL_SECONDS: z.preprocess(
    emptyToUndefined,
    z.coerce.number().int().min(60).max(86_400).default(900),
  ),
  INTEGRATIONS_MODE: z.preprocess(emptyToUndefined, z.enum(["mock", "live"]).default("mock")),
  EXTERNAL_WRITES_ENABLED: booleanFlag,
  DEMO_PASSWORD: optionalString,
});

export type IntegrationsMode = "mock" | "live";

export interface AppEnv {
  nodeEnv: "development" | "test" | "production";
  isProduction: boolean;
  appUrl: string;
  appOrigin: string;
  databaseUrl: string;
  authSecret: string;
  authAllowedEmails: string[];
  google: {
    clientId?: string;
    clientSecret?: string;
    authRedirectUri?: string;
    tasksRedirectUri?: string;
    signInConfigured: boolean;
  };
  canvas: {
    enabled: boolean;
    /** Normalized approved origin (set only when CANVAS_ENABLED and valid). */
    origin?: string;
    /** Explicit scopes; empty means the built-in read-only defaults. */
    scopes: string[];
    baseUrl?: string;
    clientId?: string;
    clientSecret?: string;
    redirectUri?: string;
  };
  tokenEncryption: {
    keyId: string;
    /** Root key for token envelopes. Sensitive: never log. */
    keyBase64?: string;
    /** `keyId:base64,...` keys kept only to decrypt during rotation. */
    previousKeys?: string;
  };
  ai: {
    provider: "anthropic";
    /** Sensitive: never log. Unused in mock mode. */
    apiKey?: string;
    apiKeyConfigured: boolean;
    /** Live model id (mock mode uses the labelled mock provider instead). */
    model: string;
    effort: "low" | "medium" | "high";
    timeoutMs: number;
    /** Deployment-wide ceiling over a rolling 24 hours; a student's own limit may be lower. */
    dailyLimitUsd: number;
  };
  syncIntervalSeconds: number;
  integrationsMode: IntegrationsMode;
  externalWritesEnabled: boolean;
  /** Present only in mock mode outside production. */
  demoPassword?: string;
}

export class ConfigError extends Error {
  readonly issues: string[];
  constructor(issues: string[]) {
    super(`Invalid Scholar AI configuration:\n - ${issues.join("\n - ")}`);
    this.name = "ConfigError";
    this.issues = issues;
  }
}

export interface ParsedEnv {
  env: AppEnv;
  warnings: string[];
}

/** localhost, 127.0.0.0/8 or ::1 — reachable only from this machine. */
export function isLoopbackHost(hostname: string): boolean {
  const h = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  return h === "localhost" || h === "::1" || /^127(\.\d{1,3}){3}$/.test(h);
}

function dbHost(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return "";
  }
}

function sameOrigin(a: string, b: string): boolean {
  try {
    return new URL(a).origin === new URL(b).origin;
  } catch {
    return false;
  }
}

/**
 * Validate configuration. Pure: takes the raw variables, returns the typed config or throws a
 * ConfigError listing every problem. Production refuses mock data, missing or weak secrets,
 * local credentials, and premature external-write enabling.
 */
export function parseEnv(raw: Record<string, string | undefined>): ParsedEnv {
  const parsed = rawSchema.safeParse(raw);
  if (!parsed.success) {
    throw new ConfigError(
      parsed.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`),
    );
  }
  const r = parsed.data;
  const issues: string[] = [];
  const warnings: string[] = [];
  const isProduction = r.NODE_ENV === "production";
  const appUrl = new URL(r.APP_URL);

  // --- secrets -------------------------------------------------------------------------
  let authSecret = r.AUTH_SECRET;
  if (!authSecret) {
    if (isProduction) issues.push("AUTH_SECRET is required in production");
    else warnings.push("AUTH_SECRET is empty; using an insecure development-only secret");
    authSecret = DEV_FALLBACK_AUTH_SECRET;
  } else if (authSecret.length < 32) {
    issues.push("AUTH_SECRET must be at least 32 characters");
  }
  if (isProduction && authSecret === DEV_FALLBACK_AUTH_SECRET) {
    issues.push("AUTH_SECRET must not be the development fallback in production");
  }

  if (r.TOKEN_ENCRYPTION_KEY_BASE64) {
    const bytes = Buffer.from(r.TOKEN_ENCRYPTION_KEY_BASE64, "base64");
    if (bytes.length !== 32) issues.push("TOKEN_ENCRYPTION_KEY_BASE64 must decode to 32 bytes");
  }
  for (const entry of (r.TOKEN_ENCRYPTION_PREVIOUS_KEYS ?? "")
    .split(",")
    .map((e) => e.trim())
    .filter(Boolean)) {
    const i = entry.indexOf(":");
    const id = i > 0 ? entry.slice(0, i) : "";
    if (
      !/^[A-Za-z0-9_-]{1,64}$/.test(id) ||
      Buffer.from(entry.slice(i + 1), "base64").length !== 32
    ) {
      issues.push("TOKEN_ENCRYPTION_PREVIOUS_KEYS entries must be keyId:base64-of-32-bytes");
      break;
    }
  }

  const authAllowedEmails = (r.AUTH_ALLOWED_EMAILS ?? "")
    .split(",")
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
  if (authAllowedEmails.some((e) => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e))) {
    issues.push("AUTH_ALLOWED_EMAILS must contain email addresses");
  }
  // Plan v2: one student. Real sign-in is limited to the owner's single address.
  if (r.INTEGRATIONS_MODE === "live" && authAllowedEmails.length !== 1) {
    issues.push(
      "INTEGRATIONS_MODE=live requires AUTH_ALLOWED_EMAILS with exactly one email: the owner's",
    );
  }
  if (!isLoopbackHost(appUrl.hostname)) {
    warnings.push(
      `APP_URL host ${appUrl.hostname} is not a loopback address; Scholar AI is meant to run on your own machine`,
    );
  }

  // --- mode and writes -----------------------------------------------------------------
  if (r.EXTERNAL_WRITES_ENABLED) {
    issues.push(
      "EXTERNAL_WRITES_ENABLED=true is not allowed: the approved write executor (milestone M5) is not implemented in this build",
    );
  }

  const googleSignInConfigured = Boolean(r.GOOGLE_CLIENT_ID && r.GOOGLE_CLIENT_SECRET);
  if (r.INTEGRATIONS_MODE === "live" && !googleSignInConfigured) {
    issues.push(
      "INTEGRATIONS_MODE=live requires GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET (demo sign-in is mock-only)",
    );
  }
  if (r.INTEGRATIONS_MODE === "live") {
    // Live Google Tasks connections store encrypted credentials and use the Tasks callback.
    if (!r.TOKEN_ENCRYPTION_KEY_BASE64) {
      issues.push("INTEGRATIONS_MODE=live requires TOKEN_ENCRYPTION_KEY_BASE64 (token envelopes)");
    }
    if (!r.GOOGLE_TASKS_REDIRECT_URI) {
      issues.push("INTEGRATIONS_MODE=live requires GOOGLE_TASKS_REDIRECT_URI");
    }
  }
  if (Boolean(r.GOOGLE_CLIENT_ID) !== Boolean(r.GOOGLE_CLIENT_SECRET)) {
    issues.push("GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET must be set together");
  }
  for (const [name, value] of [
    ["GOOGLE_AUTH_REDIRECT_URI", r.GOOGLE_AUTH_REDIRECT_URI],
    ["GOOGLE_TASKS_REDIRECT_URI", r.GOOGLE_TASKS_REDIRECT_URI],
    ["CANVAS_REDIRECT_URI", r.CANVAS_REDIRECT_URI],
  ] as const) {
    if (value && !sameOrigin(value, r.APP_URL)) {
      issues.push(`${name} must use the APP_URL origin (${appUrl.origin})`);
    }
  }

  // --- Canvas ----------------------------------------------------------------------------
  let canvasOrigin: string | undefined;
  if (r.CANVAS_ENABLED) {
    let validBase = false;
    if (r.CANVAS_BASE_URL) {
      try {
        const u = new URL(r.CANVAS_BASE_URL);
        validBase =
          u.protocol === "https:" &&
          (u.pathname === "/" || u.pathname === "") &&
          !u.search &&
          !u.hash &&
          !u.username &&
          !u.password &&
          (u.port === "" || u.port === "443") &&
          u.hostname.includes(".") &&
          !/^[\d.]+$|^\[/.test(u.hostname);
        if (validBase) canvasOrigin = u.origin;
      } catch {
        validBase = false;
      }
    }
    if (!validBase) {
      issues.push(
        "CANVAS_ENABLED=true requires CANVAS_BASE_URL as an https origin with a DNS hostname (no path, credentials, IP or custom port)",
      );
    }
    if (!r.CANVAS_CLIENT_ID || !r.CANVAS_CLIENT_SECRET) {
      issues.push("CANVAS_ENABLED=true requires CANVAS_CLIENT_ID and CANVAS_CLIENT_SECRET");
    }
    if (!r.CANVAS_REDIRECT_URI) issues.push("CANVAS_ENABLED=true requires CANVAS_REDIRECT_URI");
    if (!r.TOKEN_ENCRYPTION_KEY_BASE64)
      issues.push("CANVAS_ENABLED=true requires TOKEN_ENCRYPTION_KEY_BASE64");
    if (r.INTEGRATIONS_MODE === "mock") {
      warnings.push(
        "CANVAS_ENABLED=true is ignored in mock mode; the synthetic Canvas adapter is used",
      );
    }
  }
  const canvasScopes = (r.CANVAS_SCOPES ?? "").split(/[\s,]+/).filter(Boolean);
  if (canvasScopes.some((sc) => !/^url:GET\|\/api\/v1\/[A-Za-z0-9_:/.-]+$/.test(sc))) {
    issues.push("CANVAS_SCOPES may only contain read-only url:GET|/api/v1/... scopes");
  }

  // --- AI ----------------------------------------------------------------------------------
  if (r.INTEGRATIONS_MODE === "mock" && r.ANTHROPIC_API_KEY) {
    warnings.push(
      "ANTHROPIC_API_KEY is ignored in mock mode; the labelled mock AI provider is used",
    );
  }

  // --- production hardening --------------------------------------------------------------
  if (isProduction) {
    if (r.INTEGRATIONS_MODE !== "live") {
      issues.push("INTEGRATIONS_MODE must be 'live' in production (mock data is never served)");
    }
    // Local production builds (`npm run build && npm start`) may use plain http and the local
    // database credential, but only on loopback addresses.
    if (appUrl.protocol !== "https:" && !isLoopbackHost(appUrl.hostname)) {
      issues.push("APP_URL must use https in production unless it is a loopback address");
    }
    if (
      r.DATABASE_URL.includes(LOCAL_DB_PASSWORD_MARKER) &&
      !isLoopbackHost(dbHost(r.DATABASE_URL))
    ) {
      issues.push("DATABASE_URL uses the local development credential on a non-loopback host");
    }
    if (!r.TOKEN_ENCRYPTION_KEY_BASE64) {
      issues.push("TOKEN_ENCRYPTION_KEY_BASE64 (or a managed key store) is required in production");
    }
    if (r.DEMO_PASSWORD) issues.push("DEMO_PASSWORD must not be set in production");
  }

  if (issues.length > 0) throw new ConfigError(issues);

  const env: AppEnv = {
    nodeEnv: r.NODE_ENV,
    isProduction,
    appUrl: r.APP_URL.replace(/\/+$/, ""),
    appOrigin: appUrl.origin,
    databaseUrl: r.DATABASE_URL,
    authSecret,
    authAllowedEmails,
    google: {
      clientId: r.GOOGLE_CLIENT_ID,
      clientSecret: r.GOOGLE_CLIENT_SECRET,
      authRedirectUri: r.GOOGLE_AUTH_REDIRECT_URI,
      tasksRedirectUri: r.GOOGLE_TASKS_REDIRECT_URI,
      signInConfigured: googleSignInConfigured,
    },
    canvas: {
      enabled: r.CANVAS_ENABLED,
      baseUrl: r.CANVAS_BASE_URL,
      clientId: r.CANVAS_CLIENT_ID,
      clientSecret: r.CANVAS_CLIENT_SECRET,
      redirectUri: r.CANVAS_REDIRECT_URI,
      origin: canvasOrigin,
      scopes: canvasScopes,
    },
    tokenEncryption: {
      keyId: r.TOKEN_KEY_ID,
      keyBase64: r.TOKEN_ENCRYPTION_KEY_BASE64,
      previousKeys: r.TOKEN_ENCRYPTION_PREVIOUS_KEYS,
    },
    ai: {
      provider: r.AI_PROVIDER,
      apiKey: r.ANTHROPIC_API_KEY,
      apiKeyConfigured: Boolean(r.ANTHROPIC_API_KEY),
      model: r.AI_MODEL ?? DEFAULT_AI_MODEL,
      effort: r.AI_EFFORT,
      timeoutMs: r.AI_TIMEOUT_SECONDS * 1000,
      dailyLimitUsd: r.AI_DAILY_LIMIT_USD,
    },
    syncIntervalSeconds: r.SYNC_INTERVAL_SECONDS,
    integrationsMode: r.INTEGRATIONS_MODE,
    externalWritesEnabled: r.EXTERNAL_WRITES_ENABLED,
    demoPassword:
      r.INTEGRATIONS_MODE === "mock" && !isProduction
        ? (r.DEMO_PASSWORD ?? DEFAULT_DEMO_PASSWORD)
        : undefined,
  };
  return { env, warnings };
}

let cached: AppEnv | undefined;

/** Parse `process.env` once per process. Throws ConfigError on invalid configuration. */
export function getEnv(): AppEnv {
  if (!cached) {
    const { env, warnings } = parseEnv(process.env);
    for (const w of warnings) console.warn(`[config] ${w}`);
    cached = env;
  }
  return cached;
}

/** Test helper: forget the cached configuration. */
export function resetEnvCache(): void {
  cached = undefined;
}

/**
 * Whether an account may sign in. Live mode always has exactly one allowed address (the owner);
 * an empty list only happens in mock mode, where demo accounts are the only sign-in.
 */
export function isAllowedSignInEmail(allowed: readonly string[], email: string): boolean {
  if (allowed.length === 0) return true;
  return allowed.includes(email.trim().toLowerCase());
}

/**
 * `npm run doctor`: checks a local Scholar AI setup and says what to fix. It reports whether
 * secrets are present, never their values.
 */
import { ConfigError, isLoopbackHost, parseEnv, type AppEnv } from "@scholar/config";
import { priceFor } from "@scholar/ai";

export type CheckStatus = "ok" | "info" | "warn" | "fail";

export interface DoctorCheck {
  status: CheckStatus;
  title: string;
  detail?: string;
  fix?: string;
}

export interface DatabaseProbe {
  reachable: boolean;
  appliedMigrations: string[];
}

export interface DoctorDeps {
  raw: Record<string, string | undefined>;
  /** Names of migration folders in the repository. */
  migrationNames: string[];
  probeDatabase: (env: AppEnv) => Promise<DatabaseProbe>;
}

/** Show enough of an address to recognise it without printing it in full. */
export function maskEmail(email: string): string {
  const [local = "", domain = ""] = email.split("@");
  return `${local.slice(0, 1)}***@${domain}`;
}

export async function runDoctorChecks(deps: DoctorDeps): Promise<DoctorCheck[]> {
  const checks: DoctorCheck[] = [];
  let env: AppEnv;
  try {
    const parsed = parseEnv(deps.raw);
    env = parsed.env;
    checks.push({ status: "ok", title: "Configuration is valid" });
    for (const w of parsed.warnings) checks.push({ status: "warn", title: w });
  } catch (e) {
    if (!(e instanceof ConfigError)) throw e;
    for (const issue of e.issues) {
      checks.push({
        status: "fail",
        title: issue,
        fix: "Edit .env.local (see docs/LOCAL_SETUP.md)",
      });
    }
    return checks;
  }

  if (env.integrationsMode === "mock") {
    checks.push({
      status: "info",
      title: "Mock mode",
      detail: "Synthetic data only; Google, Canvas and the AI provider are never contacted.",
    });
  } else {
    checks.push({
      status: "ok",
      title: "Live mode: Google sign-in and Google Tasks (read-only) configured",
      detail: `Register exactly these redirect URIs on your Google OAuth client: ${env.google.authRedirectUri ?? "(GOOGLE_AUTH_REDIRECT_URI unset)"} and ${env.google.tasksRedirectUri}`,
    });
    checks.push({
      status: "ok",
      title: `Sign-in limited to one account (${maskEmail(env.authAllowedEmails[0] ?? "")})`,
    });
    checks.push({ status: "ok", title: "Token encryption key present" });
  }

  const appHost = new URL(env.appUrl).hostname;
  checks.push(
    isLoopbackHost(appHost)
      ? { status: "ok", title: `App URL is local (${env.appUrl})` }
      : {
          status: "warn",
          title: `App URL ${env.appUrl} is not a loopback address`,
          fix: "Use http://localhost:3000 unless you have a reason not to",
        },
  );

  const db = await deps.probeDatabase(env).catch(() => ({
    reachable: false,
    appliedMigrations: [] as string[],
  }));
  if (!db.reachable) {
    checks.push({
      status: "fail",
      title: "Database is not reachable",
      fix: "Start PostgreSQL: docker compose -f infra/compose.yml up -d db",
    });
  } else {
    const pending = deps.migrationNames.filter((m) => !db.appliedMigrations.includes(m));
    checks.push(
      pending.length === 0
        ? {
            status: "ok",
            title: `Database reachable; all ${deps.migrationNames.length} migrations applied`,
          }
        : {
            status: "fail",
            title: `${pending.length} database migration(s) not applied`,
            detail: pending.join(", "),
            fix: "Run: npm run db:migrate",
          },
    );
  }

  if (env.integrationsMode === "live") {
    checks.push(
      env.canvas.configured
        ? {
            status: "ok",
            title: `Canvas: personal token set for ${env.canvas.origin}`,
            detail:
              "Scholar AI only sends read (GET) requests to this address and never stores the token. Press Connect Canvas in the app to verify it.",
          }
        : {
            status: "info",
            title: "Canvas not set up (optional)",
            detail:
              "Add CANVAS_BASE_URL and CANVAS_ACCESS_TOKEN to .env.local to read your courses.",
          },
    );
  }

  if (env.integrationsMode === "mock") {
    checks.push({
      status: "info",
      title: "AI: mock provider (no model is called, nothing is spent)",
    });
  } else if (!env.ai.apiKeyConfigured) {
    checks.push({
      status: "info",
      title: "AI assistance unavailable: ANTHROPIC_API_KEY is not set",
      detail:
        "Live mode never falls back to mock output. Add a key only when you want real AI help.",
    });
  } else {
    const price = priceFor(env.ai.model);
    checks.push(
      price
        ? {
            status: "ok",
            title: `AI: ${env.ai.model} — every request still needs your approval`,
            detail: `Cost ceilings use $${price.inputUsdPerMTok}/$${price.outputUsdPerMTok} per million input/output tokens; recheck current prices. Daily limit $${env.ai.dailyLimitUsd.toFixed(2)}.`,
          }
        : {
            status: "fail",
            title: `AI model ${env.ai.model} has no recorded price`,
            fix: "Use a model listed in packages/ai/src/pricing.ts",
          },
    );
  }
  return checks;
}

const ICON: Record<CheckStatus, string> = { ok: "✔", info: "•", warn: "⚠", fail: "✖" };

export function formatChecks(checks: DoctorCheck[]): string {
  const lines = ["Scholar AI doctor", ""];
  for (const c of checks) {
    lines.push(`${ICON[c.status]} ${c.title}`);
    if (c.detail) lines.push(`    ${c.detail}`);
    if (c.fix) lines.push(`    fix: ${c.fix}`);
  }
  const failed = checks.filter((c) => c.status === "fail").length;
  lines.push("", failed ? `${failed} problem(s) to fix.` : "Ready.");
  return lines.join("\n");
}

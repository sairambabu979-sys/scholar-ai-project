import { readFileSync } from "node:fs";
import path from "node:path";
import { parse } from "dotenv";
import { describe, expect, it } from "vitest";
import {
  formatChecks,
  maskEmail,
  runDoctorChecks,
  type DatabaseProbe,
} from "../../apps/worker/src/doctor-checks.ts";

const template = parse(readFileSync(path.resolve(__dirname, "../../.env.example")));
const migrations = ["20261104205247_phase1_init", "20261124112225_phase4_approvals"];
const healthy = async (): Promise<DatabaseProbe> => ({
  reachable: true,
  appliedMigrations: migrations,
});

const live = {
  ...template,
  INTEGRATIONS_MODE: "live",
  AUTH_SECRET: "s".repeat(40),
  AUTH_ALLOWED_EMAILS: "owner@example.test",
  GOOGLE_CLIENT_ID: "client-id-value",
  GOOGLE_CLIENT_SECRET: "client-secret-value",
  TOKEN_ENCRYPTION_KEY_BASE64: Buffer.alloc(32, 9).toString("base64"),
};

describe("npm run doctor", () => {
  it("passes the committed template in mock mode", async () => {
    const checks = await runDoctorChecks({
      raw: template,
      migrationNames: migrations,
      probeDatabase: healthy,
    });
    expect(checks.some((c) => c.status === "fail")).toBe(false);
    expect(formatChecks(checks)).toContain("Mock mode");
    expect(formatChecks(checks)).toMatch(/Ready\.$/);
  });

  it("lists configuration problems with a fix and stops", async () => {
    const checks = await runDoctorChecks({
      raw: { ...template, INTEGRATIONS_MODE: "live" },
      migrationNames: migrations,
      probeDatabase: healthy,
    });
    expect(checks.every((c) => c.status === "fail")).toBe(true);
    expect(checks.map((c) => c.title).join()).toMatch(/GOOGLE_CLIENT_ID/);
    expect(checks.map((c) => c.title).join()).toMatch(/exactly one email/);
  });

  it("reports live readiness without printing secrets", async () => {
    const checks = await runDoctorChecks({
      raw: live,
      migrationNames: migrations,
      probeDatabase: healthy,
    });
    const out = formatChecks(checks);
    expect(checks.some((c) => c.status === "fail")).toBe(false);
    expect(out).toContain("http://localhost:3000/api/auth/callback/google");
    expect(out).toContain("http://localhost:3000/api/v1/integrations/google/callback");
    expect(out).toContain("o***@example.test");
    expect(out).toContain("ANTHROPIC_API_KEY is not set");
    for (const secret of [
      live.AUTH_SECRET,
      live.GOOGLE_CLIENT_SECRET,
      live.TOKEN_ENCRYPTION_KEY_BASE64,
      "owner@example.test",
    ])
      expect(out).not.toContain(secret);
  });

  it("flags an unreachable database and pending migrations", async () => {
    const down = await runDoctorChecks({
      raw: template,
      migrationNames: migrations,
      probeDatabase: async () => {
        throw new Error("ECONNREFUSED");
      },
    });
    expect(down.find((c) => c.status === "fail")?.fix).toMatch(/docker compose/);
    const behind = await runDoctorChecks({
      raw: template,
      migrationNames: migrations,
      probeDatabase: async () => ({ reachable: true, appliedMigrations: [migrations[0]!] }),
    });
    expect(behind.find((c) => c.status === "fail")).toMatchObject({
      detail: "20261124112225_phase4_approvals",
      fix: "Run: npm run db:migrate",
    });
  });

  it("refuses an unpriced AI model", async () => {
    const checks = await runDoctorChecks({
      raw: { ...live, ANTHROPIC_API_KEY: "test-key-not-real", AI_MODEL: "some-unpriced-model" },
      migrationNames: migrations,
      probeDatabase: healthy,
    });
    expect(checks.find((c) => c.status === "fail")?.title).toMatch(/no recorded price/);
    expect(formatChecks(checks)).not.toContain("test-key-not-real");
  });

  it("reports Canvas without printing the token", async () => {
    const token = "1234~SyntheticTokenValueForTests0123456789";
    const checks = await runDoctorChecks({
      raw: {
        ...live,
        CANVAS_BASE_URL: "https://canvas.school.example",
        CANVAS_ACCESS_TOKEN: token,
      },
      migrationNames: migrations,
      probeDatabase: healthy,
    });
    const out = formatChecks(checks);
    expect(out).toContain("Canvas: personal token set for https://canvas.school.example");
    expect(out).not.toContain(token);
    const missing = await runDoctorChecks({
      raw: { ...live, CANVAS_BASE_URL: "https://canvas.school.example" },
      migrationNames: migrations,
      probeDatabase: healthy,
    });
    expect(missing.find((c) => c.status === "fail")?.title).toMatch(/CANVAS_ACCESS_TOKEN is empty/);
  });

  it("masks emails", () => {
    expect(maskEmail("student@school.example")).toBe("s***@school.example");
  });
});

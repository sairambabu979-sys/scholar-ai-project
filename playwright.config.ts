import { defineConfig, devices } from "@playwright/test";
import { testDatabaseUrl } from "./tests/support/test-db.ts";

/**
 * Browser journey tests. They run the real web app (Next dev server, mock mode) and the real
 * worker against the disposable `_test` database, with synthetic fixtures only. No provider is
 * contacted and nothing is written outside the test database.
 */
const PORT = 3100;
const APP_URL = `http://localhost:${PORT}`;
const DATABASE_URL = testDatabaseUrl();

// The app follows the computer's clock: the servers inherit this one, and the browser gets the same.
// Without it the tests would depend on the computer running them (GitHub's run in UTC).
const CLOCK = "America/New_York";
process.env.TZ = CLOCK;

// The owner's .env.local fills every variable not set here, so blank the live settings: the test
// servers never get a real account, token or key, and demo sign-in is not refused (as in CI).
const ownerSettings = Object.fromEntries(
  [
    "AUTH_ALLOWED_EMAILS",
    "GOOGLE_CLIENT_ID",
    "GOOGLE_CLIENT_SECRET",
    "CANVAS_BASE_URL",
    "CANVAS_ACCESS_TOKEN",
    "TOKEN_KEY_ID",
    "TOKEN_ENCRYPTION_KEY_BASE64",
    "TOKEN_ENCRYPTION_PREVIOUS_KEYS",
    "AI_PROVIDER",
    "ANTHROPIC_API_KEY",
    "AI_MODEL",
    "AI_EFFORT",
    "AI_TIMEOUT_SECONDS",
    "AI_DAILY_LIMIT_USD",
    "SYNC_INTERVAL_SECONDS",
  ].map((name) => [name, ""]),
);

const serverEnv = {
  ...ownerSettings,
  NODE_ENV: "development",
  APP_URL,
  DATABASE_URL,
  INTEGRATIONS_MODE: "mock",
  EXTERNAL_WRITES_ENABLED: "false",
  AUTH_SECRET: "e2e-only-secret-not-for-real-use-0123456789",
  DEMO_PASSWORD: "e2e-demo-password",
  GOOGLE_AUTH_REDIRECT_URI: `${APP_URL}/api/auth/callback/google`,
  GOOGLE_TASKS_REDIRECT_URI: `${APP_URL}/api/v1/integrations/google/callback`,
  CANVAS_REDIRECT_URI: `${APP_URL}/api/v1/integrations/canvas/callback`,
  LOG_LEVEL: "warn",
};

export default defineConfig({
  testDir: "tests/e2e",
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  use: {
    baseURL: APP_URL,
    timezoneId: CLOCK,
    trace: "retain-on-failure",
    ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE
      ? { launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE } }
      : {}),
  },
  projects: [
    { name: "setup", testMatch: /global\.setup\.ts/ },
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
      dependencies: ["setup"],
      testIgnore: /(responsive|hero|canvas|assistance|study)\.spec\.ts/,
    },
    {
      // Runs after the main journeys, as the student who has already imported tasks.
      name: "canvas",
      use: { ...devices["Desktop Chrome"] },
      dependencies: ["chromium"],
      testMatch: /canvas\.spec\.ts/,
    },
    {
      // Approval-first AI assistance, after the Canvas journey linked the lab assignment.
      name: "assistance",
      use: { ...devices["Desktop Chrome"] },
      dependencies: ["canvas"],
      testMatch: /assistance\.spec\.ts/,
    },
    {
      // Test prep, after the assistance journey (AI data-use permission already given).
      name: "study",
      use: { ...devices["Desktop Chrome"] },
      dependencies: ["assistance"],
      testMatch: /study\.spec\.ts/,
    },
    {
      // How every page opens, once there are tasks, a test and a study pack to open.
      name: "hero",
      use: { ...devices["Desktop Chrome"] },
      dependencies: ["study"],
      testMatch: /hero\.spec\.ts/,
    },
    {
      name: "mobile",
      use: { ...devices["Pixel 7"] },
      dependencies: ["study"],
      testMatch: /responsive\.spec\.ts/,
    },
  ],
  webServer: [
    {
      command: `npx next dev --hostname 127.0.0.1 --port ${PORT}`,
      cwd: "apps/web",
      url: `${APP_URL}/api/health`,
      env: serverEnv,
      timeout: 180_000,
      // Never reuse a server left running from an earlier run: a stale dev server hot-reloads
      // while files change and makes sign-in and redirects flaky. A busy port fails loudly.
      reuseExistingServer: false,
      stdout: "pipe",
      // Stop the Next.js server process itself, not just the npx wrapper.
      gracefulShutdown: { signal: "SIGTERM", timeout: 10_000 },
    },
    {
      command: "npx tsx apps/worker/src/main.ts",
      env: { ...serverEnv, LOG_LEVEL: "info" },
      wait: { stdout: /worker\.started/ },
      timeout: 60_000,
      reuseExistingServer: false,
      stdout: "pipe",
      gracefulShutdown: { signal: "SIGTERM", timeout: 5_000 },
    },
  ],
});

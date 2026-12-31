import { expect, test } from "@playwright/test";
import { testDb } from "../support/db-helpers.ts";
import { ALICE_STATE } from "./helpers.ts";

test.use({ storageState: ALICE_STATE });

test("a failed page says when the database is the cause, and loads once it is back", async ({
  page,
}) => {
  const db = testDb();
  const rename = (from: string, to: string) =>
    db.$executeRawUnsafe(`ALTER TABLE IF EXISTS ${from} RENAME TO ${to}`);
  const title = page.getByRole("heading", { level: 1 });
  const tryAgain = page.getByRole("button", { name: "Try again" });
  try {
    // Hiding a table fails the same lookup a stopped database does. Sign-in only: cause unknown.
    await rename("sessions", "sessions_hidden");
    const firstCheck = page.waitForResponse("**/api/health");
    await page.goto("/settings");
    await expect(title).toHaveText("This page couldn't load");
    await firstCheck; // Or it could meet the next step, and the page would recover too early.

    // The health check fails too: it is the database.
    await rename("worker_heartbeats", "worker_heartbeats_hidden");
    await tryAgain.click();
    await expect(title).toHaveText("Can't reach the database");
    // Inside main: Next adds an empty alert of its own to every page.
    await expect(page.locator("main").getByRole("alert")).toContainText("Open Docker Desktop");
  } finally {
    await rename("sessions_hidden", "sessions");
    await rename("worker_heartbeats_hidden", "worker_heartbeats");
    await db.$disconnect();
  }
  await tryAgain.click();
  await expect(title).toHaveText("Settings");
});

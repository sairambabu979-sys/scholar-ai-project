import path from "node:path";
import { expect, type Browser, type Page, type TestInfo } from "@playwright/test";

export const DEMO_PASSWORD = "e2e-demo-password";
export const ALICE = "demo.student@scholar.example"; // America/New_York
export const BOB = "demo.second@scholar.example"; // Asia/Tokyo
const AUTH_DIR = path.join(import.meta.dirname, ".auth");
export const ALICE_STATE = path.join(AUTH_DIR, "alice.json");
export const BOB_STATE = path.join(AUTH_DIR, "bob.json");

/**
 * Sign in through the real UI. Better Auth rate-limits sign-in attempts; when that limit is
 * hit the form says so and we wait for the window to pass rather than weakening the limit.
 *
 * The form is interacted with only after React has hydrated (the submit button is enabled):
 * hydration resets a controlled select changed before it, which once signed "Bob" in as the
 * first demo account. The signed-in identity is then checked, never assumed.
 */
export async function signIn(page: Page, email: string) {
  for (let attempt = 0; attempt < 4; attempt++) {
    await page.goto("/sign-in");
    const submit = page.getByRole("button", { name: "Sign in as demo student" });
    await expect(submit).toBeEnabled();
    const account = page.getByLabel("Demo account");
    await account.selectOption(email);
    await expect(account).toHaveValue(email);
    await page.getByLabel("Demo password").fill(DEMO_PASSWORD);
    await submit.click();
    const outcome = await Promise.race([
      page.waitForURL(/\/(dashboard|onboarding)$/).then(() => "ok" as const),
      page
        .getByText("Too many sign-in attempts")
        .waitFor()
        .then(() => "limited" as const),
    ]);
    if (outcome === "ok") {
      const me = await (await page.request.get("/api/v1/me")).json();
      if (me.data?.email !== email)
        throw new Error(`signed in as ${String(me.data?.email)}, expected ${email}`);
      return;
    }
    await page.waitForTimeout(11_000);
  }
  throw new Error("sign-in kept being rate limited");
}

export async function signOut(page: Page) {
  await page.getByRole("button", { name: "Sign out" }).click();
  await page.waitForURL(/\/sign-in$/);
}

/** A page for a user whose session was stored by the setup project. */
/**
 * A page signed in from `state`. The browser timezone is pinned (default: Alice's zone) so
 * the device-timezone notice does not depend on the machine running the tests.
 */
export async function pageAs(
  browser: Browser,
  testInfo: TestInfo,
  state: string,
  timezoneId = "America/New_York",
) {
  const context = await browser.newContext({
    storageState: state,
    baseURL: testInfo.project.use.baseURL,
    timezoneId,
  });
  return context.newPage();
}

/** Complete onboarding: connect mock Tasks, select the coursework list, import. */
export async function onboard(page: Page) {
  await page.goto("/onboarding");
  await page.getByRole("button", { name: /Connect mock Google Tasks/ }).click();
  await expect(page.getByLabel("Coursework (synthetic)")).toBeVisible({ timeout: 45_000 });
  await page.getByLabel("Coursework (synthetic)").check();
  await page.getByRole("button", { name: "Save list selection" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Imported" })).toBeVisible({
    timeout: 45_000,
  });
  await page.getByRole("button", { name: "Go to dashboard" }).click();
  await page.waitForURL(/\/dashboard$/);
}

export function sameOriginHeaders(page: Page) {
  return { "content-type": "application/json", origin: new URL(page.url()).origin };
}

/** Console errors and CSP violations; a page must load with neither. */
export function watchErrors(page: Page) {
  const errors: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  page.on("pageerror", (e) => errors.push(e.message));
  return errors;
}

/** How many sampled canvas pixels are paper, and how many are highlighter yellow. */
export function countPixels(page: Page) {
  return page.evaluate(() => {
    const canvas = document.querySelector("canvas")!;
    const { data } = canvas.getContext("2d")!.getImageData(0, 0, canvas.width, canvas.height);
    let paper = 0;
    let marked = 0;
    for (let i = 0; i < data.length; i += 4 * 7) {
      const [r, g, b, a] = [data[i]!, data[i + 1]!, data[i + 2]!, data[i + 3]!];
      if (a < 200) continue;
      paper++;
      if (r > 200 && r - b > 90 && g > 140) marked++;
    }
    return { paper, marked };
  });
}

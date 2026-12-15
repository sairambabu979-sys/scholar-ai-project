import { expect, test } from "@playwright/test";
import { ALICE_STATE, pageAs } from "./helpers.ts";

const nonceOf = (csp: string | undefined) => /'nonce-([^']+)'/.exec(csp ?? "")?.[1];

test("pages get a fresh script nonce and run without CSP violations", async ({
  browser,
  page,
}, testInfo) => {
  const violations: string[] = [];
  page.on("console", (m) => {
    if (/content security policy/i.test(m.text())) violations.push(m.text());
  });

  const first = (await page.goto("/sign-in"))?.headers()["content-security-policy"];
  expect(first).toContain("'strict-dynamic'");
  expect(first).not.toMatch(/script-src[^;]*'unsafe-inline'/);
  // The submit button is enabled only once React has hydrated, i.e. Next's scripts ran.
  await expect(page.getByRole("button", { name: "Sign in as demo student" })).toBeEnabled();

  const second = (await page.reload())?.headers()["content-security-policy"];
  expect(nonceOf(first)).toBeTruthy();
  expect(nonceOf(second)).not.toBe(nonceOf(first));

  const signedIn = await pageAs(browser, testInfo, ALICE_STATE);
  signedIn.on("console", (m) => {
    if (/content security policy/i.test(m.text())) violations.push(m.text());
  });
  await signedIn.goto("/onboarding");
  await expect(signedIn.getByRole("heading", { level: 1 })).toBeVisible();
  await signedIn.context().close();

  expect(violations).toEqual([]);
});

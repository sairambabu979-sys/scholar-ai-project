import { expect, test } from "@playwright/test";
import { testDb } from "../support/db-helpers.ts";
import { ALICE, ALICE_STATE, pageAs } from "./helpers.ts";

test("timezone select hydrates without a server/client mismatch", async ({ browser }, testInfo) => {
  const page = await pageAs(browser, testInfo, ALICE_STATE);
  const hydrationErrors: string[] = [];
  page.on("console", (msg) => {
    if (msg.type() === "error" && /hydrat/i.test(msg.text())) hydrationErrors.push(msg.text());
  });
  await page.goto("/settings");
  const select = page.getByLabel("Timezone");
  await expect(select).toHaveValue("America/New_York");
  await expect(select.locator("option").first()).toHaveText("UTC");
  await expect(page.getByRole("button", { name: "Save timezone" })).toBeEnabled();
  expect(hydrationErrors).toEqual([]);
});

test("a device in another zone is offered a switch, never switched silently", async ({
  browser,
}, testInfo) => {
  const page = await pageAs(browser, testInfo, ALICE_STATE, "Europe/London");
  await page.goto("/study");
  const notice = page.getByTestId("timezone-mismatch");
  await expect(notice).toContainText("Dates here use America/New_York");
  await expect(notice.getByRole("button", { name: "Use Europe/London" })).toBeVisible();
  // On screen without scrolling, and the page stays put: a page that moves makes clicks miss.
  await expect(notice).toBeInViewport({ ratio: 1 });
  const titleTop = () =>
    page
      .getByRole("heading", { level: 1 })
      .evaluate((title) => title.getBoundingClientRect().top + window.scrollY);
  const besideNotice = await titleTop();
  await notice.getByRole("button", { name: "Keep America/New_York" }).click();
  await expect(notice).toHaveCount(0);
  expect(await titleTop()).toBeCloseTo(besideNotice, 0);
  await page.reload();
  await expect(page.getByTestId("timezone-mismatch")).toHaveCount(0);

  // Same zone as the device: no notice.
  const home = await pageAs(browser, testInfo, ALICE_STATE);
  await home.goto("/study");
  await expect(home.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(home.getByTestId("timezone-mismatch")).toHaveCount(0);
});

test("a student with no saved zone gets the browser zone, not UTC", async ({
  browser,
}, testInfo) => {
  const db = testDb();
  try {
    // Simulate a brand-new account (Alice's seeded zone is America/New_York).
    await db.user.update({ where: { email: ALICE }, data: { timezone: null } });
    const page = await pageAs(browser, testInfo, ALICE_STATE, "America/New_York");
    await page.goto("/study");
    await expect
      .poll(async () => (await db.user.findUnique({ where: { email: ALICE } }))?.timezone)
      .toBe("America/New_York");
    await expect(page.getByTestId("timezone-mismatch")).toHaveCount(0);
  } finally {
    await db.user.update({ where: { email: ALICE }, data: { timezone: "America/New_York" } });
    await db.$disconnect();
  }
});

import { expect, test } from "@playwright/test";
import { ALICE_STATE, countPixels, watchErrors } from "./helpers.ts";

test.use({ storageState: ALICE_STATE });

const PAPER = 1000; // sampled pixels: far more than any stray edge

test("every page opens on the sky with its name, what is true now, and the floating pages", async ({
  page,
}) => {
  const errors = watchErrors(page);
  const tests: Array<{ id: string; plans: Array<{ id: string }> }> = (
    await (await page.request.get("/api/v1/tests")).json()
  ).data;
  const withPlan = tests.find((t) => t.plans.length > 0)!;
  const tasks: Array<{ id: string }> = (
    await (await page.request.get("/api/v1/tasks?limit=100")).json()
  ).data.items;

  for (const [path, now] of [
    ["/dashboard", /overdue\.|due today\.|due soon\.|All clear\./],
    ["/study", /tests? ahead\.|None ahead\.|No tests yet\./],
    ["/onboarding", null],
    ["/settings", /connected\./],
    [`/tasks/${tasks[0]!.id}`, /Overdue by|Due |No due date|Completed/],
    [`/study/tests/${withPlan.id}`, /In \d+ days\.|Tomorrow\.|today\.|over\.|No date yet\./],
    [`/study/plans/${withPlan.plans[0]!.id}`, /sessions? left\./],
  ] as const) {
    await page.goto(path);
    const hero = page.locator(".hero");
    const name = (await hero.getByRole("heading", { level: 1 }).textContent())!;
    // Read out as whole words, although it is drawn letter by letter.
    await expect(hero.getByRole("heading", { level: 1, name, exact: true })).toBeVisible();
    if (now) await expect(hero.locator(".hero-now > :first-child")).toHaveText(now);
    await expect
      .poll(async () => (await countPixels(page)).paper, { message: path, timeout: 20_000 })
      .toBeGreaterThan(PAPER);
  }
  expect(errors).toEqual([]);
});

test("the mouse marks up the pages on the dashboard, also after scrolling", async ({ page }) => {
  await page.goto("/dashboard");
  await expect.poll(async () => (await countPixels(page)).paper).toBeGreaterThan(PAPER);
  // Let the pages finish arriving, so what follows is the mouse and nothing else.
  await expect(page.locator(".hero [data-waiting]")).toBeHidden();
  const plain = await countPixels(page);

  await page.evaluate(() => window.scrollTo(0, 120));
  const box = (await page.locator(".hero canvas").boundingBox())!;
  const cards = (await page.locator(".dashboard-split").boundingBox())!;
  const y = cards.y - 30;
  await page.mouse.move(box.width * 0.55, y);
  await page.mouse.move(box.width * 0.8, y, { steps: 12 });
  await expect
    .poll(async () => (await countPixels(page)).marked, { timeout: 10_000 })
    .toBeGreaterThan(plain.marked + 50);

  await page.mouse.move(2, 2);
  await expect
    .poll(async () => (await countPixels(page)).marked, { timeout: 20_000 })
    .toBeLessThanOrEqual(plain.marked);
});

test("moving to another page keeps the artwork, without counting up again", async ({ page }) => {
  const errors = watchErrors(page);
  let downloads = 0;
  page.on("request", (r) => {
    if (r.url().includes("pages-plain")) downloads++;
  });
  await page.goto("/dashboard");
  await expect.poll(async () => (await countPixels(page)).paper).toBeGreaterThan(PAPER);
  const before = downloads;

  await page.getByRole("link", { name: "Test prep" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Test prep" })).toBeVisible();
  expect(await page.locator(".hero [data-waiting]").isVisible(), "the loading counter").toBe(false);
  await expect.poll(async () => (await countPixels(page)).paper).toBeGreaterThan(PAPER);
  expect(downloads).toBe(before);
  expect(errors).toEqual([]);
});

test("with reduced motion, the headline and the pages are simply there", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/settings");
  const moving = await page
    .locator(".hero")
    .evaluate((hero) => hero.getAnimations({ subtree: true }).length);
  expect(moving).toBe(0);
  await expect.poll(async () => (await countPixels(page)).paper).toBeGreaterThan(PAPER);
});

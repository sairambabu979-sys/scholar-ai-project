import { expect, test, type Page } from "@playwright/test";
import { ALICE_STATE, pageAs } from "./helpers.ts";

const HEADLINE = "Your classes, underlined.";

/** Console errors and CSP violations; the front page must load with neither. */
function watchErrors(page: Page) {
  const errors: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  page.on("pageerror", (e) => errors.push(e.message));
  return errors;
}

/** The entrance has finished: the button is the last thing to appear. */
async function settled(page: Page) {
  await expect(page.getByRole("link", { name: "See what’s due" })).toHaveCSS("opacity", "1", {
    timeout: 30_000,
  });
}

/** How many sampled canvas pixels are paper, and how many are highlighter yellow. */
function countPixels(page: Page) {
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

test("signed out, the front page shows what the app does and leads to sign-in", async ({
  page,
}) => {
  const errors = watchErrors(page);
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1, name: HEADLINE })).toBeVisible();
  await settled(page);

  const menu = page.getByRole("navigation", { name: "Main" });
  for (const [name, href] of [
    ["Dashboard", "/dashboard"],
    ["Test prep", "/study"],
    ["Setup", "/onboarding"],
    ["Settings", "/settings"],
  ])
    await expect(menu.getByRole("link", { name })).toHaveAttribute("href", href!);
  await expect(page.getByRole("link", { name: "Sign in" })).toHaveAttribute("href", "/sign-in");

  expect(errors).toEqual([]);
  await page.getByRole("link", { name: "See what’s due" }).click();
  await page.waitForURL(/\/sign-in$/);
});

test("moving the mouse over the pages marks them up, and the marks fade", async ({ page }) => {
  await page.goto("/");
  await settled(page);
  const plain = await countPixels(page);
  expect(plain.paper).toBeGreaterThan(1000);

  const box = (await page.locator("canvas").boundingBox())!;
  const y = box.y + box.height * 0.5;
  await page.mouse.move(box.x + box.width * 0.35, y);
  await page.mouse.move(box.x + box.width * 0.5, y, { steps: 12 });
  await expect
    .poll(async () => (await countPixels(page)).marked, { timeout: 10_000 })
    .toBeGreaterThan(plain.marked + 100);

  await page.mouse.move(2, 2);
  await expect
    .poll(async () => (await countPixels(page)).marked, { timeout: 20_000 })
    .toBeLessThanOrEqual(plain.marked);
});

for (const [width, height] of [
  [1440, 900],
  [1280, 720],
  [768, 1024],
  [375, 667],
] as const)
  test(`the front page fits one ${width}x${height} screen`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width, height });
    await page.goto("/");
    await settled(page);
    const scroll = await page.evaluate(() => ({
      x: document.documentElement.scrollWidth - window.innerWidth,
      y: document.documentElement.scrollHeight - window.innerHeight,
    }));
    expect(scroll.x).toBeLessThanOrEqual(0);
    expect(scroll.y).toBeLessThanOrEqual(0);
    for (const name of ["Sign in", "See what’s due"])
      await expect(page.getByRole("link", { name })).toBeInViewport({ ratio: 1 });
  });

test("signed in, the front page goes straight to the dashboard", async ({ browser }, testInfo) => {
  const page = await pageAs(browser, testInfo, ALICE_STATE);
  await page.goto("/");
  await expect(page).toHaveURL(/\/dashboard$/);
  await page.context().close();
});

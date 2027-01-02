import { expect, test, type Locator, type Page } from "@playwright/test";
import { ALICE_STATE } from "./helpers.ts";

test.use({ storageState: ALICE_STATE });

async function expectAccessiblePage(page: Page, path: string, heading?: string | RegExp) {
  await page.goto(path);
  const h1 = heading
    ? page.getByRole("heading", { level: 1, name: heading })
    : page.getByRole("heading", { level: 1 });
  await expect(h1).toBeVisible();
  await expect(page.locator("main#main")).toHaveCount(1);

  const logo = page.getByRole("img", { name: "North Allegheny" });
  await expect(logo).toBeVisible();
  const loaded = await logo.evaluate((img: HTMLImageElement) => img.naturalWidth);
  expect(loaded, `school logo on ${path}`).toBeGreaterThan(0);

  // A folded phone, the narrowest one in common use, then back to this project's own size.
  for (const width of [280, 320, 412]) {
    await page.setViewportSize({ width, height: 839 });
    const overflow = await page.evaluate(() => {
      // Real Canvas course and assignment names are far longer than the fixtures.
      for (const o of document.querySelectorAll("option")) o.label = "Long course name ".repeat(12);
      // Not innerWidth: phone emulation zooms out to fit wide content, so innerWidth grows with it.
      return document.documentElement.scrollWidth - screen.width;
    });
    expect(overflow, `horizontal overflow on ${path} at ${width} px`).toBeLessThanOrEqual(0);
  }

  // Every visible form control must have a label or aria-label.
  const unlabelled = await page.evaluate(() => {
    const controls = [
      ...document.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(
        "input, select, textarea",
      ),
    ];
    return controls
      .filter((el) => el.type !== "hidden" && el.getClientRects().length > 0)
      .filter(
        (el) =>
          (el.labels?.length ?? 0) === 0 &&
          !el.getAttribute("aria-label") &&
          !el.getAttribute("aria-labelledby"),
      )
      .map((el) => el.outerHTML.slice(0, 80));
  });
  expect(unlabelled, `unlabelled controls on ${path}`).toEqual([]);
}

async function tabUntilFocused(page: Page, target: Locator) {
  await expect(target).toBeVisible();
  for (let i = 0; i < 60 && !(await target.evaluate((el) => el === document.activeElement)); i++) {
    await page.keyboard.press("Tab");
  }
  await expect(target).toBeFocused();
  expect(await target.evaluate((el) => getComputedStyle(el).outlineStyle)).not.toBe("none");
}

test("all app pages fit phone width without horizontal overflow and label controls (A28)", async ({
  page,
}) => {
  await expectAccessiblePage(page, "/dashboard", "Dashboard");
  await expectAccessiblePage(page, "/onboarding", "Set up DoMyDamnHW");
  await expectAccessiblePage(page, "/settings", "Settings");
  await expectAccessiblePage(page, "/study", "Test prep");

  const tasks: Array<{ id: string; title: string }> = (
    await (await page.request.get("/api/v1/tasks?limit=100")).json()
  ).data.items;
  const lab = tasks.find((t) => t.title.includes("BIO 110")) ?? tasks[0];
  expect(lab).toBeTruthy();
  await expectAccessiblePage(page, `/tasks/${lab!.id}`);

  const tests: Array<{ id: string; plans: Array<{ id: string }> }> = (
    await (await page.request.get("/api/v1/tests")).json()
  ).data;
  const withPlan = tests.find((t) => t.plans.length > 0);
  expect(withPlan).toBeTruthy();
  await expectAccessiblePage(page, `/study/tests/${withPlan!.id}`);
  await expectAccessiblePage(page, `/study/plans/${withPlan!.plans[0]!.id}`);
  await expectAccessiblePage(page, "/no-such-page", "Page not found");
});

test("the menu, Sign out and the intro fit when text is enlarged on a phone", async ({ page }) => {
  const devtools = await page.context().newCDPSession(page);
  const menu = page.getByRole("navigation", { name: "Main" });
  const box = async (target: Locator) => (await target.boundingBox())!;
  for (const [width, standard] of [
    // One and a half and two times the usual 16 px.
    [280, 24],
    [280, 32],
    [390, 24],
    [390, 32],
    // Zooming the whole page to 200% halves its width instead.
    [195, 16],
  ] as const) {
    const size = `at ${width} px, ${standard} px text`;
    await devtools.send("Page.setFontSizes", { fontSizes: { standard } });
    await page.setViewportSize({ width, height: 839 });
    await page.goto("/settings");

    const signOut = await box(page.getByRole("button", { name: "Sign out" }));
    expect(signOut.x + signOut.width, `Sign out ${size}`).toBeLessThanOrEqual(width);
    const intro = await box(page.locator(".hero-aside > :first-child"));
    expect(intro.x + intro.width, `intro ${size}`).toBeLessThanOrEqual(width);

    const crowded = await menu.evaluate((nav) => {
      const edge = nav.getBoundingClientRect();
      // The letters, not the link around them: a link can be narrower than its word.
      const words = [...nav.querySelectorAll("a")].map((link) => {
        const letters = document.createRange();
        letters.selectNodeContents(link);
        return { text: link.textContent, at: letters.getBoundingClientRect() };
      });
      return words
        .filter(
          ({ at: a }) =>
            a.left < edge.left ||
            a.right > edge.right ||
            a.bottom > edge.bottom ||
            words.some(
              ({ at: b }) =>
                a !== b &&
                a.left < b.right &&
                b.left < a.right &&
                a.top < b.bottom &&
                b.top < a.bottom,
            ),
        )
        .map(({ text }) => text);
    });
    expect(crowded, `menu words that overlap or leave the menu ${size}`).toEqual([]);

    const { y, height } = await box(menu);
    const headline = await box(page.getByRole("heading", { level: 1 }));
    expect(headline.y, `headline below the menu ${size}`).toBeGreaterThanOrEqual(y + height);
  }
});

test("form boxes, rows and Sign out stay in place when text is enlarged", async ({ page }) => {
  const tasks: Array<{ id: string; title: string }> = (
    await (await page.request.get("/api/v1/tasks?limit=100")).json()
  ).data.items;
  const lab = tasks.find((t) => t.title.includes("BIO 110")) ?? tasks[0];
  const devtools = await page.context().newCDPSession(page);

  for (const path of ["/dashboard", "/settings", `/tasks/${lab!.id}`]) {
    for (const [standard, widths] of [
      // Zooming a phone page to 200% halves its width.
      [16, [195]],
      // Text at 150% and 200% on phones, a small tablet and in computer windows.
      [24, [280, 390, 960, 1280]],
      [32, [390, 600, 960, 1280]],
    ] as const) {
      await devtools.send("Page.setFontSizes", { fontSizes: { standard } });
      await page.goto(path);
      for (const width of widths) {
        await page.setViewportSize({ width, height: 839 });
        const wrong = await page.evaluate((edge) => {
          const found: string[] = [];
          for (const el of document.querySelectorAll(
            ":is(header, main) :is(h1, h2, h3, a, label, button, input, select, textarea)",
          )) {
            const { left, right } = el.getBoundingClientRect();
            const card = el.closest(".card")?.getBoundingClientRect();
            if (left < 0 || right > Math.min(edge, card?.right ?? edge)) {
              found.push(`sticks out: ${el.outerHTML.slice(0, 80)}`);
            }

            // A row without room squeezes its words until their letters stand below each other.
            // On a zoomed page some words are wider than the line, so there it proves nothing.
            if (edge < 280) continue;
            const texts = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
            while (texts.nextNode()) {
              const text = texts.currentNode as Text;
              for (const word of text.data.matchAll(/\w+/g)) {
                const letters = document.createRange();
                letters.setStart(text, word.index);
                letters.setEnd(text, word.index + word[0].length);
                const lines = new Set([...letters.getClientRects()].map(({ top }) => top));
                if (lines.size > 1) found.push(`cut in two: ${word[0]}`);
              }
            }
          }
          return found;
        }, width);
        expect(wrong, `${path} at ${width} px, ${standard} px text`).toEqual([]);
      }
    }
  }
});

test("the hero reaches both edges of its column on a very wide screen", async ({ page }) => {
  await page.setViewportSize({ width: 2560, height: 1440 });
  for (const path of ["/dashboard", "/study", "/onboarding", "/settings", "/no-such-page"]) {
    await page.goto(path);
    const gap = await page.locator(".hero-full-bleed").evaluate((hero) => {
      const column = (hero.closest(".app-main-column") ?? document.body).getBoundingClientRect();
      const { left, right } = hero.getBoundingClientRect();
      return left - column.left + (column.right - right);
    });
    expect(gap, `space beside the hero on ${path}`).toBeLessThan(1);
  }
});

test("primary controls across dashboard, task help, study prep and settings have visible keyboard focus (A28)", async ({
  page,
}) => {
  await page.goto("/dashboard");
  await tabUntilFocused(page, page.getByRole("button", { name: "Sync now" }));

  const tasks: Array<{ id: string; title: string }> = (
    await (await page.request.get("/api/v1/tasks?limit=100")).json()
  ).data.items;
  const lab = tasks.find((t) => t.title.includes("BIO 110")) ?? tasks[0];
  await page.goto(`/tasks/${lab!.id}`);
  await tabUntilFocused(page, page.getByRole("button", { name: "Prepare request" }));

  await page.goto("/study");
  await tabUntilFocused(page, page.getByRole("button", { name: "Add test" }));

  const tests: Array<{ id: string; plans: Array<{ id: string }> }> = (
    await (await page.request.get("/api/v1/tests")).json()
  ).data;
  const withPlan = tests.find((t) => t.plans.length > 0);
  expect(withPlan).toBeTruthy();
  await page.goto(`/study/plans/${withPlan!.plans[0]!.id}`);
  await tabUntilFocused(page, page.getByRole("button", { name: "Recompute schedule" }));

  await page.goto("/settings");
  await tabUntilFocused(page, page.getByRole("button", { name: "Save availability" }));
});

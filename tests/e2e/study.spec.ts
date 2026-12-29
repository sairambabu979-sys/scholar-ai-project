import { expect, test, type Locator } from "@playwright/test";
import { ALICE_STATE, BOB_STATE, pageAs, sameOriginHeaders } from "./helpers.ts";

/**
 * Test prep in mock mode (plan v2 Phase 8): availability → confirm a suggested test → approve
 * a study pack → schedule before the test → practice quiz recorded locally. Runs after the
 * assistance journey, so AI data-use permission is already given. No model is called.
 */
test.describe.configure({ mode: "serial" });
test.use({ storageState: ALICE_STATE });

const TEST_TITLE = "BIO 110 Unit 4 Test";
const DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

/** Act once React has hydrated: earlier input can be reset by hydration. */
async function untilEnabled(act: () => Promise<void>, button: Locator) {
  await expect(async () => {
    await act();
    await expect(button).toBeEnabled({ timeout: 1_000 });
  }).toPass({ timeout: 15_000 });
}

test("confirm a suggested test, approve a study pack, practise (S18, S19, S20)", async ({
  page,
}) => {
  // Weekly availability: every evening.
  await page.goto("/settings");
  const availability = page.getByTestId("availability-form");
  const save = availability.getByRole("button", { name: "Save availability" });
  await expect(save).toBeEnabled();
  for (const day of DAYS) await availability.getByLabel(day).fill("18:00-20:00");
  await expect(availability.getByLabel("Sunday")).toHaveValue("18:00-20:00");
  await save.click();
  await expect(availability.getByRole("status")).toContainText("Saved");

  // Confirm the calendar suggestion; detection alone created nothing.
  await page.goto("/study");
  await expect(page.getByTestId("tests")).toContainText("No confirmed tests yet");
  const candidate = page.getByTestId("candidate").filter({ hasText: TEST_TITLE }).first();
  await candidate.locator("summary").click();
  const confirm = candidate.getByRole("button", { name: "Confirm this test" });
  await untilEnabled(
    () => candidate.getByLabel(/Topics/).fill("Enzymes, Cellular respiration"),
    confirm,
  );
  await expect(candidate.getByLabel(/Topics/)).toHaveValue("Enzymes, Cellular respiration");
  await confirm.click();
  await expect(page.getByTestId("test-title")).toHaveText(TEST_TITLE);
  await expect(page.getByTestId("test-date")).toContainText(
    "Topics: Enzymes, Cellular respiration",
  );

  // Prepare a request from the suggested course pages, review it, approve it.
  const panel = page.getByTestId("study-panel");
  await expect(panel.getByTestId("ai-mode")).toContainText("Mock AI");
  const request = panel.getByTestId("study-request");
  await expect(request.getByLabel(/Course page: Unit 4: Cellular respiration/)).toBeChecked();
  const prepare = request.getByRole("button", { name: "Prepare study pack request" });
  await expect(prepare).toBeEnabled();
  await prepare.click();
  const proposal = panel.getByTestId("proposal").first();
  await expect(proposal.getByTestId("proposal-status")).toHaveText("Waiting for your decision");
  const review = proposal.getByTestId("approval-review");
  await expect(review.getByTestId("approval-test")).toContainText(TEST_TITLE);
  await expect(review.getByTestId("approval-constraint")).toContainText("never answers");
  await expect(review.getByTestId("approval-sources")).toContainText(
    "Unit 4: Cellular respiration",
  );
  await expect(review.getByTestId("approval-cost")).toContainText("(simulated)");
  await expect(review).toContainText("does not open or answer any Canvas quiz");
  await review.getByRole("button", { name: "Approve this request" }).click();
  await expect(proposal.getByTestId("proposal-status")).toHaveText("Done", { timeout: 45_000 });
  await proposal.getByTestId("open-study-plan").click();

  // The pack: cited explanations, flashcards, a schedule that stops before the test.
  await expect(page.getByTestId("plan-title")).toContainText("Mock study pack");
  await expect(page.getByTestId("schedule-status")).toContainText("Scheduled");
  await expect(page.getByTestId("sessions").locator("li").first()).toBeVisible();
  await expect(page.getByTestId("explanation").first().getByTestId("citations")).toContainText(
    "Unit",
  );
  await expect(page.getByTestId("flashcards").locator("details").first()).toBeVisible();
  const planId = page.url().split("/").pop()!;
  const plan = (await (await page.request.get(`/api/v1/study-plans/${planId}`)).json()).data;
  expect(plan.schedule.sessions.length).toBeGreaterThan(0);
  for (const s of plan.schedule.sessions)
    expect(new Date(s.endsAt).getTime()).toBeLessThanOrEqual(
      new Date(plan.schedule.limit).getTime(),
    );

  // Practice: multiple choice is marked by the app; free response by the owner.
  const questions = page.getByTestId("practice-question");
  const mc = questions.first();
  const check = mc.getByRole("button", { name: "Check answer" });
  await untilEnabled(() => mc.getByRole("radio").first().check(), check);
  await check.click();
  await expect(mc.getByTestId("attempt-result")).toHaveText("Correct.");
  const free = questions.nth(1);
  const show = free.getByRole("button", { name: "Show the model answer" });
  await untilEnabled(
    () => free.getByLabel("Your answer").fill("Enzymes lower activation energy."),
    show,
  );
  await show.click();
  await free.getByRole("button", { name: "I got it wrong" }).click();
  await expect(free.getByTestId("attempt-result")).toHaveText("Not quite.");
  await expect(page.getByTestId("progress")).toContainText("Answered 2 of 2, 1 right");
  await expect(page.getByTestId("progress")).toContainText("to review:");
});

test("the API keeps test prep and assignment help apart, and other owners out (A01)", async ({
  page,
  browser,
}, testInfo) => {
  await page.goto("/study");
  const headers = sameOriginHeaders(page);
  const tests = (await (await page.request.get("/api/v1/tests")).json()).data;
  const t = tests.find((x: { title: string }) => x.title === TEST_TITLE);
  const planId: string = t.plans[0].id;
  const tasks = (await (await page.request.get("/api/v1/tasks?limit=100")).json()).data.items;

  const onTask = await page.request.post("/api/v1/proposals", {
    headers,
    data: { action: "study.generate", taskId: tasks[0].id },
  });
  expect(onTask.status()).toBe(422);
  const mixed = await page.request.post("/api/v1/proposals", {
    headers,
    data: { action: "assignment.outline", taskId: tasks[0].id, parameters: { notes: "x" } },
  });
  expect(mixed.status()).toBe(422);
  const q = (await (await page.request.get(`/api/v1/study-plans/${planId}`)).json()).data
    .questions[0];
  const notChoice = await page.request.post(`/api/v1/study-plans/${planId}/attempts`, {
    headers,
    data: { itemId: q.id, answer: "made up" },
  });
  expect(notChoice.status()).toBe(422);

  const ctx = await browser.newContext({
    storageState: BOB_STATE,
    baseURL: testInfo.project.use.baseURL,
  });
  const bob = await ctx.newPage();
  await bob.goto("/settings");
  expect((await bob.request.get(`/api/v1/tests/${t.id}`)).status()).toBe(404);
  expect((await bob.request.get(`/api/v1/study-plans/${planId}`)).status()).toBe(404);
  const bobAttempt = await bob.request.post(`/api/v1/study-plans/${planId}/attempts`, {
    headers: sameOriginHeaders(bob),
    data: { itemId: q.id, answer: q.choices[0] ?? "x", selfMarkedCorrect: true },
  });
  expect(bobAttempt.status()).toBe(404);
  await ctx.close();
});

test("exact test times use the profile timezone even when the browser timezone differs", async ({
  browser,
}, testInfo) => {
  // Alice's profile is America/New_York; run the browser in Asia/Tokyo.
  const page = await pageAs(browser, testInfo, ALICE_STATE, "Asia/Tokyo");
  await page.goto("/study");
  const manual = page.getByTestId("confirm-manual");
  await manual.getByLabel("Exact date and time").check();
  await expect(manual.getByLabel("Date and time (America/New_York)")).toBeVisible();
  const submit = manual.getByRole("button", { name: "Add test" });
  await untilEnabled(async () => {
    await manual.getByLabel("Title").fill("Physics Midterm");
    await manual.getByLabel("Date and time (America/New_York)").fill("2026-11-10T18:00");
  }, submit);
  await submit.click();
  await page.waitForURL(/\/study\/tests\/.+$/);
  const testId = page.url().split("/").pop()!;
  const detail = (await (await page.request.get(`/api/v1/tests/${testId}`)).json()).data;
  expect(detail.test.date).toEqual({ kind: "instant", at: "2026-11-10T23:00:00.000Z" });
  await page.context().close();
});

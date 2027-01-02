import { expect, test, type Locator, type Page } from "@playwright/test";
import { ALICE_STATE, BOB_STATE, sameOriginHeaders } from "./helpers.ts";

/**
 * Approval-first AI assistance in mock mode (milestone M3, plan v2 Phase 7 course modes). Runs
 * after the Canvas journey, as the owner whose lab task is linked to its Canvas assignment. The
 * mock AI provider is labelled and never calls a model.
 */
test.describe.configure({ mode: "serial" });
test.use({ storageState: ALICE_STATE });

const LAB = "BIO 110 — Lab report: enzyme kinetics";

/**
 * Choose a mode and save it. A choice made before React hydrates the form is reset by
 * hydration (and "Save" then stays disabled), so retry the choice until "Save" is enabled.
 */
async function chooseMode(select: Locator, value: string, save: Locator) {
  await expect(async () => {
    await select.selectOption(value);
    await expect(save).toBeEnabled({ timeout: 1_000 });
  }).toPass({ timeout: 15_000 });
  await save.click();
}

async function openTask(page: Page, title: string) {
  await page.goto("/dashboard");
  await page.getByRole("link", { name: title }).first().click();
  await expect(page.getByTestId("task-title")).toHaveText(title);
}

test("approve an outline, then review and download the labelled mock result (A17)", async ({
  page,
}) => {
  await openTask(page, LAB);
  const panel = page.getByTestId("assistance-panel");
  await expect(panel.getByTestId("ai-mode")).toContainText("Mock AI");

  // Data-use permission is asked for before anything can be approved.
  const consent = panel.getByTestId("ai-consent");
  await consent.getByLabel(/I allow DoMyDamnHW to send the material/).check();
  await consent.getByRole("button", { name: "Save permission" }).click();
  await expect(panel.getByTestId("ai-consent")).toHaveCount(0);

  await panel.getByLabel("Outline a plan").check();
  await panel.getByRole("button", { name: "Prepare request" }).click();
  const proposal = panel.getByTestId("proposal").first();
  await expect(proposal.getByTestId("proposal-status")).toHaveText("Waiting for your decision");
  const review = proposal.getByTestId("approval-review");
  await expect(review.getByTestId("approval-mode")).toContainText("Outline only · BIO 110");
  await expect(review.getByTestId("approval-constraint")).toContainText("no submittable answers");
  await expect(review.getByTestId("approval-cost")).toContainText("(simulated)");
  await expect(review.getByTestId("approval-sources")).toContainText("Canvas assignment");
  await expect(review.getByTestId("approval-sources")).toContainText("Unit 3: Enzymes");
  await expect(review).toContainText("Does not change Google Tasks or Canvas");

  await review.getByRole("button", { name: "Approve this request" }).click();
  await expect(proposal.getByTestId("proposal-status")).toHaveText("Done", { timeout: 45_000 });

  const artifact = panel.getByTestId("artifact").first();
  await expect(artifact).toContainText("mock output");
  await expect(artifact.getByTestId("artifact-content")).toContainText("Mock AI");
  await expect(artifact.getByTestId("artifact-citations")).toContainText("S1");

  const href = await artifact.getByTestId("artifact-export").getAttribute("href");
  const download = await page.request.get(href!);
  expect(download.status()).toBe(200);
  expect(download.headers()["content-type"]).toContain("text/markdown");
  expect(download.headers()["content-disposition"]).toMatch(
    /^attachment; filename="domydamnhw-outline-v1-[a-z0-9-]+\.md"$/,
  );
  expect(await download.text()).toContain("MOCK OUTPUT");

  await artifact.getByRole("button", { name: "Mark as reviewed" }).click();
  await expect(artifact.getByTestId("review-status")).toHaveText("reviewed");

  // Generating help never completes the Google task.
  const tasks = await (await page.request.get("/api/v1/tasks?limit=100")).json();
  const lab = tasks.data.items.find((t: { title: string }) => t.title === LAB);
  expect(lab.status).toBe("needs_action");
});

test("course modes: outline only blocks drafts, drafts on allows them, off cancels (S10)", async ({
  page,
}) => {
  await openTask(page, LAB);
  const panel = page.getByTestId("assistance-panel");
  await expect(panel.getByTestId("current-mode")).toHaveText("Current: Outline only");
  await expect(panel.getByTestId("course-material")).toContainText("Unit 3: Enzymes");

  // Outline only (the default): the draft option is disabled and explained...
  await expect(panel.getByLabel("Write a full draft for my review")).toBeDisabled();
  await expect(panel.getByTestId("action-blocked-assignment.draft")).toContainText("outline only");
  // ...and the server refuses it too, offering an outline instead.
  const headers = sameOriginHeaders(page);
  const tasks = await (await page.request.get("/api/v1/tasks?limit=100")).json();
  const taskId: string = tasks.data.items.find((t: { title: string }) => t.title === LAB).id;
  const refused = await page.request.post("/api/v1/proposals", {
    headers,
    data: { action: "assignment.draft", taskId },
  });
  expect(refused.status()).toBe(422);
  expect((await refused.json()).error).toMatchObject({
    code: "policy_blocked",
    details: { reason: "course_mode_outline_only", alternative: "assignment.outline" },
  });

  // Drafts on: the owner's statement that the course allows drafts.
  const modeSelect = panel.getByLabel(/AI mode for BIO 110/);
  const saveMode = panel.getByRole("button", { name: "Save mode" });
  await chooseMode(modeSelect, "drafts_on", saveMode);
  await expect(panel.getByTestId("current-mode")).toHaveText("Current: Drafts on");
  await panel.getByLabel("Write a full draft for my review").check();
  await panel.getByRole("button", { name: "Prepare request" }).click();
  const proposal = panel.getByTestId("proposal").first();
  await expect(proposal.getByTestId("approval-mode")).toContainText("Drafts on");
  await expect(proposal.getByTestId("approval-constraint")).toContainText("full help");

  // Off, from Settings: the open request is no longer valid and nothing can be requested.
  await page.goto("/settings");
  const bio = page.getByTestId("course-modes").locator("form", { hasText: "BIO 110" });
  await chooseMode(bio.getByRole("combobox"), "off", bio.getByRole("button", { name: "Save" }));
  await expect(bio.getByRole("status")).toContainText("1 open request(s) are no longer valid");

  await openTask(page, LAB);
  await expect(panel.getByTestId("current-mode")).toHaveText("Current: Off");
  await expect(panel.getByTestId("no-actions")).toBeVisible();
  const cancelled = panel.getByTestId("proposal").first();
  await expect(cancelled.getByTestId("proposal-status")).toHaveText("No longer valid");
  await expect(cancelled).toContainText("the course's AI mode changed");

  // Back to the default for the tests that follow.
  await chooseMode(modeSelect, "outline_only", saveMode);
  await expect(panel.getByTestId("current-mode")).toHaveText("Current: Outline only");
});

test("decisions need an Idempotency-Key, a matching hash, and the owner (A12, A01)", async ({
  page,
  browser,
}, testInfo) => {
  await openTask(page, LAB);
  const headers = sameOriginHeaders(page);
  const tasks = await (await page.request.get("/api/v1/tasks?limit=100")).json();
  const taskId: string = tasks.data.items.find((t: { title: string }) => t.title === LAB).id;
  const created = await page.request.post("/api/v1/proposals", {
    headers,
    data: { action: "assignment.sources", taskId },
  });
  expect(created.status()).toBe(201);
  const proposal = (await created.json()).data;
  expect(proposal.policy).toMatchObject({ mode: "outline_only", constraint: "no_final_answers" });
  const retired = await page.request.post("/api/v1/proposals", {
    headers,
    data: { action: "assignment.explain", taskId },
  });
  expect(retired.status()).toBe(422);

  const url = `/api/v1/proposals/${proposal.id}/decision`;
  const noKey = await page.request.post(url, {
    headers,
    data: { decision: "approve", expectedHash: proposal.payloadHash },
  });
  expect(noKey.status()).toBe(422);
  const key = `e2e-${Date.now()}-key`;
  const tampered = await page.request.post(url, {
    headers: { ...headers, "idempotency-key": `${key}-x` },
    data: { decision: "approve", expectedHash: "f".repeat(64) },
  });
  expect(tampered.status()).toBe(409);

  const approve = () =>
    page.request.post(url, {
      headers: { ...headers, "idempotency-key": key },
      data: { decision: "approve", expectedHash: proposal.payloadHash },
    });
  const first = await approve();
  expect(first.status()).toBe(202);
  const replay = await approve();
  expect(replay.status()).toBe(202);
  expect((await replay.json()).data.executionId).toBe((await first.json()).data.executionId);
  const changed = await page.request.post(url, {
    headers: { ...headers, "idempotency-key": key },
    data: { decision: "reject", expectedHash: proposal.payloadHash },
  });
  expect(changed.status()).toBe(409);
  expect((await changed.json()).error.code).toBe("idempotency_key_reused");

  const ctx = await browser.newContext({
    storageState: BOB_STATE,
    baseURL: testInfo.project.use.baseURL,
  });
  const bob = await ctx.newPage();
  await bob.goto("/settings");
  expect((await bob.request.get(`/api/v1/proposals/${proposal.id}`)).status()).toBe(404);
  const bobDecides = await bob.request.post(url, {
    headers: { ...sameOriginHeaders(bob), "idempotency-key": `${key}-bob` },
    data: { decision: "reject", expectedHash: proposal.payloadHash },
  });
  expect(bobDecides.status()).toBe(404);
  const cross = await page.request.post(url, {
    headers: {
      "content-type": "application/json",
      origin: "https://evil.example",
      "idempotency-key": `${key}-csrf`,
    },
    data: { decision: "reject", expectedHash: proposal.payloadHash },
  });
  expect(cross.status()).toBe(403);
  await ctx.close();
});

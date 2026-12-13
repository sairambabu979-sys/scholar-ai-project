/**
 * Canvas with the owner's personal access token, against the fake Canvas HTTP API
 * (plan v2 S06–S09). Proves: GET only, the token goes only to the configured origin and is
 * never stored, logged or put in a URL, a rejected token is reported honestly, and Tasks and
 * manual details keep working regardless.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { connectCanvasWithToken, disconnectIntegrationWithRevocation } from "@scholar/services";
import { createLogger } from "@scholar/security";
import { MALICIOUS_PAGE_TEXT, MOCK_CANVAS_ORIGIN } from "@scholar/testing";
import { runCanvasSync } from "../../apps/worker/src/handlers/canvas-sync.ts";
import { createUser, resetDatabase, silentLogger, testDb } from "../support/db-helpers.ts";
import { liveCanvas, SYNTHETIC_CANVAS_TOKEN } from "../support/canvas-fixtures.ts";

const db = testDb();
afterAll(() => db.$disconnect());
beforeEach(() => resetDatabase(db));

async function connected(h = liveCanvas(db)) {
  const user = await createUser(db, `l${Math.random()}@scholar.example`);
  const r = await connectCanvasWithToken(h.deps, { userId: user.id });
  if (!r.ok) throw new Error(`connect failed: ${r.reason}`);
  return { h, user, r };
}

const syncDeps = (h: ReturnType<typeof liveCanvas>, logger = silentLogger) => ({
  db,
  clock: h.clock,
  logger,
  clientFor: h.clientFor,
});

/** Every row of every application table, as text, that contains `needle`. */
async function rowsContaining(needle: string): Promise<string[]> {
  const tables = await db.$queryRaw<Array<{ table_name: string }>>`
    SELECT table_name FROM information_schema.tables
    WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`;
  const hits: string[] = [];
  for (const { table_name } of tables) {
    const rows = await db.$queryRawUnsafe<Array<{ n: bigint }>>(
      `SELECT count(*) AS n FROM "${table_name}" t WHERE t::text LIKE $1`,
      `%${needle}%`,
    );
    if (Number(rows[0]?.n ?? 0) > 0) hits.push(table_name);
  }
  return hits;
}

describe("Canvas with a personal access token (fake Canvas)", () => {
  it("verifies the token by reading the owner's profile and stores no credential", async () => {
    const { h, user, r } = await connected();
    expect(h.fake.calls.map((c) => [c.method, new URL(c.url).pathname])).toEqual([
      ["GET", "/api/v1/users/self"],
    ]);
    const integration = await db.integration.findUniqueOrThrow({ where: { id: r.integrationId } });
    expect(integration).toMatchObject({
      provider: "canvas",
      mode: "live",
      status: "active",
      baseUrl: MOCK_CANVAS_ORIGIN,
      externalAccountId: "canvas:4242",
      config: { auth: "personal_token" },
    });
    expect(await db.tokenEnvelope.count({ where: { userId: user.id } })).toBe(0);
    const job = await db.job.findUniqueOrThrow({ where: { id: r.jobId } });
    expect(job.kind).toBe("canvas.sync");
    expect(await rowsContaining(SYNTHETIC_CANVAS_TOKEN)).toEqual([]);
  });

  it("reports a rejected token and creates nothing (S09)", async () => {
    const h = liveCanvas(db);
    h.fake.rejectToken = true;
    const user = await createUser(db, "reject@scholar.example");
    const r = await connectCanvasWithToken(h.deps, { userId: user.id });
    expect(r).toEqual({ ok: false, reason: "token_rejected" });
    expect(await db.integration.count({ where: { userId: user.id } })).toBe(0);
    expect(h.fake.calls).toHaveLength(1);
  });

  it("syncs courses, assignments, pages and test dates using GET only (S06)", async () => {
    const { h, user, r } = await connected();
    const lines: string[] = [];
    const logger = createLogger({}, "debug", (line) => lines.push(line));
    const summary = await runCanvasSync(syncDeps(h, logger), {
      userId: user.id,
      integrationId: r.integrationId,
      trigger: "initial",
    });
    expect(summary.status).toBe("succeeded");
    expect(await db.course.count({ where: { userId: user.id, available: true } })).toBe(4);
    expect(await db.assignment.count({ where: { userId: user.id } })).toBeGreaterThan(0);

    const pages = await db.coursePage.findMany({
      where: { userId: user.id },
      orderBy: { title: "asc" },
    });
    expect(pages.map((p) => p.title)).toEqual([
      "Argument structure (synthetic)",
      "Eigenvalues (synthetic)",
      "Lab safety notes (synthetic)",
      "Unit 3: Enzymes (synthetic)",
      "Unit 4: Cellular respiration (synthetic)",
    ]);
    const safety = pages.find((p) => p.slug === "lab-safety-notes")!;
    expect(safety.bodyText).toContain(MALICIOUS_PAGE_TEXT); // stored as inert content
    expect(safety.bodyText).not.toContain("<script");
    expect(safety.bodyText).not.toContain("alert(1)");

    const events = await db.calendarItem.findMany({
      where: { userId: user.id },
      orderBy: { startAt: "asc" },
    });
    expect(events.map((e) => e.title)).toEqual([
      "ENG 102 Peer review workshop",
      "BIO 110 Unit 4 Test",
      "MATH 221 Midterm Exam",
    ]);

    // Every request was a GET to the configured origin with redirects refused, the token only
    // in the Authorization header, never in a URL.
    expect(h.fake.calls.length).toBeGreaterThan(5);
    for (const c of h.fake.calls) {
      expect(c.method).toBe("GET");
      expect(new URL(c.url).origin).toBe(MOCK_CANVAS_ORIGIN);
      expect(c.redirect).toBe("error");
      expect(c.url).not.toContain(SYNTHETIC_CANVAS_TOKEN);
      expect(c.authorization).toBe(`Bearer ${SYNTHETIC_CANVAS_TOKEN}`);
    }
    // S08: the token is in no log line and no database row.
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.join("\n")).not.toContain(SYNTHETIC_CANVAS_TOKEN);
    expect(await rowsContaining(SYNTHETIC_CANVAS_TOKEN)).toEqual([]);
  });

  it("refuses a foreign pagination link before sending the token there (S07)", async () => {
    const { h, user, r } = await connected();
    h.fake.foreignNextLink = true;
    await expect(
      runCanvasSync(syncDeps(h), {
        userId: user.id,
        integrationId: r.integrationId,
        trigger: "manual",
      }),
    ).rejects.toMatchObject({ code: "canvas_foreign_url_refused" });
    expect(h.fake.calls.every((c) => new URL(c.url).origin === MOCK_CANVAS_ORIGIN)).toBe(true);
    expect(await db.course.count({ where: { userId: user.id } })).toBe(0);
  });

  it("refuses a redirect instead of following it", async () => {
    const { h, user, r } = await connected();
    h.fake.redirectApi = true;
    await expect(
      runCanvasSync(syncDeps(h), {
        userId: user.id,
        integrationId: r.integrationId,
        trigger: "manual",
      }),
    ).rejects.toMatchObject({ kind: "fatal" });
  });

  it("records honest gaps: ignored page bodies and ignored submission includes", async () => {
    const { h, user, r } = await connected();
    h.fake.ignorePageBodies = true;
    h.fake.ignoreSubmissionInclude = true;
    await runCanvasSync(syncDeps(h), {
      userId: user.id,
      integrationId: r.integrationId,
      trigger: "initial",
    });
    const page = await db.coursePage.findFirstOrThrow({ where: { userId: user.id } });
    expect(page.bodyText).toBeNull();
    const snap = await db.submissionSnapshot.findFirstOrThrow({ where: { userId: user.id } });
    expect(snap.status).toBe("unavailable");
  });

  it("a token rejected mid-sync marks the connection for reconnect without retrying (S09)", async () => {
    const { h, user, r } = await connected();
    h.fake.rejectToken = true;
    const before = h.fake.calls.length;
    await expect(
      runCanvasSync(syncDeps(h), {
        userId: user.id,
        integrationId: r.integrationId,
        trigger: "manual",
      }),
    ).rejects.toMatchObject({ kind: "auth" });
    expect(h.fake.calls.length - before).toBe(1);
    expect(
      await db.integration.findUniqueOrThrow({ where: { id: r.integrationId } }),
    ).toMatchObject({
      status: "needs_reconnect",
      lastErrorCode: "canvas_token_rejected",
    });
  });

  it("never uses the token against an integration recorded for another origin", async () => {
    const { h, user, r } = await connected();
    await db.integration.update({
      where: { id: r.integrationId },
      data: { baseUrl: "https://other-school.example" },
    });
    const before = h.fake.calls.length;
    await expect(
      runCanvasSync(syncDeps(h), {
        userId: user.id,
        integrationId: r.integrationId,
        trigger: "manual",
      }),
    ).rejects.toMatchObject({ code: "canvas_origin_mismatch" });
    expect(h.fake.calls.length).toBe(before);
  });

  it("disconnect stops using the token and says the owner must delete it in Canvas", async () => {
    const { h, user, r } = await connected();
    const before = h.fake.calls.length;
    const out = await disconnectIntegrationWithRevocation(
      {
        db,
        keyring: null,
        fetchFor: () => {
          throw new Error("no network call expected");
        },
        clock: h.clock,
      },
      { userId: user.id, integrationId: r.integrationId, deleteCachedData: false },
    );
    expect(out?.revocation).toBe("token_kept_by_owner");
    expect(h.fake.calls.length).toBe(before);
    expect(
      (await db.integration.findUniqueOrThrow({ where: { id: r.integrationId } })).status,
    ).toBe("disconnected");
  });
});

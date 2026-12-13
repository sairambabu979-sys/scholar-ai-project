import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { getProfile, updatePreferences } from "@scholar/db";
import { resetDatabase, testDb } from "../support/db-helpers.ts";

const db = testDb();

describe("new users have no assumed timezone", () => {
  beforeEach(() => resetDatabase(db));
  afterAll(() => db.$disconnect());

  it("stores null (not UTC) for a user created without a timezone", async () => {
    const user = await db.user.create({ data: { email: "new@example.test", name: "New" } });
    expect(user.timezone).toBeNull();
    const profile = await getProfile(db, user.id);
    // UTC is only a display fallback; the web app sees it has not been chosen yet.
    expect(profile?.timezone).toBe("UTC");
    expect(profile?.timezoneSaved).toBe(false);
  });

  it("reports the zone as saved once the browser zone is stored", async () => {
    const user = await db.user.create({ data: { email: "ny@example.test", name: "NY" } });
    await updatePreferences(db, user.id, { timezone: "America/New_York" });
    const profile = await getProfile(db, user.id);
    expect(profile?.timezone).toBe("America/New_York");
    expect(profile?.timezoneSaved).toBe(true);
  });
});

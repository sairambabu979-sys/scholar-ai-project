import { afterEach, describe, expect, it, vi } from "vitest";
import { dueInWords, testDay } from "../../apps/web/src/lib/when.ts";

afterEach(() => vi.unstubAllEnvs());

describe("dueInWords", () => {
  it.each([
    ["2026-03-10", "Due today"],
    ["2026-03-11", "Due tomorrow"],
    ["2026-03-12", "Due in 2 days"],
    ["2026-03-09", "Overdue by 1 day"],
    ["2026-02-28", "Overdue by 10 days"],
  ])("%s", (due, words) => {
    expect(dueInWords("2026-03-10", due)).toBe(words);
  });
});

describe("testDay", () => {
  it.each([
    ["America/New_York", "2026-03-10"],
    ["Asia/Tokyo", "2026-03-11"],
  ])("uses the day on a %s clock for an exact time", (clock, day) => {
    vi.stubEnv("TZ", clock);
    expect(testDay({ kind: "instant", at: "2026-03-11T02:00:00.000Z" })).toBe(day);
  });

  it("keeps a plain date as it is, and has none for an unknown one", () => {
    expect(testDay({ kind: "date", date: "2026-03-10" })).toBe("2026-03-10");
    expect(testDay({ kind: "unknown" })).toBeNull();
  });
});

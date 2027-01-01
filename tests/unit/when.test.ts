import { describe, expect, it } from "vitest";
import { dueInWords, testDay } from "../../apps/web/src/lib/when.ts";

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
  it("uses the student's day for an exact time", () => {
    const date = { kind: "instant", at: "2026-03-11T02:00:00.000Z" } as const;
    expect(testDay(date, "America/New_York")).toBe("2026-03-10");
    expect(testDay(date, "Asia/Tokyo")).toBe("2026-03-11");
  });

  it("keeps a plain date as it is, and has none for an unknown one", () => {
    expect(testDay({ kind: "date", date: "2026-03-10" }, "Asia/Tokyo")).toBe("2026-03-10");
    expect(testDay({ kind: "unknown" }, "Asia/Tokyo")).toBeNull();
  });
});

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  addDays,
  dateOnlyToDbDate,
  dbDateToDateOnly,
  formatDateOnly,
  isValidDateOnly,
  localDate,
  parseGoogleDueDate,
} from "@scholar/domain";

afterEach(() => vi.unstubAllEnvs());

describe("Google Tasks date-only due values (A04)", () => {
  it("extracts the calendar date without shifting it", () => {
    expect(parseGoogleDueDate("2026-11-05T00:00:00.000Z")).toBe("2026-11-05");
    expect(parseGoogleDueDate("2026-11-05T00:00:00Z")).toBe("2026-11-05");
  });

  it.each(["America/New_York", "Asia/Tokyo"])("displays November 5 on a %s clock", (clock) => {
    vi.stubEnv("TZ", clock);
    const due = parseGoogleDueDate("2026-11-05T00:00:00.000Z");
    expect(formatDateOnly(due)).toBe("Thu, Nov 5, 2026");
    // Round trip through the SQL `date` representation is lossless.
    expect(dbDateToDateOnly(dateOnlyToDbDate(due))).toBe("2026-11-05");
  });

  it("ignores any time/offset part instead of converting it", () => {
    // Even a non-midnight value keeps its literal date part.
    expect(parseGoogleDueDate("2026-11-05T23:30:00-05:00")).toBe("2026-11-05");
  });

  it("rejects malformed or impossible dates", () => {
    expect(() => parseGoogleDueDate("2026-11-05")).toThrow();
    expect(() => parseGoogleDueDate("not a date")).toThrow();
    expect(() => parseGoogleDueDate("2026-02-30T00:00:00.000Z")).toThrow();
    expect(isValidDateOnly("2026-13-01")).toBe(false);
  });
});

describe("today, by the computer's clock", () => {
  it.each([
    ["America/New_York", "2026-11-04"],
    ["Asia/Tokyo", "2026-11-05"],
    ["UTC", "2026-11-05"],
  ])("at one instant on a %s clock", (clock, day) => {
    vi.stubEnv("TZ", clock);
    expect(localDate(new Date("2026-11-05T02:00:00.000Z"))).toBe(day);
  });

  it("handles DST transitions by calendar arithmetic", () => {
    expect(addDays("2026-11-01", 1)).toBe("2026-11-02"); // US DST ends Nov 1, 2026
    expect(addDays("2026-03-08", 1)).toBe("2026-03-09");
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
  });
});

import { afterEach, describe, expect, it, vi } from "vitest";
import { effectiveDeadline } from "@scholar/domain";

afterEach(() => vi.unstubAllEnvs());

describe("effective deadline precedence with provenance (A09)", () => {
  const canvas = new Date("2026-11-10T04:59:00Z"); // Nov 9, 23:59 in New York

  it("override > Canvas instant > Google date, and reports disagreements", () => {
    expect(effectiveDeadline({ googleDueDate: "2026-11-09" })).toMatchObject({
      source: "google",
      date: "2026-11-09",
      instant: null,
    });
    const c = effectiveDeadline({ canvasDueAt: canvas, googleDueDate: "2026-11-08" })!;
    expect(c).toMatchObject({ source: "canvas", date: "2026-11-09" });
    expect(c.conflicts).toEqual([{ source: "google", date: "2026-11-08" }]);
    const m = effectiveDeadline({
      manualDueDate: "2026-11-12",
      canvasDueAt: canvas,
      googleDueDate: "2026-11-09",
    })!;
    expect(m.source).toBe("manual");
    expect(m.conflicts.map((x) => x.source)).toEqual(["canvas", "google"]);
  });

  it.each([
    ["America/New_York", "2026-11-09"],
    ["Asia/Tokyo", "2026-11-10"],
  ])("places a Canvas instant on the local date of a %s clock", (clock, date) => {
    vi.stubEnv("TZ", clock);
    expect(effectiveDeadline({ canvasDueAt: canvas })!.date).toBe(date);
  });

  it("returns null when no source has a date", () => {
    expect(effectiveDeadline({})).toBeNull();
  });
});

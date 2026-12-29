import { describe, expect, it } from "vitest";
import {
  EMPTY_AVAILABILITY,
  computeStudySchedule,
  instantToTimeZoneInput,
  looksLikeTest,
  parseAvailability,
  sessionFocuses,
  timeZoneInputToInstant,
  zonedTimeToInstant,
  type WeeklyAvailability,
} from "@scholar/domain";

const NY = "America/New_York";
const every = (start: string, end: string): WeeklyAvailability => ({
  mon: [{ start, end }],
  tue: [{ start, end }],
  wed: [{ start, end }],
  thu: [{ start, end }],
  fri: [{ start, end }],
  sat: [{ start, end }],
  sun: [{ start, end }],
});
const localHm = (d: Date, tz: string) =>
  new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit" }).format(d);
const localDate = (d: Date, tz: string) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(d);

describe("local time → instant (DST-aware)", () => {
  it("converts ordinary local times with the right offset on each side of a DST change", () => {
    expect(zonedTimeToInstant("2026-03-07", 18 * 60, NY).toISOString()).toBe(
      "2026-03-07T23:00:00.000Z",
    );
    expect(zonedTimeToInstant("2026-03-09", 18 * 60, NY).toISOString()).toBe(
      "2026-03-09T22:00:00.000Z",
    );
    expect(zonedTimeToInstant("2026-07-01", 0, "Asia/Tokyo").toISOString()).toBe(
      "2026-06-30T15:00:00.000Z",
    );
  });

  it("moves a nonexistent time forward and takes the first of a repeated time", () => {
    // 02:30 does not exist on 2026-03-08 in New York: it becomes 03:30 EDT.
    expect(zonedTimeToInstant("2026-03-08", 150, NY).toISOString()).toBe(
      "2026-03-08T07:30:00.000Z",
    );
    // 01:30 happens twice on 2026-11-01: the first (EDT) is used.
    expect(zonedTimeToInstant("2026-11-01", 90, NY).toISOString()).toBe("2026-11-01T05:30:00.000Z");
  });

  it("round-trips <input type=datetime-local> strings in the student's timezone", () => {
    expect(instantToTimeZoneInput(new Date("2026-03-09T22:00:00.000Z"), NY)).toBe(
      "2026-03-09T18:00",
    );
    expect(instantToTimeZoneInput(new Date("2026-11-10T15:00:00.000Z"), "Asia/Tokyo")).toBe(
      "2026-11-11T00:00",
    );
    expect(timeZoneInputToInstant("2026-03-07T18:00", NY)?.toISOString()).toBe(
      "2026-03-07T23:00:00.000Z",
    );
    expect(timeZoneInputToInstant("2026-03-09T18:00", NY)?.toISOString()).toBe(
      "2026-03-09T22:00:00.000Z",
    );
    expect(timeZoneInputToInstant("2026-03-08T02:30", NY)?.toISOString()).toBe(
      "2026-03-08T07:30:00.000Z",
    );
    for (const bad of ["", "2026-02-30T10:00", "2026-03-10T25:00", "not-a-date"]) {
      expect(timeZoneInputToInstant(bad, NY)).toBeNull();
    }
  });
});

describe("study schedule", () => {
  const now = new Date("2026-03-05T15:00:00Z"); // Thu 10:00 EST

  it("never reaches the test, keeps local times across the DST change (S19, S20)", () => {
    const test = { kind: "instant" as const, at: new Date("2026-03-10T14:00:00Z") }; // Tue 10:00
    const r = computeStudySchedule({
      now,
      timeZone: NY,
      availability: every("18:00", "20:00"),
      test,
      topics: ["Enzymes", "Respiration"],
    });
    expect(r.status).toBe("scheduled");
    if (r.status !== "scheduled") return;
    expect(r.blocks).toHaveLength(5);
    for (const b of r.blocks) {
      expect(b.endsAt.getTime()).toBeLessThanOrEqual(test.at.getTime());
      expect(b.startsAt.getTime()).toBeGreaterThanOrEqual(now.getTime());
      expect(["18:00", "18:50"]).toContain(localHm(b.startsAt, NY));
    }
    // Before DST the 18:00 blocks are 23:00Z; after it they are 22:00Z.
    const utcHours = new Set(r.blocks.map((b) => b.startsAt.getUTCHours()));
    expect(utcHours.has(22) || utcHours.has(23)).toBe(true);
    // The last session is the practice quiz, as close to the test as possible (Mon 18:50).
    const last = r.blocks.at(-1)!;
    expect(last.focus).toBe("Practice quiz and review mistakes");
    expect(localDate(last.startsAt, NY)).toBe("2026-03-09");
    expect(r.blocks[0]!.focus).toBe("Learn: Enzymes");
  });

  it("with only a date known, schedules nothing on the test day itself", () => {
    const r = computeStudySchedule({
      now,
      timeZone: NY,
      availability: every("06:00", "08:00"),
      test: { kind: "date", date: "2026-03-10" },
      topics: [],
    });
    expect(r.status).toBe("scheduled");
    expect(r.limit?.toISOString()).toBe("2026-03-10T04:00:00.000Z"); // midnight EDT
    for (const b of r.blocks) expect(localDate(b.startsAt, NY) < "2026-03-10").toBe(true);
  });

  it("an unknown date is unscheduled; no availability or no time is said, not invented", () => {
    const base = { now, timeZone: NY, topics: ["A"] };
    expect(
      computeStudySchedule({
        ...base,
        availability: every("18:00", "20:00"),
        test: { kind: "unknown" },
      }),
    ).toMatchObject({ status: "unscheduled", blocks: [] });
    expect(
      computeStudySchedule({
        ...base,
        availability: EMPTY_AVAILABILITY,
        test: { kind: "date", date: "2026-03-12" },
      }),
    ).toMatchObject({ status: "no_time", blocks: [], note: expect.stringContaining("not set") });
    // Only Saturdays free, test on Friday the 6th: no time before it.
    expect(
      computeStudySchedule({
        ...base,
        availability: { ...EMPTY_AVAILABILITY, sat: [{ start: "09:00", end: "12:00" }] },
        test: { kind: "instant", at: new Date("2026-03-06T15:00:00Z") },
      }),
    ).toMatchObject({ status: "no_time", note: expect.stringContaining("before the test") });
    expect(
      computeStudySchedule({
        ...base,
        availability: every("18:00", "20:00"),
        test: { kind: "instant", at: new Date("2026-03-01T15:00:00Z") },
      }),
    ).toMatchObject({ status: "no_time", note: expect.stringContaining("passed") });
  });

  it("does not schedule time that has already passed today", () => {
    const evening = new Date("2026-03-05T23:30:00Z"); // 18:30 EST, inside today's window
    const r = computeStudySchedule({
      now: evening,
      timeZone: NY,
      availability: every("18:00", "20:00"),
      test: { kind: "instant", at: new Date("2026-03-06T23:59:00Z") },
      topics: [],
    });
    if (r.status !== "scheduled") throw new Error(r.status);
    for (const b of r.blocks)
      expect(b.startsAt.getTime()).toBeGreaterThanOrEqual(evening.getTime());
  });

  it("holds its rules for many random cases across timezones (property check)", () => {
    let seed = 42;
    const rand = () => (seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648) / 2_147_483_648;
    const zones = [NY, "Europe/London", "Asia/Tokyo", "Australia/Sydney", "Asia/Kolkata"];
    let scheduled = 0;
    for (let i = 0; i < 300; i++) {
      const tz = zones[i % zones.length]!;
      const start = Math.floor(rand() * 22) * 60;
      const len = 30 + Math.floor(rand() * 180);
      const end = Math.min(start + len, 23 * 60 + 59);
      const hm = (m: number) =>
        `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
      const now = new Date(
        Date.UTC(2026, 0, 1) + Math.floor(rand() * 360) * 86_400_000 + rand() * 86_400_000,
      );
      const testAt = new Date(now.getTime() + rand() * 20 * 86_400_000);
      const r = computeStudySchedule({
        now,
        timeZone: tz,
        availability: every(hm(start), hm(end)),
        test:
          rand() < 0.5
            ? { kind: "instant", at: testAt }
            : { kind: "date", date: localDate(testAt, tz) },
        topics: ["x", "y", "z"].slice(0, 1 + Math.floor(rand() * 3)),
      });
      if (r.status !== "scheduled") continue;
      scheduled++;
      let prevEnd = 0;
      for (const b of r.blocks) {
        expect(b.endsAt.getTime()).toBeLessThanOrEqual(r.limit.getTime());
        expect(b.startsAt.getTime()).toBeGreaterThanOrEqual(now.getTime());
        expect(b.endsAt.getTime()).toBeGreaterThan(b.startsAt.getTime());
        expect(b.startsAt.getTime()).toBeGreaterThanOrEqual(prevEnd);
        prevEnd = b.endsAt.getTime();
      }
    }
    // The check is only meaningful if most random cases produced a schedule.
    expect(scheduled).toBeGreaterThan(150);
  });

  it("plans learning first and the practice quiz last, whatever fits", () => {
    expect(sessionFocuses(["A", "B"], 5)).toEqual([
      "Learn: A",
      "Learn: B",
      "Review with flashcards: A",
      "Review with flashcards: B",
      "Practice quiz and review mistakes",
    ]);
    expect(sessionFocuses(["A", "B"], 2)).toEqual([
      "Learn: A",
      "Practice quiz and review mistakes",
    ]);
    expect(sessionFocuses([], 1)).toEqual(["Practice quiz and review mistakes"]);
  });
});

describe("availability and test detection", () => {
  it("validates weekly availability", () => {
    expect(parseAvailability(null)).toMatchObject({ ok: true });
    expect(parseAvailability({ mon: [{ start: "18:00", end: "20:00" }] })).toMatchObject({
      ok: true,
    });
    for (const bad of [
      { funday: [] },
      { mon: [{ start: "6pm", end: "20:00" }] },
      { mon: [{ start: "20:00", end: "18:00" }] },
      {
        mon: [
          { start: "18:00", end: "20:00" },
          { start: "19:00", end: "21:00" },
        ],
      },
      { mon: Array(5).fill({ start: "08:00", end: "09:00" }) },
      [],
    ])
      expect(parseAvailability(bad).ok).toBe(false);
  });

  it("suggests tests by word, not by substring", () => {
    for (const t of [
      "BIO 110 Unit 4 Test",
      "Quiz 4 prep",
      "MATH 221 — Midterm exam review",
      "Exams week",
    ])
      expect(looksLikeTest(t)).toBe(true);
    for (const t of ["Contest entry", "Latest news", "Peer review workshop", "Quizzical essay"])
      expect(looksLikeTest(t)).toBe(false);
  });
});

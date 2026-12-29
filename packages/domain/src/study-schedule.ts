/**
 * Test prep, deterministic parts (plan v2 §4.5): weekly availability, test detection, and the
 * study schedule. The model never schedules anything.
 *
 * Rules the schedule cannot break:
 *  - no block ends after the schedule limit: the test's start time, or — when only the date is
 *    known — the start of the test day in the owner's timezone;
 *  - no block starts before "now";
 *  - an unknown test date gives an unscheduled plan, and no available time gives an empty
 *    schedule with a reason, never invented time;
 *  - local times are converted with the owner's timezone on each date, so DST changes move
 *    blocks correctly (a nonexistent local time moves forward; a repeated one takes the first).
 */
import { addDays, isValidDateOnly, todayInTimeZone, type DateOnly } from "./dates.ts";

export const WEEKDAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;
export type Weekday = (typeof WEEKDAYS)[number];

export interface TimeWindow {
  /** "HH:MM", 24-hour, local time. */
  start: string;
  end: string;
}

export type WeeklyAvailability = Record<Weekday, TimeWindow[]>;

export const EMPTY_AVAILABILITY: WeeklyAvailability = {
  mon: [],
  tue: [],
  wed: [],
  thu: [],
  fri: [],
  sat: [],
  sun: [],
};

export const MAX_WINDOWS_PER_DAY = 4;
const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/;

export const minutesOf = (hhmm: string) => {
  const m = HHMM.exec(hhmm);
  if (!m) throw new Error(`invalid time ${hhmm}`);
  return Number(m[1]) * 60 + Number(m[2]);
};

/** Validate stored or submitted availability; returns problems in plain words. */
export function parseAvailability(
  value: unknown,
): { ok: true; availability: WeeklyAvailability } | { ok: false; problems: string[] } {
  if (value === null || value === undefined) return { ok: true, availability: EMPTY_AVAILABILITY };
  if (typeof value !== "object" || Array.isArray(value))
    return { ok: false, problems: ["Availability must be an object keyed by weekday."] };
  const problems: string[] = [];
  const out: WeeklyAvailability = { ...EMPTY_AVAILABILITY };
  for (const key of Object.keys(value)) {
    if (!(WEEKDAYS as readonly string[]).includes(key)) problems.push(`Unknown weekday "${key}".`);
  }
  for (const day of WEEKDAYS) {
    const raw = (value as Record<string, unknown>)[day];
    if (raw === undefined) continue;
    if (!Array.isArray(raw)) {
      problems.push(`${day}: expected a list of time windows.`);
      continue;
    }
    if (raw.length > MAX_WINDOWS_PER_DAY)
      problems.push(`${day}: at most ${MAX_WINDOWS_PER_DAY} windows.`);
    const windows: TimeWindow[] = [];
    for (const w of raw) {
      const o = (w ?? {}) as { start?: unknown; end?: unknown };
      if (
        typeof o.start !== "string" ||
        typeof o.end !== "string" ||
        !HHMM.test(o.start) ||
        !HHMM.test(o.end)
      ) {
        problems.push(`${day}: times must be HH:MM (24-hour).`);
        continue;
      }
      if (minutesOf(o.end) <= minutesOf(o.start)) {
        problems.push(`${day}: ${o.start}–${o.end} must end after it starts (same day).`);
        continue;
      }
      windows.push({ start: o.start, end: o.end });
    }
    windows.sort((a, b) => minutesOf(a.start) - minutesOf(b.start));
    for (let i = 1; i < windows.length; i++)
      if (minutesOf(windows[i]!.start) < minutesOf(windows[i - 1]!.end))
        problems.push(`${day}: windows overlap.`);
    out[day] = windows;
  }
  return problems.length ? { ok: false, problems } : { ok: true, availability: out };
}

export const hasAvailability = (a: WeeklyAvailability) => WEEKDAYS.some((d) => a[d].length > 0);

// ---------------------------------------------------------------------------------------
// Timezone arithmetic
// ---------------------------------------------------------------------------------------

const formatters = new Map<string, Intl.DateTimeFormat>();
function formatterFor(tz: string) {
  let f = formatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    formatters.set(tz, f);
  }
  return f;
}

/** Offset of `tz` from UTC at an instant, in milliseconds (local = utc + offset). */
export function timeZoneOffsetMs(instant: Date, tz: string): number {
  const parts = formatterFor(tz).formatToParts(instant);
  const get = (t: string) => Number(parts.find((p) => p.type === t)!.value);
  const asUtc = Date.UTC(
    get("year"),
    get("month") - 1,
    get("day"),
    get("hour"),
    get("minute"),
    get("second"),
  );
  return asUtc - Math.floor(instant.getTime() / 1000) * 1000;
}

/**
 * The instant at which the local wall-clock time `date` + `minutes` occurs in `tz`. A time that
 * does not exist (spring-forward gap) moves forward by the gap; a time that occurs twice
 * (fall-back overlap) takes the earlier instant.
 */
export function zonedTimeToInstant(date: DateOnly, minutes: number, tz: string): Date {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  const naive = Date.UTC(y, m - 1, d, Math.floor(minutes / 60), minutes % 60);
  const before = timeZoneOffsetMs(new Date(naive - 12 * 3_600_000), tz);
  const after = timeZoneOffsetMs(new Date(naive + 12 * 3_600_000), tz);
  const valid = [naive - before, naive - after].filter(
    (t) => timeZoneOffsetMs(new Date(t), tz) === naive - t,
  );
  if (valid.length > 0) return new Date(Math.min(...valid));
  return new Date(naive - before); // in a gap: the same wall time read with the old offset
}

const DATETIME_LOCAL = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})(?::\d{2})?$/;

/** Format an instant as `YYYY-MM-DDTHH:mm` for `<input type="datetime-local">` in `tz`. */
export function instantToTimeZoneInput(instant: Date, tz: string): string {
  const parts = formatterFor(tz).formatToParts(instant);
  const get = (t: string) => parts.find((p) => p.type === t)!.value;
  return `${get("year")}-${get("month")}-${get("day")}T${get("hour")}:${get("minute")}`;
}

/**
 * Parse a `<input type="datetime-local">` value (`YYYY-MM-DDTHH:mm`) in `tz` into a UTC
 * instant, using the same DST rules as `zonedTimeToInstant`. Returns null when invalid.
 */
export function timeZoneInputToInstant(value: string, tz: string): Date | null {
  const m = DATETIME_LOCAL.exec(value.trim());
  if (!m) return null;
  const date = m[1]!;
  if (!isValidDateOnly(date)) return null;
  const hour = Number(m[2]);
  const minute = Number(m[3]);
  if (hour > 23 || minute > 59) return null;
  return zonedTimeToInstant(date, hour * 60 + minute, tz);
}

const WEEKDAY_OF_UTC_DAY: Weekday[] = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"].map(
  (d) => d as Weekday,
);
export function weekdayOf(date: DateOnly): Weekday {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return WEEKDAY_OF_UTC_DAY[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]!;
}

// ---------------------------------------------------------------------------------------
// Test detection (a suggestion only; the owner confirms)
// ---------------------------------------------------------------------------------------

/** Words that suggest a test: test, exam, quiz, midterm (and plurals). */
export const TEST_WORDS = /\b(?:tests?|exams?|quiz(?:zes)?|midterms?)\b/i;
export const looksLikeTest = (title: string) => TEST_WORDS.test(title);

export type TestDate =
  { kind: "instant"; at: Date } | { kind: "date"; date: DateOnly } | { kind: "unknown" };

/** The instant no study block may reach. Date-only tests: the start of that day, locally. */
export function scheduleLimitFor(test: TestDate, tz: string): Date | null {
  if (test.kind === "instant") return test.at;
  if (test.kind === "date") return zonedTimeToInstant(test.date, 0, tz);
  return null;
}

// ---------------------------------------------------------------------------------------
// Schedule
// ---------------------------------------------------------------------------------------

export interface StudyBlock {
  startsAt: Date;
  endsAt: Date;
  focus: string;
}

export type ScheduleResult =
  | { status: "unscheduled"; blocks: []; limit: null; note: string }
  | { status: "no_time"; blocks: []; limit: Date; note: string }
  | { status: "scheduled"; blocks: StudyBlock[]; limit: Date; note: string | null };

export interface ScheduleInput {
  now: Date;
  timeZone: string;
  availability: WeeklyAvailability;
  test: TestDate;
  topics: string[];
  blockMinutes?: number;
  /** Shortest useful block; shorter leftovers are not scheduled. */
  minBlockMinutes?: number;
  maxSessions?: number;
}

export const DEFAULT_BLOCK_MINUTES = 50;
export const MAX_SESSIONS = 30;
/** Never look further ahead than this when listing available blocks. */
export const MAX_HORIZON_DAYS = 180;

/** Every available block between now and the limit, in time order. */
export function availableBlocks(input: {
  now: Date;
  timeZone: string;
  availability: WeeklyAvailability;
  limit: Date;
  blockMinutes: number;
  minBlockMinutes: number;
}): Array<{ startsAt: Date; endsAt: Date }> {
  const out: Array<{ startsAt: Date; endsAt: Date }> = [];
  const today = todayInTimeZone(input.now, input.timeZone);
  for (let i = 0; i <= MAX_HORIZON_DAYS; i++) {
    const day = addDays(today, i);
    if (zonedTimeToInstant(day, 0, input.timeZone).getTime() >= input.limit.getTime()) break;
    for (const w of input.availability[weekdayOf(day)]) {
      let start = zonedTimeToInstant(day, minutesOf(w.start), input.timeZone).getTime();
      const windowEnd = Math.min(
        zonedTimeToInstant(day, minutesOf(w.end), input.timeZone).getTime(),
        input.limit.getTime(),
      );
      start = Math.max(start, Math.ceil(input.now.getTime() / 300_000) * 300_000);
      while (start < windowEnd) {
        const end = Math.min(start + input.blockMinutes * 60_000, windowEnd);
        if (end - start >= input.minBlockMinutes * 60_000)
          out.push({ startsAt: new Date(start), endsAt: new Date(end) });
        start = end;
      }
    }
  }
  return out;
}

/** What each session is for: learn each topic, review each, then the practice quiz. */
export function sessionFocuses(topics: string[], count: number): string[] {
  const t = topics.length ? topics : ["the course material"];
  const plan = [
    ...t.map((x) => `Learn: ${x}`),
    ...t.map((x) => `Review with flashcards: ${x}`),
    "Practice quiz and review mistakes",
  ];
  if (count >= plan.length)
    return [...plan, ...Array(count - plan.length).fill("Mixed review")].slice(0, count);
  if (count === 1) return ["Practice quiz and review mistakes"];
  // Not enough sessions: keep learning first and the practice quiz last.
  return [...plan.slice(0, count - 1), "Practice quiz and review mistakes"];
}

export function computeStudySchedule(input: ScheduleInput): ScheduleResult {
  const limit = scheduleLimitFor(input.test, input.timeZone);
  if (!limit)
    return {
      status: "unscheduled",
      blocks: [],
      limit: null,
      note: "No test date yet. Add the date to get a study schedule.",
    };
  if (limit.getTime() <= input.now.getTime())
    return { status: "no_time", blocks: [], limit, note: "The test date has already passed." };
  if (!hasAvailability(input.availability))
    return {
      status: "no_time",
      blocks: [],
      limit,
      note: "You have not set your weekly study availability (Settings).",
    };
  const blockMinutes = input.blockMinutes ?? DEFAULT_BLOCK_MINUTES;
  const all = availableBlocks({
    now: input.now,
    timeZone: input.timeZone,
    availability: input.availability,
    limit,
    blockMinutes,
    minBlockMinutes: input.minBlockMinutes ?? 25,
  });
  if (all.length === 0)
    return {
      status: "no_time",
      blocks: [],
      limit,
      note: "None of your available study time falls before the test.",
    };
  const wanted = Math.min(
    input.maxSessions ?? MAX_SESSIONS,
    Math.max(3, input.topics.length * 2 + 1),
  );
  let chosen: Array<{ startsAt: Date; endsAt: Date }>;
  if (all.length <= wanted) chosen = all;
  else {
    // Spread sessions evenly over the available blocks; the last one is closest to the test.
    chosen = Array.from(
      { length: wanted },
      (_, i) => all[Math.round(((all.length - 1) * (i + 1)) / wanted)]!,
    );
    chosen = [...new Map(chosen.map((b) => [b.startsAt.getTime(), b])).values()];
  }
  const focuses = sessionFocuses(input.topics, chosen.length);
  const blocks = chosen.map((b, i) => ({ ...b, focus: focuses[i]! }));
  return {
    status: "scheduled",
    blocks,
    limit,
    note:
      chosen.length < wanted
        ? `Only ${chosen.length} of ${wanted} planned sessions fit in your available time before the test.`
        : null,
  };
}

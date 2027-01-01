import { daysBetween, todayInTimeZone, type DateOnly } from "@scholar/domain";
import type { TestDateJson } from "@scholar/services";

/** How far off a deadline is, in words: "Overdue by 2 days", "Due tomorrow", "Due in 6 days". */
export function dueInWords(today: DateOnly, due: DateOnly): string {
  const days = daysBetween(today, due);
  if (days === 0) return "Due today";
  if (days === 1) return "Due tomorrow";
  if (days < 0) return `Overdue by ${-days} day${days === -1 ? "" : "s"}`;
  return `Due in ${days} days`;
}

/** The calendar day a test falls on for the student, or null when its date is not known. */
export function testDay(date: TestDateJson, timeZone: string): DateOnly | null {
  if (date.kind === "instant") return todayInTimeZone(new Date(date.at), timeZone);
  return date.kind === "date" ? date.date : null;
}

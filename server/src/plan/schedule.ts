import { zonedParts, zonedToUtc } from "../analytics/time.js";
import { dayIn } from "./ideas.js";

/** When Post automation runs: one hour on one weekday, in the Page's time zone. Needs no database. */
export interface Schedule {
  /** 0 is Sunday. */
  weekday: number;
  hour: number;
}

/** The latest time the schedule came round, at or before `now`. */
export function lastDue(s: Schedule, now: Date, tz: string): Date {
  const p = zonedParts(now, tz);
  const back = (p.weekday - s.weekday + 7) % 7;
  const at = zonedToUtc(p.year, p.month, p.day - back, s.hour, tz);
  return at <= now ? at : zonedToUtc(p.year, p.month, p.day - back - 7, s.hour, tz);
}
/** It came round after it was switched on, resumed or changed, and after its last run. */
export const isDue = (s: Schedule, since: (Date | null)[], now: Date, tz: string) => {
  const at = lastDue(s, now, tz);
  return since.every((t) => !t || t < at);
};
/** The week a run plans: seven days from tomorrow. */
export function weekAfter(now: Date, tz: string) {
  const p = zonedParts(now, tz);
  return dayIn(zonedToUtc(p.year, p.month, p.day + 1, 12, tz), tz);
}

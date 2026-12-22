/** Calendar days in the browser's own time zone, like every other time in the app. Weeks start on Sunday. */
const pad = (n: number) => String(n).padStart(2, "0");
export const dayKey = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
export const startOfWeek = (d: Date) => addDays(d, -d.getDay());
export const startOfMonth = (d: Date) => new Date(d.getFullYear(), d.getMonth(), 1);
/** The same day in another month, kept inside it: 31 January becomes 28 February. */
export const addMonths = (d: Date, n: number) => {
  const last = new Date(d.getFullYear(), d.getMonth() + n + 1, 0).getDate();
  return new Date(d.getFullYear(), d.getMonth() + n, Math.min(d.getDate(), last));
};
export const daysFrom = (start: Date, n: number) => Array.from({ length: n }, (_, i) => addDays(start, i));
/** Whole weeks covering the month. */
export function monthGrid(d: Date) {
  const first = startOfWeek(startOfMonth(d));
  const last = new Date(d.getFullYear(), d.getMonth() + 1, 0);
  const n = Math.round((Date.UTC(last.getFullYear(), last.getMonth(), last.getDate()) - Date.UTC(first.getFullYear(), first.getMonth(), first.getDate())) / 86_400_000) + 1;
  return daysFrom(first, Math.ceil(n / 7) * 7);
}
/** `YYYY-MM-DD` from the address bar; null when it isn't a real date. */
export function parseDay(s: unknown): Date | null {
  const m = typeof s === "string" ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(s) : null;
  if (!m) return null;
  const d = new Date(+m[1]!, +m[2]! - 1, +m[3]!);
  return dayKey(d) === s ? d : null;
}
/** That day, at the time of day `at` has. */
export const sameTimeOn = (day: Date, at: string) => {
  const t = new Date(at);
  return new Date(day.getFullYear(), day.getMonth(), day.getDate(), t.getHours(), t.getMinutes(), t.getSeconds());
};
export const clock = (iso: string) => new Date(iso).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });

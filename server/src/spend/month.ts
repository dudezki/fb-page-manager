/** Pure helpers for AI spend: months in the workspace time zone, the budget level and the month-end pace. */

export const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

/** "2026-12" and the day of the month for `now` in `tz`. */
export function monthAndDay(now: Date, tz: string): { month: string; day: number } {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)!.value;
  return { month: `${get("year")}-${get("month")}`, day: Number(get("day")) };
}

export function daysIn(month: string): number {
  const [y, m] = month.split("-").map(Number) as [number, number];
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

export type BudgetLevel = "none" | "ok" | "warn" | "over";

/** `none` when no budget is set (0). `warn` from warnPct, `over` once the budget is reached. */
export function budgetLevel(spentUsd: number, budgetUsd: number, warnPct: number): BudgetLevel {
  if (budgetUsd <= 0) return "none";
  if (spentUsd >= budgetUsd) return "over";
  return spentUsd >= (budgetUsd * warnPct) / 100 ? "warn" : "ok";
}

/** Where the month ends at the pace so far; null for a past month or before anything is spent. */
export function paceUsd(spentUsd: number, month: string, today: { month: string; day: number }): number | null {
  if (month !== today.month || spentUsd <= 0) return null;
  return Math.round((spentUsd / today.day) * daysIn(month) * 100) / 100;
}

/** Share of the total, as a whole percent that never shows 0% for a real amount. */
export function sharePct(part: number, total: number): number {
  if (total <= 0 || part <= 0) return 0;
  return Math.max(1, Math.round((part / total) * 100));
}

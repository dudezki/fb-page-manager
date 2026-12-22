/** How far ahead Facebook takes a scheduled post: more than 10 minutes, up to 30 days. Both ends keep some slack. */
export const MIN_LEAD_MS = 11 * 60_000;
export const MAX_AHEAD_MS = 29 * 24 * 3600_000;

/** Why this time can't be scheduled, or null when it can. */
export function scheduleTimeProblem(at: Date, now = Date.now()): string | null {
  const ahead = at.getTime() - now;
  if (!Number.isFinite(ahead)) return "Pick a date and time.";
  if (ahead < MIN_LEAD_MS) return "Schedule at least 11 minutes from now (Facebook needs more than 10).";
  if (ahead > MAX_AHEAD_MS) return "Pick a time within the next 29 days (Facebook holds posts for up to 30).";
  return null;
}

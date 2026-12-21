/** Short, human times for the Inbox. */

const DAY = 86_400_000;
const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();

/** List column: "now", "5m", "3h", "Yesterday", "Mon", "Dec 18". */
export function listTime(iso: string, now = new Date()): string {
  const t = new Date(iso);
  const s = (now.getTime() - t.getTime()) / 1000;
  if (s < 60) return "now";
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  const days = Math.round((startOfDay(now) - startOfDay(t)) / DAY);
  if (days === 0) return `${Math.floor(s / 3600)}h`;
  if (days === 1) return "Yesterday";
  if (days < 7) return t.toLocaleDateString(undefined, { weekday: "short" });
  return t.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

/** Day separators in a chat: "Today", "Yesterday", "Dec 18". */
export function dayLabel(iso: string, now = new Date()): string {
  const days = Math.round((startOfDay(now) - startOfDay(new Date(iso))) / DAY);
  if (days === 0) return "Today";
  if (days === 1) return "Yesterday";
  return new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric", year: days > 300 ? "numeric" : undefined });
}

export const clock = (iso: string) => new Date(iso).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });

/** "Dec 18, 9:02 pm" */
export const stamp = (iso: string) => new Date(iso).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

export const shortDate = (iso: string) => new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" });

/** "21 h left", "40 min left" */
export function windowLeft(ms: number): string {
  const min = Math.floor(ms / 60_000);
  return min >= 60 ? `${Math.floor(min / 60)} h left` : `${Math.max(1, min)} min left`;
}

/** The first words of a post, for "on “Greatful Wakeup”". */
export function postTitle(message: string | null | undefined, words = 4): string {
  const line = (message ?? "").split("\n")[0]!.trim();
  if (!line) return "a post";
  const w = line.split(/\s+/);
  return w.length > words ? `${w.slice(0, words).join(" ")}…` : line;
}

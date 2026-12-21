/**
 * Pure helpers for Page data: every figure shown or given to the AI is computed here from stored data, never guessed.
 * No database or network access, so these are unit-tested directly.
 */

export const LIMITS = { bio: 255, persona: 2000, audience: 300, why: 240, title: 90, description: 1500 } as const;
export type Field = "bio" | "persona" | "audience";
export const FIELDS: Field[] = ["bio", "persona", "audience"];

export interface DayValue {
  day: string;
  value: number;
}

/** The latest follower count and how it moved over the 28 days before it (null when there is no earlier reading). */
export function followerTrend(series: DayValue[]): { value: number; asOf: string; change28: number | null } | null {
  if (!series.length) return null;
  const sorted = [...series].sort((a, b) => a.day.localeCompare(b.day));
  const last = sorted.at(-1)!;
  const cutoff = new Date(Date.parse(`${last.day}T00:00:00Z`) - 28 * 86_400_000).toISOString().slice(0, 10);
  // The reading closest to 28 days earlier, on or after the cutoff, so the change covers at most 28 days.
  const base = sorted.find((d) => d.day >= cutoff && d.day < last.day);
  return { value: last.value, asOf: last.day, change28: base ? last.value - base.value : null };
}

/** Engagements as a share of reach over the same days. Null when either total is missing or reach is zero. */
export function engagementRate(engagements: number | null, reach: number | null): number | null {
  if (engagements === null || reach === null || reach <= 0) return null;
  return engagements / reach;
}

export interface SlotFact {
  when: string;
  posts: number;
  liftVsMedian: number | null;
}

/** "Fri 18–21h" → "Fri 6–9 pm". Unknown shapes come back unchanged. */
export function friendlySlot(when: string): string {
  const m = /^(\w{3}) (\d{1,2})–(\d{1,2})h$/.exec(when);
  if (!m) return when;
  const h = (n: number) => {
    const x = n % 24;
    return { n: x % 12 === 0 ? 12 : x % 12, pm: x >= 12 };
  };
  const a = h(+m[2]!);
  const b = h(+m[3]!);
  return a.pm === b.pm ? `${m[1]} ${a.n}–${b.n} ${b.pm ? "pm" : "am"}` : `${m[1]} ${a.n} ${a.pm ? "pm" : "am"}–${b.n} ${b.pm ? "pm" : "am"}`;
}

/** The one-line posting rhythm, or null when there is too little history to say anything. */
export function rhythmLine(facts: { postCount: number; postsPerWeek: number; bestSlots: SlotFact[] }, minPosts: number): string | null {
  if (facts.postCount < minPosts) return null;
  const perWeek = Math.round(facts.postsPerWeek * 10) / 10;
  const top = facts.bestSlots.filter((s) => s.liftVsMedian !== null && s.liftVsMedian > 1).slice(0, 2);
  const cadence = `${perWeek} ${perWeek === 1 ? "post" : "posts"} a week`;
  if (!top.length) return `${cadence}. No time of day stands out yet.`;
  const names = top.map((s) => friendlySlot(s.when)).join(" and ");
  const lifts = top.map((s) => `${s.liftVsMedian!.toFixed(1)}×`).join(" and ");
  return `${cadence}. ${names} ${top.length > 1 ? "get" : "gets"} ${lifts} your median views.`;
}

export interface PostForShare {
  engagements: number | null;
}

/**
 * Each pillar's share of engagement across the numbered posts the AI assigned to it. Posts the AI did not assign,
 * or listed twice, count once at most. Null when no post has engagement data.
 */
export function pillarShares(pillars: { name: string; postNumbers: number[] }[], posts: PostForShare[]): (number | null)[] {
  const total = posts.reduce((a, p) => a + (p.engagements ?? 0), 0);
  if (total <= 0) return pillars.map(() => null);
  const claimed = new Set<number>();
  return pillars.map((pl) => {
    let sum = 0;
    let any = false;
    for (const n of new Set(pl.postNumbers)) {
      const p = posts[n - 1];
      if (!p || claimed.has(n)) continue;
      claimed.add(n);
      if (p.engagements !== null) {
        sum += p.engagements;
        any = true;
      }
    }
    return any ? sum / total : null;
  });
}

/** A proposed text worth showing: trimmed, within the field limit, and different from what is there now. */
export function cleanProposal(field: Field, current: string, proposed: string): string | null {
  const text = proposed.trim().slice(0, LIMITS[field]).trim();
  if (!text) return null;
  const norm = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();
  return norm(text) === norm(current) ? null : text;
}

/** Keeps a value only when it is one of the allowed options (case-insensitive); returns the canonical option. */
export function oneOf(value: string | null | undefined, options: string[]): string | null {
  if (!value) return null;
  const v = value.trim().toLowerCase();
  return options.find((o) => o.toLowerCase() === v) ?? null;
}

export interface RankedPost {
  title: string | null;
  caption: string | null;
  format: string;
  views: number | null;
  engagements: number | null;
  permalink: string | null;
  thumbnail_url: string | null;
}

/** The three best posts: by engagements, then views. Posts without either are left out. */
export function bestPosts<T extends RankedPost>(posts: T[], count = 3): T[] {
  return posts
    .filter((p) => p.engagements !== null || p.views !== null)
    .sort((a, b) => (b.engagements ?? -1) - (a.engagements ?? -1) || (b.views ?? -1) - (a.views ?? -1))
    .slice(0, count);
}

/** A post's name for a list: its title, else the first line of its caption. */
export const postName = (p: { title: string | null; caption: string | null }) =>
  (p.title?.trim() || (p.caption ?? "").split("\n")[0]!.trim() || "Untitled post").slice(0, 80);

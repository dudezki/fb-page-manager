import { one, q } from "../db.js";
import { currentWorkspace } from "../workspace.js";
import { zonedParts, zonedToUtc } from "./time.js";
import { MAX_AHEAD_MS } from "../facebook/scheduleWindow.js";

export const MIN_POSTS_FOR_STRATEGY = 10;
const DAY = 86_400_000;
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export interface PostRow {
  id: string;
  format: "reel" | "video";
  title: string | null;
  caption: string | null;
  published_at: string;
  duration_sec: number | null;
  permalink: string | null;
  thumbnail_url: string | null;
  views: number | null;
  engagements: number | null;
  avg_watch_sec: number | null;
}

export async function postsFor(pageId: string, sinceDays = 90): Promise<PostRow[]> {
  const rows = await q<Record<string, unknown>>(
    "SELECT * FROM posts WHERE page_id = $1 AND published_at >= now() - make_interval(days => $2) ORDER BY published_at DESC",
    [pageId, sinceDays],
  );
  return rows.map((r) => ({ ...(r as unknown as PostRow), published_at: (r.published_at as Date).toISOString() }));
}

async function dailySeries(pageId: string, metric: string, fromDaysAgo: number, toDaysAgo: number) {
  return q<{ day: string; value: number }>(
    `SELECT to_char(day, 'YYYY-MM-DD') AS day, value FROM page_daily
     WHERE page_id = $1 AND metric = $2 AND day >= current_date - $3::int AND day < current_date - $4::int ORDER BY day`,
    [pageId, metric, fromDaysAgo, toDaysAgo],
  );
}

async function total(pageId: string, metric: string, fromDaysAgo: number, toDaysAgo: number) {
  const rows = await dailySeries(pageId, metric, fromDaysAgo, toDaysAgo);
  return rows.length ? rows.reduce((a, r) => a + r.value, 0) : null;
}

const median = (xs: number[]) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};

export const BLOCKS = [
  { label: "6–9", start: 6 },
  { label: "9–12", start: 9 },
  { label: "12–15", start: 12 },
  { label: "15–18", start: 15 },
  { label: "18–21", start: 18 },
  { label: "21–24", start: 21 },
];
const blockIndex = (hour: number) => (hour < 6 ? -1 : Math.min(5, Math.floor((hour - 6) / 3)));

export function heatmap(posts: PostRow[], tz: string) {
  const cells = WEEKDAYS.map(() => BLOCKS.map(() => ({ sum: 0, n: 0 })));
  const withViews = posts.filter((p) => p.views !== null);
  const med = median(withViews.map((p) => p.views!)) ?? 0;
  for (const p of withViews) {
    const z = zonedParts(new Date(p.published_at), tz);
    const b = blockIndex(z.hour);
    if (b < 0) continue;
    const cell = cells[z.weekday]![b]!;
    cell.sum += p.views!;
    cell.n++;
  }
  return {
    weekdays: WEEKDAYS,
    blocks: BLOCKS.map((b) => b.label),
    median: med,
    timezone: tz,
    cells: cells.map((row) => row.map((c) => ({ posts: c.n, avgViews: c.n ? c.sum / c.n : null, lift: c.n && med ? c.sum / c.n / med : null }))),
  };
}

export async function dashboard(pageId: string, tz: string) {
  const metric = async (key: string) => {
    const c = await total(pageId, key, 28, -1);
    const p = await total(pageId, key, 56, 28);
    return { value: c, previous: p, change: c !== null && p ? (c - p) / p : null };
  };
  const follower = await one<{ day: string; value: number }>(
    "SELECT to_char(day, 'YYYY-MM-DD') AS day, value FROM page_daily WHERE page_id = $1 AND metric = 'followers' ORDER BY day DESC LIMIT 1",
    [pageId],
  );
  const [newFollows, reach, views, engagements] = await Promise.all([metric("new_follows"), metric("reach"), metric("views"), metric("engagements")]);
  const posts = await postsFor(pageId);
  const now = Date.now();
  const recent = posts.filter((p) => Date.parse(p.published_at) >= now - 28 * DAY);
  const withViews = posts.filter((p) => p.views !== null);

  let seriesMetric = "reach";
  let series = await dailySeries(pageId, "reach", 28, -1);
  if (!series.length) {
    seriesMetric = "views";
    series = await dailySeries(pageId, "views", 28, -1);
  }
  const top = [...withViews]
    .filter((p) => Date.parse(p.published_at) >= now - 60 * DAY)
    .sort((a, b) => b.views! - a.views!)
    .slice(0, 5);
  const latest = [...posts].sort((a, b) => Date.parse(b.published_at) - Date.parse(a.published_at)).slice(0, 5);

  return {
    followers: follower ? { value: follower.value, asOf: follower.day, newFollows } : null,
    reach,
    views,
    engagements,
    postsLast28: recent.length,
    series: { metric: seriesMetric, points: series },
    heatmap: heatmap(posts, tz),
    topPosts: top,
    latestPosts: latest,
    postCount: posts.length,
    postsWithInsights: withViews.length,
  };
}

/** Compact, verifiable facts for the strategy model. Every number is computed, not guessed. */
export async function strategyFacts(pageId: string, tz: string) {
  const posts = (await postsFor(pageId)).filter((p) => p.views !== null);
  const med = median(posts.map((p) => p.views!)) ?? 0;
  const groupStats = (label: string, list: PostRow[]) => ({
    group: label,
    posts: list.length,
    medianViews: median(list.map((p) => p.views!)),
    medianEngagements: median(list.filter((p) => p.engagements !== null).map((p) => p.engagements!)),
    medianAvgWatchSec: median(list.filter((p) => p.avg_watch_sec !== null).map((p) => p.avg_watch_sec!)),
  });
  const byFormat = (["reel", "video"] as const)
    .map((f) =>
      groupStats(
        f,
        posts.filter((p) => p.format === f),
      ),
    )
    .filter((g) => g.posts);
  const lengthBuckets = [
    { label: "under 30 s", test: (s: number) => s < 30 },
    { label: "30–60 s", test: (s: number) => s >= 30 && s < 60 },
    { label: "60–90 s", test: (s: number) => s >= 60 && s <= 90 },
    { label: "over 90 s", test: (s: number) => s > 90 },
  ];
  const byLength = lengthBuckets
    .map((b) =>
      groupStats(
        b.label,
        posts.filter((p) => p.duration_sec !== null && b.test(p.duration_sec)),
      ),
    )
    .filter((g) => g.posts);
  const hm = heatmap(posts, tz);
  const slots = hm.cells
    .flatMap((row, d) => row.map((c, b) => ({ when: `${hm.weekdays[d]} ${hm.blocks[b]}h`, posts: c.posts, liftVsMedian: c.lift })))
    .filter((s) => s.posts >= 2)
    .sort((a, b) => (b.liftVsMedian ?? 0) - (a.liftVsMedian ?? 0));
  const sorted = [...posts].sort((a, b) => b.views! - a.views!);
  const asExample = (p: PostRow) => ({
    title: p.title,
    format: p.format,
    publishedAt: p.published_at,
    views: p.views,
    engagements: p.engagements,
    lengthSec: p.duration_sec,
    firstLine: (p.caption ?? "").split("\n")[0]!.slice(0, 140),
    hashtags: (p.caption ?? "").match(/#[\p{L}\p{N}_]+/gu)?.slice(0, 6) ?? [],
  });
  const dates = posts.map((p) => p.published_at).sort();
  return {
    postCount: posts.length,
    period: { from: dates[0] ?? null, to: dates.at(-1) ?? null },
    medianViews: med,
    byFormat,
    byLength,
    bestSlots: slots.slice(0, 5),
    weakestSlots: slots.slice(-3).reverse(),
    topPosts: sorted.slice(0, 5).map(asExample),
    bottomPosts: sorted.slice(-3).map(asExample),
    postsPerWeek: posts.length / 13,
    timezone: tz,
  };
}

interface Candidate {
  at: Date;
  value: number;
  basis: "history" | "default";
  posts: number;
  lift: number | null;
  weekday: number;
  block: number;
}

/** Every open posting time on the `days` days from `start` (a day in `tz`), scored from the Page's history or, without enough of it, general defaults. */
async function openTimes(pageId: string | null, tz: string, start: Date, days: number) {
  const takenRows = await q<{ t: Date }>(
    `SELECT scheduled_for AS t FROM batches WHERE status IN ('scheduled','uploading') AND scheduled_for IS NOT NULL AND workspace_id = $2
     UNION ALL SELECT scheduled_for FROM photo_posts WHERE status = 'scheduled' AND page_id = $1`,
    [pageId, currentWorkspace()],
  );
  const taken = takenRows.map((r) => r.t.getTime());
  const posts = pageId ? (await postsFor(pageId)).filter((p) => p.views !== null) : [];
  const hm = heatmap(posts, tz);
  const fromHistory = posts.length >= MIN_POSTS_FOR_STRATEGY;
  const defaultScore = [0.7, 0.8, 1.0, 0.9, 1.3, 1.2];

  const first = zonedParts(start, tz);
  const earliest = Date.now() + 30 * 60_000;
  const candidates: Candidate[] = [];
  for (let off = 0; off < days; off++) {
    const base = new Date(Date.UTC(first.year, first.month - 1, first.day + off));
    for (let b = 0; b < BLOCKS.length; b++) {
      const at = zonedToUtc(base.getUTCFullYear(), base.getUTCMonth() + 1, base.getUTCDate(), BLOCKS[b]!.start + 1, tz);
      if (at.getTime() < earliest || taken.some((t) => Math.abs(t - at.getTime()) < 3600_000)) continue;
      const wd = zonedParts(at, tz).weekday;
      const c = hm.cells[wd]![b]!;
      const hist = fromHistory && c.posts >= 2 && c.lift !== null;
      const value = (hist ? c.lift! : defaultScore[b]! * (fromHistory ? 0.8 : 1)) - off * 0.02;
      candidates.push({ at, value, basis: hist ? "history" : "default", posts: c.posts, lift: hist ? c.lift : null, weekday: wd, block: b });
    }
  }
  return { candidates, fromHistory, postCount: posts.length };
}

/** The best open time on each day from `from` to `to` that can still be scheduled: one per day in `tz`. */
export const bestTimes = async (pageId: string, tz: string, from: Date, to: Date) => (await scoredTimes(pageId, tz, from, to)).map((t) => t.at.toISOString());

/** The same times with how good each is, for choosing between days. */
export async function scoredTimes(pageId: string, tz: string, from: Date, to: Date): Promise<{ at: Date; value: number }[]> {
  const start = Math.max(from.getTime(), Date.now());
  const end = Math.min(to.getTime(), Date.now() + MAX_AHEAD_MS);
  if (end <= start) return [];
  const { candidates } = await openTimes(pageId, tz, new Date(start), Math.ceil((end - start) / (24 * 3600_000)) + 1);
  const days = new Map<string, Candidate>();
  for (const c of candidates) {
    if (c.at.getTime() >= end) continue;
    const p = zonedParts(c.at, tz);
    const day = `${p.year}-${p.month}-${p.day}`;
    if (c.value > (days.get(day)?.value ?? -Infinity)) days.set(day, c);
  }
  return [...days.values()].map(({ at, value }) => ({ at, value }));
}

/** Next open posting slots: the Page's best weekday/time blocks with enough history, otherwise labelled defaults. */
export async function suggestSlots(pageId: string | null, tz: string, count = 3) {
  const { candidates, fromHistory, postCount } = await openTimes(pageId, tz, new Date(), 8);
  candidates.sort((a, b) => b.value - a.value);
  const picked: Candidate[] = [];
  for (const c of candidates) {
    if (picked.some((p) => Math.abs(p.at.getTime() - c.at.getTime()) < 6 * 3600_000)) continue;
    picked.push(c);
    if (picked.length === count) break;
  }
  return {
    basis: fromHistory ? "history" : "default",
    postCount,
    timezone: tz,
    slots: picked.map((p) => ({
      at: p.at.toISOString(),
      basis: p.basis,
      reason:
        p.basis === "history"
          ? `${WEEKDAYS[p.weekday]} ${BLOCKS[p.block]!.label}h posts averaged ${p.lift!.toFixed(1)}× your median views (${p.posts} posts).`
          : "General default for entertainment Pages, not from your data yet.",
    })),
  };
}

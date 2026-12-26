import { q } from "../db.js";
import { GraphError, graphGet, graphList } from "./graph.js";
import { settleScheduled } from "../studio/photoPosts.js";
import { saveVideoViews, settleResults } from "./thumbnailResults.js";
import { getPage, getPageToken, PAGE_PICTURE_FIELD } from "./pages.js";
import { syncEarnings } from "./earnings.js";

/**
 * Page metrics that are current after Meta's Nov 2025 and Jun 2026 deprecations (checked Dec 2026).
 * Each is requested on its own so one retired metric cannot break the whole sync.
 */
const PAGE_METRICS: Record<string, string> = {
  reach: "page_total_media_view_unique",
  views: "page_media_view",
  engagements: "page_post_engagements",
  video_views: "page_video_views",
  new_follows: "page_daily_follows_unique",
};
const REEL_METRICS = ["blue_reels_play_count", "post_video_avg_time_watched", "post_video_likes_by_reaction_type", "post_video_social_actions"];
const VIDEO_METRICS = ["total_video_views", "total_video_avg_time_watched", "total_video_reactions_by_type_total", "total_video_stories_by_action_type"];

const DAYS = 90;
const MAX_POSTS = 120;

type InsightValue = number | Record<string, number>;
interface InsightResponse {
  data: { name: string; values: { value: InsightValue; end_time?: string }[] }[];
}

export const sum = (v: InsightValue | undefined): number | null =>
  v === undefined ? null : typeof v === "number" ? v : Object.values(v).reduce((a, n) => a + (Number(n) || 0), 0);
const ymd = (d: Date) => d.toISOString().slice(0, 10);
const fatal = (e: unknown) => e instanceof GraphError && (e.isTokenProblem || e.isRateLimit);
const msg = (e: unknown) => (e instanceof GraphError ? e.message : String(e));

async function syncPageDaily(pageId: string, token: string, problems: string[]) {
  const until = Date.now();
  const since = until - DAYS * 86_400_000;
  for (const [key, metric] of Object.entries(PAGE_METRICS)) {
    try {
      for (let from = since; from < until; from += 30 * 86_400_000) {
        const to = Math.min(from + 30 * 86_400_000, until);
        const res = await graphGet<InsightResponse>(`${pageId}/insights`, token, { metric, period: "day", since: ymd(new Date(from)), until: ymd(new Date(to)) });
        const rows = res.data.flatMap((s) =>
          s.values.filter((v) => v.end_time).map((v) => [ymd(new Date(Date.parse(v.end_time!) - 86_400_000)), sum(v.value) ?? 0] as const),
        );
        if (!rows.length) continue;
        await q(
          `INSERT INTO page_daily (page_id, day, metric, value)
           SELECT $1, d::date, $2, v FROM unnest($3::text[], $4::float8[]) AS t(d, v)
           ON CONFLICT (page_id, day, metric) DO UPDATE SET value = excluded.value`,
          [pageId, key, rows.map((r) => r[0]), rows.map((r) => r[1])],
        );
      }
    } catch (e) {
      if (fatal(e)) throw e;
      problems.push(`${metric}: ${msg(e)}`);
    }
  }
  try {
    const info = await graphGet<{ followers_count?: number }>(pageId, token, { fields: "followers_count" });
    if (typeof info.followers_count === "number") {
      await q(
        `INSERT INTO page_daily (page_id, day, metric, value) VALUES ($1, current_date, 'followers', $2)
         ON CONFLICT (page_id, day, metric) DO UPDATE SET value = excluded.value`,
        [pageId, info.followers_count],
      );
    }
  } catch (e) {
    problems.push(`followers_count: ${msg(e)}`);
  }
  // Refresh the Page's name (it can be renamed on Facebook) and picture (its link expires). Best effort: on failure the
  // stored ones stay and the sync isn't marked.
  try {
    const info = await graphGet<{ name?: string; picture?: { data?: { url?: string } } }>(pageId, token, { fields: `name,${PAGE_PICTURE_FIELD}` });
    await q("UPDATE pages SET name = COALESCE($2, name), picture_url = COALESCE($3, picture_url) WHERE id = $1", [pageId, info.name?.trim() || null, info.picture?.data?.url || null]);
  } catch (e) {
    if (fatal(e)) throw e;
  }
}

interface RemoteItem {
  id: string;
  title?: string;
  description?: string;
  created_time?: string;
  updated_time?: string;
  length?: number;
  permalink_url?: string;
  picture?: string;
}

export async function insightsFor(videoId: string, token: string, metrics: string[]) {
  const out: Record<string, InsightValue> = {};
  try {
    const res = await graphGet<InsightResponse>(`${videoId}/video_insights`, token, { metric: metrics.join(",") });
    for (const s of res.data) if (s.values[0]) out[s.name] = s.values[0].value;
    return out;
  } catch (e) {
    if (fatal(e)) throw e;
  }
  for (const m of metrics) {
    try {
      const res = await graphGet<InsightResponse>(`${videoId}/video_insights`, token, { metric: m });
      for (const s of res.data) if (s.values[0]) out[s.name] = s.values[0].value;
    } catch (e) {
      if (fatal(e)) throw e;
    }
  }
  return out;
}

const FIELDS = "id,title,description,created_time,length,permalink_url,picture";
const permalink = (p?: string) => (p ? (p.startsWith("http") ? p : `https://www.facebook.com${p}`) : null);

/** How many published movies missing from Facebook's lists are checked one by one per sync. */
const REMOVED_CHECKS_PER_SYNC = 25;

/**
 * Keeps "published" honest. A published movie that Facebook did not list this time is looked up on its
 * own; if Facebook says the video does not exist, the movie becomes "removed". A removed movie that
 * Facebook lists again goes back to "published". Runs only when the lists themselves loaded, so a
 * token or permission problem cannot mark everything removed.
 */
async function reconcileRemoved(pageId: string, token: string, startedAt: Date) {
  await q(
    `UPDATE batches SET status = 'published', updated_at = now()
     WHERE page_id = $1 AND status = 'removed' AND fb_video_id IN (SELECT id FROM posts WHERE page_id = $1 AND synced_at >= $2)`,
    [pageId, startedAt],
  );
  // Left alone for the first hour: Facebook lists a long movie only after it has processed it.
  const unlisted = await q<{ id: string; fb_video_id: string }>(
    `SELECT id, fb_video_id FROM batches
     WHERE page_id = $1 AND status = 'published' AND fb_video_id IS NOT NULL AND updated_at < now() - interval '1 hour'
       AND fb_video_id NOT IN (SELECT id FROM posts WHERE page_id = $1 AND synced_at >= $2)
     ORDER BY random() LIMIT $3`,
    [pageId, startedAt, REMOVED_CHECKS_PER_SYNC],
  );
  let removed = 0;
  for (const b of unlisted) {
    try {
      await graphGet<{ id: string }>(b.fb_video_id, token, { fields: "id" });
    } catch (e) {
      if (fatal(e)) throw e;
      if (!(e instanceof GraphError && e.isMissing)) continue;
      await q("UPDATE batches SET status = 'removed', updated_at = now() WHERE id = $1 AND status = 'published'", [b.id]);
      console.info(JSON.stringify({ event: "movie_removed_on_facebook", batch: b.id, videoId: b.fb_video_id, code: e.code, httpStatus: e.httpStatus }));
      removed++;
    }
  }
  return removed;
}

async function syncPosts(pageId: string, token: string, problems: string[]) {
  const startedAt = (await q<{ now: Date }>("SELECT now() AS now"))[0]!.now;
  let listsLoaded = true;
  const since = Math.floor((Date.now() - DAYS * 86_400_000) / 1000);
  const reels: RemoteItem[] = [];
  const videos: RemoteItem[] = [];
  try {
    reels.push(...(await graphList<RemoteItem>(`${pageId}/video_reels`, token, { since }, MAX_POSTS)));
  } catch (e) {
    if (fatal(e)) throw e;
    problems.push(`Reels list: ${msg(e)}`);
    listsLoaded = false;
  }
  try {
    videos.push(...(await graphList<RemoteItem>(`${pageId}/videos`, token, { since, fields: FIELDS }, MAX_POSTS)));
  } catch (e) {
    if (fatal(e)) throw e;
    problems.push(`Videos list: ${msg(e)}`);
    listsLoaded = false;
  }
  const reelIds = new Set(reels.map((r) => r.id));
  const items = [...reels.map((r) => ({ ...r, format: "reel" as const })), ...videos.filter((v) => !reelIds.has(v.id)).map((v) => ({ ...v, format: "video" as const }))];

  let missing = 0;
  for (const item of items) {
    let d: RemoteItem = item;
    if (item.format === "reel") {
      try {
        d = { ...item, ...(await graphGet<RemoteItem>(item.id, token, { fields: FIELDS })) };
      } catch (e) {
        if (fatal(e)) throw e;
      }
    }
    const m = await insightsFor(item.id, token, item.format === "reel" ? REEL_METRICS : VIDEO_METRICS);
    const has = Object.keys(m).length > 0;
    if (!has) missing++;
    const views = item.format === "reel" ? sum(m.blue_reels_play_count) : sum(m.total_video_views);
    const avgMs = item.format === "reel" ? sum(m.post_video_avg_time_watched) : sum(m.total_video_avg_time_watched);
    const engagements =
      item.format === "reel"
        ? (sum(m.post_video_likes_by_reaction_type) ?? 0) + (sum(m.post_video_social_actions) ?? 0)
        : (sum(m.total_video_reactions_by_type_total) ?? 0) + (sum(m.total_video_stories_by_action_type) ?? 0);
    await q(
      `INSERT INTO posts (id, page_id, format, title, caption, published_at, duration_sec, permalink, thumbnail_url, views, engagements, avg_watch_sec, synced_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12, now())
       ON CONFLICT (id) DO UPDATE SET title = excluded.title, caption = excluded.caption, published_at = excluded.published_at,
         duration_sec = COALESCE(excluded.duration_sec, posts.duration_sec), permalink = COALESCE(excluded.permalink, posts.permalink),
         thumbnail_url = COALESCE(excluded.thumbnail_url, posts.thumbnail_url), views = excluded.views,
         engagements = excluded.engagements, avg_watch_sec = excluded.avg_watch_sec, synced_at = now()
       WHERE posts.page_id = excluded.page_id`,
      [
        item.id,
        pageId,
        item.format,
        d.title ?? null,
        d.description ?? null,
        new Date(d.created_time ?? d.updated_time ?? Date.now()).toISOString(),
        d.length ?? null,
        permalink(d.permalink_url),
        d.picture ?? null,
        views,
        has ? engagements : null,
        avgMs === null ? null : avgMs / 1000,
      ],
    );
  }
  if (missing) problems.push(`${missing} post(s) returned no insights (too new, or the token lacks read_insights).`);

  // Scheduled batches become published once Facebook lists them and their time has passed.
  await q(
    `UPDATE batches SET status = 'published', updated_at = now()
     WHERE status = 'scheduled' AND fb_video_id IN (SELECT id FROM posts WHERE page_id = $1) AND scheduled_for <= now()`,
    [pageId],
  );
  try {
    await saveVideoViews(pageId, token, startedAt);
    await settleResults(pageId);
  } catch (e) {
    if (fatal(e)) throw e;
    problems.push(`Thumbnail results: ${msg(e)}`);
  }
  if (listsLoaded && items.length) await reconcileRemoved(pageId, token, startedAt);
  return items.length;
}

/** What one sync can do: the Page's posts and numbers, its earnings, or (by default, and for the daily job) both. */
export type SyncPart = "page" | "earnings";

export async function syncPage(pageId: string, part?: SyncPart) {
  const page = await getPage(pageId);
  const token = await getPageToken(pageId);
  if (!page || !token) throw new Error("This Page is not connected.");
  const problems: string[] = [];
  try {
    if (part === "earnings") {
      // On its own the earnings' trouble is the answer; it never replaces what the last full sync found.
      await syncEarnings(pageId, token, (line) => problems.push(line));
      return { posts: 0, problems };
    }
    await syncPageDaily(pageId, token, problems);
    const posts = await syncPosts(pageId, token, problems);
    await settleScheduled(pageId);
    if (!part) await syncEarnings(pageId, token, (line) => problems.push(line));
    await q("UPDATE pages SET last_synced_at = now(), sync_error = $2 WHERE id = $1", [pageId, problems.length ? problems.join("\n") : null]);
    return { posts, problems };
  } catch (e) {
    const message = e instanceof GraphError ? e.friendly : e instanceof Error ? e.message : String(e);
    await q("UPDATE pages SET sync_error = $2 WHERE id = $1", [pageId, message]);
    throw new Error(message);
  }
}

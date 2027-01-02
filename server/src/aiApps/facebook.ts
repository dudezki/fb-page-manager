import { one, q } from "../db.js";
import { GraphError, graphGet, graphPost, inspectToken } from "../facebook/graph.js";
import { insightsFor, sum } from "../facebook/insights.js";
import { getPageToken, type Page } from "../facebook/pages.js";
import { videoOnPage } from "../facebook/thumbnails.js";
import { timezoneFor } from "../pageSettings.js";
import { postInsight } from "../studio/postStats.js";
import type { Scope } from "./catalog.js";

/** What AI apps read from Facebook and from the numbers already synced. Every id is checked to belong to the Page first. */

export class AiToolError extends Error {}

/** One of the Page's videos. Stricter than the app's own lookup: a video that doesn't say whose it is, isn't taken. */
export async function pageVideo(pageId: string, videoId: string) {
  const v = await videoOnPage(pageId, videoId, await pageToken(pageId));
  if ((v as { from?: { id?: string } }).from?.id !== pageId) throw new AiToolError("There is no such video on this Page.");
  return v;
}

export async function pageToken(pageId: string): Promise<string> {
  const token = await getPageToken(pageId);
  if (!token) throw new AiToolError("This Page has no token. Connect it in Page Manager's Settings.");
  return token;
}

const link = (u?: string) => (u ? (u.startsWith("http") ? u : `https://www.facebook.com${u}`) : null);

interface RemotePost {
  id: string;
  message?: string;
  description?: string;
  created_time?: string;
  scheduled_publish_time?: number | string;
  permalink_url?: string;
  is_published?: boolean;
  from?: { id: string };
  attachments?: { data?: { media_type?: string; title?: string; target?: { id?: string } }[] };
  reactions?: { summary?: { total_count?: number } };
  comments?: { summary?: { total_count?: number } };
  shares?: { count?: number };
}
const COUNTS = "reactions.summary(total_count).limit(0),comments.summary(total_count).limit(0),shares";
const POST = `id,message,created_time,permalink_url,attachments{media_type,title,target},${COUNTS}`;

const toPost = (p: RemotePost) => {
  const a = p.attachments?.data?.[0];
  const counts = { reactions: p.reactions?.summary?.total_count ?? null, comments: p.comments?.summary?.total_count ?? null, shares: p.shares?.count ?? 0 };
  return {
    post_id: p.id,
    type: a?.media_type ?? "text",
    message: p.message ?? p.description ?? "",
    created_at: p.created_time ?? null,
    permalink: link(p.permalink_url),
    video_id: a?.media_type === "video" ? (a.target?.id ?? null) : null,
    ...counts,
  };
};
type Post = ReturnType<typeof toPost>;

export async function posts(pageId: string, status: "published" | "scheduled", limit: number, after?: string) {
  const token = await pageToken(pageId);
  if (status === "scheduled") {
    const r = await graphGet<{ data: RemotePost[]; paging?: { cursors?: { after?: string }; next?: string } }>(`${pageId}/scheduled_posts`, token, { fields: "id,message,scheduled_publish_time,permalink_url", limit, after });
    const at = (t: number | string | undefined) => (t === undefined ? null : new Date(/^\d+$/.test(String(t)) ? Number(t) * 1000 : String(t)).toISOString());
    return { posts: r.data.map((p) => ({ post_id: p.id, message: p.message ?? "", scheduled_for: at(p.scheduled_publish_time) })), next: r.paging?.next ? (r.paging.cursors?.after ?? null) : null };
  }
  const r = await graphGet<{ data: RemotePost[]; paging?: { cursors?: { after?: string }; next?: string } }>(`${pageId}/published_posts`, token, { fields: POST, limit, after });
  return { posts: r.data.map(toPost), next: r.paging?.next ? (r.paging.cursors?.after ?? null) : null };
}

/** A post or video of this Page. `video` tells which of the two an id without the Page in front turned out to be. */
export async function onPage(pageId: string, id: string): Promise<{ post: Post; video: boolean; published: boolean }> {
  const token = await pageToken(pageId);
  const video = !id.includes("_");
  let p: RemotePost;
  try {
    p = await graphGet<RemotePost>(id, token, { fields: video ? "id,description,created_time,permalink_url,from" : `${POST},from,is_published` });
  } catch (e) {
    if (e instanceof GraphError && e.isMissing) throw new AiToolError("Facebook has no such post. Use get_posts to find the right id.");
    throw e;
  }
  if (p.from?.id !== pageId) throw new AiToolError("That post isn't on this Page.");
  return { post: video ? { ...toPost(p), type: "video", video_id: p.id } : toPost(p), video, published: p.is_published !== false };
}

/**
 * A post or video of this Page that may still be waiting to go out. `scheduled` is only true when Facebook says in so many
 * words that it isn't published; anything else counts as up.
 */
export async function waitingOn(pageId: string, id: string): Promise<{ title: string; scheduled: boolean; scheduledFor: string | null; video: boolean }> {
  const token = await pageToken(pageId);
  const video = !id.includes("_");
  let p: RemotePost & { title?: string; published?: boolean };
  try {
    p = await graphGet(id, token, { fields: video ? "id,title,description,published,scheduled_publish_time,from" : "id,message,is_published,scheduled_publish_time,from" });
  } catch (e) {
    if (e instanceof GraphError && e.isMissing) throw new AiToolError("Facebook has no such post. Use get_posts with status scheduled to find the right id.");
    throw e;
  }
  if (p.from?.id !== pageId) throw new AiToolError("That post isn't on this Page.");
  const t = p.scheduled_publish_time;
  const at = t === undefined || t === null || t === "" ? null : new Date(/^\d+$/.test(String(t)) ? Number(t) * 1000 : String(t));
  return { title: p.title || p.message || p.description || "", scheduled: (video ? p.published : p.is_published) === false, scheduledFor: at && !Number.isNaN(at.getTime()) ? at.toISOString() : null, video };
}

export async function postInsights(pageId: string, id: string) {
  const { post, video } = await onPage(pageId, id);
  if (video) return reelInsights(pageId, id);
  const token = await pageToken(pageId);
  const [views, viewers] = await Promise.all([postInsight(id, token, "post_media_view"), postInsight(id, token, "post_total_media_view_unique")]);
  return { post_id: id, permalink: post.permalink, views, unique_viewers: viewers, reactions: post.reactions, comments: post.comments, shares: post.shares };
}

const REEL = ["blue_reels_play_count", "fb_reels_total_plays", "fb_reels_replay_count", "post_video_avg_time_watched", "post_video_view_time", "post_video_likes_by_reaction_type", "post_video_social_actions"];
const VIDEO = ["total_video_views", "total_video_avg_time_watched", "total_video_reactions_by_type_total"];
export async function reelInsights(pageId: string, videoId: string) {
  const token = await pageToken(pageId);
  const v = await pageVideo(pageId, videoId);
  // Facebook files many long videos as Reels, and each kind answers only to its own names, so both are asked.
  const m = await insightsFor(videoId, token, [...REEL, ...VIDEO]);
  const n = (...names: string[]) => names.map((x) => sum(m[x])).find((x) => x !== null) ?? null;
  const ms = n("post_video_avg_time_watched", "total_video_avg_time_watched");
  const total = n("post_video_view_time");
  return {
    video_id: videoId,
    permalink: link(v.permalink_url),
    length_seconds: v.length ?? null,
    plays: n("blue_reels_play_count", "total_video_views"),
    total_plays_with_replays: n("fb_reels_total_plays"),
    replays: n("fb_reels_replay_count"),
    average_watch_seconds: ms === null ? null : ms / 1000,
    total_watch_seconds: total === null ? null : total / 1000,
    reactions: n("post_video_likes_by_reaction_type", "total_video_reactions_by_type_total"),
    comments_and_shares: n("post_video_social_actions"),
  };
}

const REACTIONS = ["LIKE", "LOVE", "CARE", "HAHA", "WOW", "SAD", "ANGRY"] as const;
export async function reactions(pageId: string, id: string) {
  await onPage(pageId, id);
  const fields = REACTIONS.map((t) => `reactions.type(${t}).limit(0).summary(total_count).as(${t.toLowerCase()})`).join(",");
  const r = await graphGet<Record<string, { summary?: { total_count?: number } }>>(id, await pageToken(pageId), { fields });
  const by = Object.fromEntries(REACTIONS.map((t) => [t.toLowerCase(), r[t.toLowerCase()]?.summary?.total_count ?? 0]));
  return { post_id: id, total: Object.values(by).reduce((a, n) => a + n, 0), by_type: by };
}

interface RemoteComment {
  id: string;
  message?: string;
  from?: { id: string; name?: string };
  created_time?: string;
  is_hidden?: boolean;
  can_hide?: boolean;
  like_count?: number;
  comment_count?: number;
  permalink_url?: string;
}
export async function comments(pageId: string, id: string, limit: number, after?: string) {
  await onPage(pageId, id);
  const r = await graphGet<{ data: RemoteComment[]; paging?: { cursors?: { after?: string }; next?: string } }>(`${id}/comments`, await pageToken(pageId), {
    fields: "id,message,from,created_time,is_hidden,like_count,comment_count",
    order: "reverse_chronological",
    limit,
    after,
  });
  return {
    comments: r.data.map((c) => ({ comment_id: c.id, from: c.from?.name ?? null, by_page: c.from?.id === pageId, text: c.message ?? "", created_at: c.created_time ?? null, hidden: !!c.is_hidden, likes: c.like_count ?? 0, replies: c.comment_count ?? 0 })),
    next: r.paging?.next ? (r.paging.cursors?.after ?? null) : null,
  };
}

/** A comment under this Page's own posts: one the Inbox knows, or one Facebook lets this Page hide, which it allows nowhere else. */
export async function commentOnPage(pageId: string, id: string): Promise<{ text: string; from: string | null; itemId: string | null; threadId: string | null }> {
  const known = await one<{ id: string; thread_id: string }>("SELECT i.id, i.thread_id FROM inbox_items i JOIN inbox_threads t ON t.id = i.thread_id WHERE t.page_id = $1 AND t.kind = 'comment' AND i.fb_id = $2 LIMIT 1", [pageId, id]);
  let c: RemoteComment;
  try {
    c = await graphGet<RemoteComment>(id, await pageToken(pageId), { fields: "id,message,from,can_hide" });
  } catch (e) {
    if (e instanceof GraphError && e.isMissing) throw new AiToolError("Facebook has no such comment. Use get_comments to find the right id.");
    throw e;
  }
  if (!known && c.can_hide !== true) throw new AiToolError("That comment isn't on one of this Page's posts.");
  return { text: c.message ?? "", from: c.from?.name ?? null, itemId: known?.id ?? null, threadId: known?.thread_id ?? null };
}

// ---- The Page ------------------------------------------------------------------------------------

export const pageLine = (p: Page) => ({ page_id: p.id, name: p.name, followers: p.followers, connected: p.connected, needs_new_token: p.needsReconnect });

const NEEDED: Record<string, string> = {
  pages_show_list: "Find the Page",
  pages_read_engagement: "Read posts and Page details",
  pages_read_user_content: "Read comments",
  pages_manage_posts: "Publish, edit and delete posts",
  pages_manage_engagement: "Reply to and hide comments",
  read_insights: "Read numbers",
};
const FOR_MESSAGES = { pages_messaging: "Read and reply to messages" };
const FOR_BRANDING = { pages_manage_metadata: "Change the Page's cover, about text, description and website", business_management: "Change the Page's cover" };

const day = (s?: number) => (s ? new Date(s * 1000).toISOString() : null);

export async function tokenStatus(page: Page) {
  const token = await getPageToken(page.id);
  const base = { page_id: page.id, name: page.name, added_at: page.tokenAddedAt, last_synced_at: page.lastSyncedAt };
  if (!token) return { ...base, status: "missing", detail: "Connect this Page in Page Manager's Settings." };
  try {
    await graphGet(page.id, token, { fields: "id" });
    const t = await inspectToken(token);
    return { ...base, status: "working", expires_at: t ? (day(t.expires_at) ?? "never") : "unknown", data_access_expires_at: t ? day(t.data_access_expires_at) : "unknown" };
  } catch (e) {
    if (e instanceof GraphError && e.isTokenProblem) return { ...base, status: "rejected", detail: e.friendly };
    throw e;
  }
}

/** `scopes`: what the connection may do, which decides what the token needs. */
export async function permissions(pageId: string, scopes: Scope[]) {
  const t = await inspectToken(await pageToken(pageId));
  if (!t?.scopes) return { page_id: pageId, known: false, detail: "Facebook didn't say which permissions this token has. A refused request will name the missing one." };
  return { page_id: pageId, known: true, permissions: Object.entries({ ...NEEDED, ...(scopes.includes("messages:read") ? FOR_MESSAGES : {}), ...(scopes.includes("pages:manage") ? FOR_BRANDING : {}) }).map(([permission, needed_for]) => ({ permission, granted: t.scopes!.includes(permission), needed_for })) };
}

// ---- Numbers -------------------------------------------------------------------------------------

const DAILY = { reach: "reach", views: "views", engagements: "engagements", video_views: "video_views", new_follows: "new_followers" } as const;
/** Totals of the last `days` complete days, beside the same number of days before. From the daily sync. */
export async function totals(page: Page, days: number) {
  const rows = await q<{ metric: string; now: number | null; before: number | null }>(
    `SELECT metric, sum(value) FILTER (WHERE day >= current_date - $2::int)::float8 AS now, sum(value) FILTER (WHERE day < current_date - $2::int)::float8 AS before
     FROM page_daily WHERE page_id = $1 AND metric = ANY($3::text[]) AND day >= current_date - 2 * $2::int AND day < current_date GROUP BY metric`,
    [page.id, days, Object.keys(DAILY)],
  );
  const of = (m: string) => {
    const r = rows.find((x) => x.metric === m);
    return { value: r?.now ?? null, previous: r?.before ?? null, change_percent: r?.now != null && r.before ? Math.round(((r.now - r.before) / r.before) * 1000) / 10 : null };
  };
  return { days, followers: page.followers, synced_at: page.lastSyncedAt, ...Object.fromEntries(Object.entries(DAILY).map(([m, name]) => [name, of(m)])) };
}

export async function dailyInsights(page: Page, days: number) {
  const rows = await q<{ day: string; metric: keyof typeof DAILY; value: number }>(
    "SELECT to_char(day, 'YYYY-MM-DD') AS day, metric, value::float8 AS value FROM page_daily WHERE page_id = $1 AND metric = ANY($3::text[]) AND day >= current_date - $2::int AND day < current_date ORDER BY day",
    [page.id, days, Object.keys(DAILY)],
  );
  const by = new Map<string, Record<string, unknown>>();
  for (const r of rows) by.set(r.day, { ...(by.get(r.day) ?? { day: r.day }), [DAILY[r.metric]]: r.value });
  return { page_id: page.id, timezone: await timezoneFor(page.id), ...(await totals(page, days)), by_day: [...by.values()] };
}

const MAX_RANKED = 100;
export async function topContent(pageId: string, by: "engagement" | "views", days: number, limit: number) {
  if (by === "views") {
    const rows = await q<Record<string, unknown>>(
      `SELECT id AS video_id, format AS type, title, left(caption, 200) AS message, published_at AS created_at, permalink, views, engagements FROM posts
       WHERE page_id = $1 AND views IS NOT NULL AND published_at > now() - make_interval(days => $2) ORDER BY views DESC LIMIT $3`,
      [pageId, days, limit],
    );
    return { ranked_by: "views", covers: "Videos and Reels, as of the last daily sync", top: rows };
  }
  const since = Date.now() - days * 86_400_000;
  const r = await posts(pageId, "published", MAX_RANKED);
  const recent = (r.posts as Post[]).filter((p) => p.created_at && Date.parse(p.created_at.replace(/([+-]\d{2})(\d{2})$/, "$1:$2")) >= since);
  const score = (p: Post) => (p.reactions ?? 0) + (p.comments ?? 0) + (p.shares ?? 0);
  return {
    ranked_by: "reactions + comments + shares",
    covers: recent.length === MAX_RANKED && r.next ? `The latest ${MAX_RANKED} posts only` : `All ${recent.length} posts of the last ${days} days`,
    top: recent.map((p) => ({ ...p, message: p.message.slice(0, 200), engagement: score(p) })).sort((a, b) => b.engagement - a.engagement).slice(0, limit),
  };
}

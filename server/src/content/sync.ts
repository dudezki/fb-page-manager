import { config } from "../config.js";
import { one, q } from "../db.js";
import { listPageVideos } from "../facebook/thumbnails.js";
import { accountPosts } from "../instagram/library.js";
import { currentWorkspace, inPageWorkspace } from "../workspace.js";
import { channelVideos } from "../youtube/library.js";
import { dropEmptyItems, storeRead, type Platform, type PlatformRead, type SeenCopy, type Stored } from "./items.js";

/**
 * Reads what each Page has on Facebook, YouTube and Instagram and keeps it as one list (content/items.ts). Off unless
 * CONTENT_SYNC is on. Each Page about once an hour: reading a channel costs some of YouTube's daily allowance, which
 * uploads need, and Instagram counts every request for a post's views.
 *
 * The lists come from the same functions the Published page uses, so a platform that is switched off, not connected or
 * needs reconnecting is simply left as it is.
 */
export const EVERY_MINUTES = 55;
/** Pages of a list read in one go. A longer list is stored as far as read, and nothing in it is marked as gone. */
export const MAX_PAGES = { facebook: 8, youtube: 8, instagram: 4 } as const;
/** Google wants stored YouTube data refreshed or deleted within 30 days. */
export const YOUTUBE_KEEP_DAYS = 30;

type Max = Record<Platform, number>;

const firstLine = (text: string) => text.split("\n")[0]!.trim().slice(0, 200) || null;

async function readFacebook(pageId: string, max: Max = MAX_PAGES): Promise<PlatformRead> {
  const copies: SeenCopy[] = [];
  let complete = true;
  // Reels first: Facebook files many long videos as Reels too, and storing keeps the first of two.
  for (const kind of ["reel", "video"] as const) {
    let after: string | undefined;
    for (let i = 0; ; i++) {
      const page = await listPageVideos(pageId, kind, after);
      for (const v of page.videos) copies.push({ externalId: v.id, kind, title: v.title ?? (v.description ? firstLine(v.description) : null), permalink: v.permalink, thumbnail: v.thumbnail, durationSec: v.lengthSec, publishedAt: v.createdAt, views: null, likes: null, comments: null, batchId: null, fbVideoId: v.id });
      if (!page.next) break;
      if (i + 1 >= max.facebook) {
        complete = false;
        break;
      }
      after = page.next;
    }
  }
  // Views as the daily sync last read them (the newest 90 days). Likes and comments are not read for Facebook yet.
  const views = new Map((await q<{ id: string; views: number | null }>("SELECT id, views FROM posts WHERE page_id = $1 AND views IS NOT NULL", [pageId])).map((r) => [r.id, Math.round(Number(r.views))]));
  for (const c of copies) c.views = views.get(c.externalId) ?? null;
  return { platform: "facebook", ref: null, copies, complete };
}

/** Null when the Page has no channel, YouTube is off for the workspace, or the channel needs reconnecting. */
async function readYouTube(pageId: string, max: Max = MAX_PAGES): Promise<PlatformRead | null> {
  const copies: SeenCopy[] = [];
  let cursor: string | undefined;
  for (let i = 0; ; i++) {
    const page = await channelVideos(pageId, cursor);
    if (!page.channel || page.reconnect) return null;
    for (const v of page.videos) {
      if (v.state === "failed" || v.state === "rejected") continue;
      copies.push({ externalId: v.id, kind: v.short ? "short" : "video", title: v.title || null, permalink: v.url, thumbnail: v.thumbnailLarge ?? v.thumbnail, durationSec: v.durationSec, publishedAt: v.publishedAt, views: v.views, likes: v.likes, comments: v.comments, batchId: v.facebook?.batchId ?? null, fbVideoId: v.facebook?.videoId ?? null });
    }
    if (!page.next || i + 1 >= max.youtube) {
      const row = await one<{ id: string }>("SELECT id FROM youtube_channels WHERE page_id = $1 AND workspace_id = $2", [pageId, currentWorkspace()]);
      return row ? { platform: "youtube", ref: row.id, copies, complete: !page.next } : null;
    }
    cursor = page.next;
  }
}

/** Null when the Page has no account, Instagram is off for the workspace, or the Page needs reconnecting. */
async function readInstagram(pageId: string, max: Max = MAX_PAGES): Promise<PlatformRead | null> {
  const copies: SeenCopy[] = [];
  let cursor: string | undefined;
  for (let i = 0; ; i++) {
    const page = await accountPosts(pageId, cursor);
    if (!page.account || page.reconnect) return null;
    for (const p of page.posts) copies.push({ externalId: p.id, kind: p.kind, title: firstLine(p.caption), permalink: p.url, thumbnail: p.thumbnail, durationSec: p.durationSec, publishedAt: p.createdAt, views: p.views, likes: p.likes, comments: p.comments, batchId: p.facebook?.batchId ?? null, fbVideoId: p.facebook?.videoId ?? null });
    if (!page.next || i + 1 >= max.instagram) {
      const row = await one<{ id: string }>("SELECT id FROM instagram_accounts WHERE page_id = $1 AND workspace_id = $2", [pageId, currentWorkspace()]);
      return row ? { platform: "instagram", ref: row.id, copies, complete: !page.next } : null;
    }
    cursor = page.next;
  }
}

/** The newest pages of each list, for a look right before posting (content/todo.ts). */
export const NEWEST_PAGES: Max = { facebook: 2, youtube: 2, instagram: 2 };
/**
 * Reads the newest of one platform's list now and stores it. False when the platform is off, not connected or needs
 * reconnecting. A list that goes on past what was read marks nothing as gone.
 */
export async function readNewest(pageId: string, platform: Platform): Promise<boolean> {
  const read = await { facebook: readFacebook, youtube: readYouTube, instagram: readInstagram }[platform](pageId, NEWEST_PAGES);
  if (read) await storeRead(pageId, read);
  return !!read;
}

type Outcome = (Stored & { complete: boolean }) | { skipped: true } | { error: string };
export type PageOutcome = Record<"facebook" | "youtube" | "instagram", Outcome>;

/** One Page, in its own workspace. A platform that fails leaves the other two their turn. */
export async function syncContent(pageId: string): Promise<PageOutcome> {
  const ws = currentWorkspace();
  await q("INSERT INTO content_sync (page_id, workspace_id) VALUES ($1, $2) ON CONFLICT (page_id) DO UPDATE SET tried_at = now()", [pageId, ws]);
  const readers = { facebook: readFacebook, youtube: readYouTube, instagram: readInstagram };
  const result = {} as PageOutcome;
  // Facebook first: its videos are what the other two are tied to.
  for (const platform of ["facebook", "youtube", "instagram"] as const) {
    try {
      const read = await readers[platform](pageId);
      result[platform] = read ? { ...(await storeRead(pageId, read)), complete: read.complete } : { skipped: true };
    } catch (e) {
      result[platform] = { error: e instanceof Error ? e.message : String(e) };
    }
  }
  await q(`DELETE FROM content_copies WHERE workspace_id = $1 AND page_id = $2 AND platform = 'youtube' AND last_seen_at < now() - make_interval(days => $3)`, [ws, pageId, YOUTUBE_KEEP_DAYS]);
  await dropEmptyItems({ query: q }, pageId);
  const failed = Object.values(result).some((r) => "error" in r);
  await q("UPDATE content_sync SET result = $2, synced_at = CASE WHEN $3 THEN synced_at ELSE now() END WHERE page_id = $1", [pageId, JSON.stringify(result), failed]);
  return result;
}

/** The scheduled round: the Pages that waited longest, until the time is up. */
export async function runContentSync(budgetMs = 120_000): Promise<{ on: boolean; pages: number; failed: number }> {
  if (!config.contentSync) return { on: false, pages: 0, failed: 0 };
  const started = Date.now();
  const due = await q<{ id: string }>(
    `SELECT p.id FROM pages p LEFT JOIN content_sync s ON s.page_id = p.id
     WHERE p.token_enc IS NOT NULL AND (s.tried_at IS NULL OR s.tried_at < now() - make_interval(mins => $1))
     ORDER BY s.tried_at NULLS FIRST LIMIT 20`,
    [EVERY_MINUTES],
  );
  let pages = 0;
  let failed = 0;
  for (const p of due) {
    if (Date.now() - started > budgetMs) break;
    pages++;
    try {
      const r = await inPageWorkspace(p.id, () => syncContent(p.id));
      // No ids or titles: just enough to see what a round did.
      console.info(JSON.stringify({ event: "content_sync", ...Object.fromEntries(Object.entries(r).map(([k, v]) => [k, "error" in v ? "failed" : "skipped" in v ? "skipped" : `${v.seen} seen, ${v.added} new, ${v.gone} gone${v.complete ? "" : ", list cut short"}`])) }));
      if (Object.values(r).some((v) => "error" in v)) failed++;
    } catch (e) {
      failed++;
      console.warn("Content sync failed:", e instanceof Error ? e.message : e);
    }
  }
  return { on: true, pages, failed };
}

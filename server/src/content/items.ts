import type pg from "pg";
import { tx } from "../db.js";
import { currentWorkspace } from "../workspace.js";

/**
 * One list for Facebook, YouTube and Instagram: each piece of content once (`content_items`), with a row for every
 * copy of it on a platform (`content_copies`). See docs/content-items.md.
 *
 * Copies are tied together only by what is known for certain: the movie in this app a copy was made from, or the video
 * on the Page it was sent from. A guess (same title, same length) never joins two copies.
 */
export type Platform = "facebook" | "youtube" | "instagram";
export type CopyKind = "reel" | "video" | "short" | "photo";

/** A video or post as a platform lists it now. */
export interface SeenCopy {
  /** The platform's own id. */
  externalId: string;
  kind: CopyKind;
  title: string | null;
  permalink: string | null;
  thumbnail: string | null;
  durationSec: number | null;
  publishedAt: string | null;
  /** Null where the platform gave no number; the number stored before is then kept. */
  views: number | null;
  likes: number | null;
  comments: number | null;
  /** The movie in this app it was made from, when it went up from here. */
  batchId: string | null;
  /** The same video on the Page. For a Facebook copy this is its own id. */
  fbVideoId: string | null;
}

export interface PlatformRead {
  platform: Platform;
  /** The row of the channel or account the list was read from; null for Facebook. */
  ref: string | null;
  copies: SeenCopy[];
  /** The whole list was read. Only then is a copy that is missing from it marked as gone. */
  complete: boolean;
}

export interface Stored {
  seen: number;
  added: number;
  gone: number;
}

type Item = { id: string; batch_id: string | null; fb_video_id: string | null };
const differ = (a: string | null, b: string | null) => a !== null && b !== null && a !== b;

/**
 * The item a copy belongs to: the one that already holds its movie or its Facebook video, else the copy's own, else a
 * new one. Items that turn out to be the same piece are joined, unless what they hold contradicts each other.
 */
async function itemFor(c: pg.PoolClient, pageId: string, kind: "video" | "photo", batchId: string | null, fbVideoId: string | null, own: string | null): Promise<string> {
  const ws = currentWorkspace();
  if (!batchId && !fbVideoId) {
    if (own) return own;
    const r = await c.query<{ id: string }>("INSERT INTO content_items (workspace_id, page_id, kind) VALUES ($1, $2, $3) RETURNING id", [ws, pageId, kind]);
    return r.rows[0]!.id;
  }
  // Keyed items first, oldest first, so the same one wins every time.
  const found = await c.query<Item>(
    `SELECT id, batch_id, fb_video_id FROM content_items
     WHERE workspace_id = $1 AND page_id = $2 AND (batch_id = $3 OR fb_video_id = $4 OR id = $5)
     ORDER BY (batch_id IS NULL AND fb_video_id IS NULL), created_at, id FOR UPDATE`,
    [ws, pageId, batchId, fbVideoId, own],
  );
  const keep = found.rows[0];
  if (!keep) {
    const r = await c.query<{ id: string }>("INSERT INTO content_items (workspace_id, page_id, kind, batch_id, fb_video_id) VALUES ($1, $2, $3, $4, $5) RETURNING id", [ws, pageId, kind, batchId, fbVideoId]);
    return r.rows[0]!.id;
  }
  for (const other of found.rows.slice(1)) {
    if (differ(keep.batch_id, other.batch_id) || differ(keep.fb_video_id, other.fb_video_id)) continue;
    await c.query("UPDATE content_copies SET item_id = $1 WHERE item_id = $2", [keep.id, other.id]);
    await c.query("DELETE FROM content_items WHERE id = $1", [other.id]);
    keep.batch_id ??= other.batch_id;
    keep.fb_video_id ??= other.fb_video_id;
  }
  // What this copy adds is kept, unless the item says otherwise or another item already holds it.
  const batch = keep.batch_id ?? batchId;
  const video = keep.fb_video_id ?? fbVideoId;
  await c.query(
    `UPDATE content_items i SET
       batch_id = CASE WHEN $2::text IS NULL OR EXISTS (SELECT 1 FROM content_items o WHERE o.batch_id = $2 AND o.id <> i.id) THEN i.batch_id ELSE $2 END,
       fb_video_id = CASE WHEN $3::text IS NULL OR EXISTS (SELECT 1 FROM content_items o WHERE o.page_id = i.page_id AND o.fb_video_id = $3 AND o.id <> i.id) THEN i.fb_video_id ELSE $3 END
     WHERE i.id = $1`,
    [keep.id, batch, video],
  );
  return keep.id;
}

/**
 * Stores what one platform lists for a Page: new copies, fresh titles and numbers, and which copies are gone. In the
 * open workspace, and all or nothing.
 */
export function storeRead(pageId: string, read: PlatformRead): Promise<Stored> {
  const ws = currentWorkspace();
  // The same video can be in two of Facebook's lists; the first one counts.
  const first = new Set<string>();
  const copies = read.copies.filter((s) => !first.has(s.externalId) && first.add(s.externalId));
  return tx(async (c) => {
    await c.query("SELECT pg_advisory_xact_lock(727004, hashtext($1))", [pageId]); // one writer per Page
    const ids = copies.map((s) => s.externalId);
    const known = new Map(
      (await c.query<{ external_id: string; item_id: string }>("SELECT external_id, item_id FROM content_copies WHERE workspace_id = $1 AND page_id = $2 AND platform = $3 AND external_id = ANY($4)", [ws, pageId, read.platform, ids])).rows.map(
        (r) => [r.external_id, r.item_id] as const,
      ),
    );
    // The movie behind a Facebook video, and only movies of this Page in this workspace.
    const videos = [...new Set(copies.flatMap((s) => s.fbVideoId ?? []))];
    const batches = [...new Set(copies.flatMap((s) => s.batchId ?? []))];
    const movies = (
      await c.query<{ id: string; fb_video_id: string | null }>("SELECT id, fb_video_id FROM batches WHERE workspace_id = $1 AND page_id = $2 AND (fb_video_id = ANY($3) OR id = ANY($4))", [ws, pageId, videos, batches])
    ).rows;
    const movieOfVideo = new Map(movies.flatMap((m) => (m.fb_video_id ? [[m.fb_video_id, m.id] as const] : [])));
    const ownMovies = new Set(movies.map((m) => m.id));

    let added = 0;
    for (const s of copies) {
      const batchId = (s.batchId && ownMovies.has(s.batchId) ? s.batchId : null) ?? (s.fbVideoId ? (movieOfVideo.get(s.fbVideoId) ?? null) : null);
      const own = known.get(s.externalId) ?? null;
      const item = await itemFor(c, pageId, s.kind === "photo" ? "photo" : "video", batchId, s.fbVideoId, own);
      if (!own) added++;
      await c.query(
        `INSERT INTO content_copies (workspace_id, item_id, page_id, platform, external_id, channel_ref, account_ref, kind, title, permalink, thumbnail_url, duration_sec, published_at, views, likes, comments)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
         ON CONFLICT (page_id, platform, external_id) DO UPDATE SET
           item_id = EXCLUDED.item_id, channel_ref = EXCLUDED.channel_ref, account_ref = EXCLUDED.account_ref, kind = EXCLUDED.kind, title = EXCLUDED.title,
           permalink = EXCLUDED.permalink, thumbnail_url = EXCLUDED.thumbnail_url, duration_sec = COALESCE(EXCLUDED.duration_sec, content_copies.duration_sec),
           published_at = COALESCE(EXCLUDED.published_at, content_copies.published_at), views = COALESCE(EXCLUDED.views, content_copies.views),
           likes = COALESCE(EXCLUDED.likes, content_copies.likes), comments = COALESCE(EXCLUDED.comments, content_copies.comments), last_seen_at = now(), gone_at = NULL`,
        [ws, item, pageId, read.platform, s.externalId, read.platform === "youtube" ? read.ref : null, read.platform === "instagram" ? read.ref : null, s.kind, s.title, s.permalink, s.thumbnail, s.durationSec, s.publishedAt, s.views, s.likes, s.comments],
      );
    }
    let gone = 0;
    if (read.complete) {
      const r = await c.query("UPDATE content_copies SET gone_at = now() WHERE workspace_id = $1 AND page_id = $2 AND platform = $3 AND gone_at IS NULL AND NOT (external_id = ANY($4))", [ws, pageId, read.platform, ids]);
      gone = r.rowCount ?? 0;
    }
    await dropEmptyItems(c, pageId);
    return { seen: copies.length, added, gone };
  });
}

/** Items left without a copy: joined into another one, or their channel or account was disconnected. */
export const dropEmptyItems = (c: { query: (sql: string, values: unknown[]) => Promise<unknown> }, pageId: string) =>
  c.query("DELETE FROM content_items i WHERE i.workspace_id = $1 AND i.page_id = $2 AND NOT EXISTS (SELECT 1 FROM content_copies c WHERE c.item_id = i.id)", [currentWorkspace(), pageId]);

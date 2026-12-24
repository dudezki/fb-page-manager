import { one, q } from "../db.js";
import { getBatch, updateBatch, type Batch } from "../batches/repository.js";
import { currentWorkspace } from "../workspace.js";
import { GraphError, graphGet, graphPost } from "./graph.js";
import { getPageToken } from "./pages.js";
import { PublishError } from "./publish.js";
import { chosenThumbnail, THUMBNAILS, type RemoteThumbnail } from "./sharpThumbnail.js";
import type { PageVideo, VideoKind } from "./thumbnails.js";

/**
 * Movies Facebook already holds and will publish at a set time: listed on the Videos page from this app's own records,
 * and posted early on request. One scheduled in Meta Business Suite has no record here, so it isn't listed.
 */

export interface ScheduledVideo extends PageVideo {
  batchId: string;
  scheduledFor: string;
}

/** Closer than this to going out, a movie is left alone: Facebook could publish it at the same moment. */
export const POST_NOW_CUTOFF_MS = 3 * 60_000;

/**
 * A Page's scheduled movies, soonest first. "video" is every one of them, because Facebook's own Videos list has the
 * Reels in it too; "reel" is only the Reels.
 */
export async function listScheduledVideos(pageId: string, kind: VideoKind): Promise<ScheduledVideo[]> {
  const rows = await q<{ id: string; title: string; description: string; format: VideoKind; duration_sec: number | null; thumb_path: string | null; fb_video_id: string; scheduled_for: Date; updated_at: Date }>(
    `SELECT id, title, description, format, duration_sec, thumb_path, fb_video_id, scheduled_for, updated_at FROM batches
     WHERE page_id = $1 AND workspace_id = $2 AND ($3 = 'video' OR format = 'reel') AND status = 'scheduled' AND fb_video_id IS NOT NULL AND scheduled_for > now()
     ORDER BY scheduled_for LIMIT 100`,
    [pageId, currentWorkspace(), kind],
  );
  const token = rows.some((r) => !r.thumb_path) ? await getPageToken(pageId) : null;
  return Promise.all(
    rows.map(async (r) => ({
      id: r.fb_video_id,
      batchId: r.id,
      scheduledFor: r.scheduled_for.toISOString(),
      kind: r.format,
      title: r.title.trim() || null,
      description: r.description.trim() || null,
      createdAt: null,
      lengthSec: r.duration_sec === null ? null : Number(r.duration_sec),
      permalink: null,
      // Without a thumbnail of its own, the still Facebook picked. The list matters more than the picture.
      thumbnail: r.thumb_path
        ? `/api/batches/${encodeURIComponent(r.id)}/thumbnail?v=${encodeURIComponent(r.updated_at.toISOString())}`
        : token
          ? await graphGet<{ picture?: string; thumbnails?: { data?: RemoteThumbnail[] } }>(r.fb_video_id, token, { fields: `picture,${THUMBNAILS}` }).then((p) => chosenThumbnail(p.thumbnails)?.uri ?? p.picture ?? null, () => null)
          : null,
      playable: null,
    })),
  );
}

type Held = "scheduled" | "published" | "unknown";
/** Where Facebook says the video is. Only a clear answer counts; anything else is "unknown". */
export function heldState(r: { status?: { publishing_phase?: { publish_status?: string } } }): Held {
  const s = r.status?.publishing_phase?.publish_status?.toLowerCase();
  return s === "published" ? "published" : s === "scheduled" || s === "draft" ? "scheduled" : "unknown";
}
const askFacebook = async (videoId: string, token: string) => heldState(await graphGet(videoId, token, { fields: "status" }));

const CHECKS = 4;
const CHECK_EVERY_MS = Number(process.env.POST_NOW_CHECK_MS) || 2_000; // env override is for tests

/**
 * Posts a scheduled movie now. Meta documents no way to publish a video it is already holding, so its "success" isn't
 * taken as proof: the movie counts as posted only once Facebook says it is published. Otherwise it stays scheduled.
 */
export async function postScheduledNow(batchId: string): Promise<Batch> {
  const b = await getBatch(batchId);
  if (!b) throw new PublishError("Movie not found.", 404);
  if (b.status !== "scheduled" || !b.fbVideoId || !b.pageId || !b.scheduledFor) throw new PublishError("This video isn't scheduled.", 409);
  if (Date.parse(b.scheduledFor) - Date.now() < POST_NOW_CUTOFF_MS) throw new PublishError("This video is about to go live by itself.", 409);
  const token = await getPageToken(b.pageId);
  if (!token) throw new PublishError("This Page has no token yet. Connect it in Settings.", 409);

  // One request at a time: a second press while the first is running would post twice. The claim outlasts the longest
  // a request can run (300 s on Vercel), however slowly Facebook answers; a finished one gives it back below.
  const claimed = await one(
    `UPDATE batches SET upload_lease_until = now() + interval '6 minutes'
     WHERE id = $1 AND workspace_id = $2 AND status = 'scheduled' AND (upload_lease_until IS NULL OR upload_lease_until < now()) RETURNING id`,
    [batchId, currentWorkspace()],
  );
  if (!claimed) throw new PublishError("This video is already being posted.", 409);
  try {
    let state = await askFacebook(b.fbVideoId, token);
    if (state !== "published") {
      if (b.format === "reel") await graphPost(`${b.pageId}/video_reels`, token, { upload_phase: "finish", video_id: b.fbVideoId, video_state: "PUBLISHED" });
      else await graphPost(b.fbVideoId, token, { published: true });
      for (let i = 0; i < CHECKS && state !== "published"; i++) {
        if (i) await new Promise((r) => setTimeout(r, CHECK_EVERY_MS));
        state = await askFacebook(b.fbVideoId, token).catch(() => "unknown" as const);
      }
    }
    console.info(JSON.stringify({ event: "post_scheduled_now", batch: b.id, format: b.format, state }));
    if (state !== "published") throw new PublishError("Facebook hasn't confirmed it's live, so it still shows as scheduled. Check the Page before trying again.", 502);
    const link = await graphGet<{ permalink_url?: string }>(b.fbVideoId, token, { fields: "permalink_url" }).then((r) => r.permalink_url, () => undefined);
    return await updateBatch(b.id, {
      status: "published",
      scheduledFor: null,
      submittedAt: new Date().toISOString(),
      fbPermalink: link ? (link.startsWith("http") ? link : `https://www.facebook.com${link}`) : b.fbPermalink,
    });
  } catch (e) {
    if (e instanceof PublishError) throw e;
    console.info(JSON.stringify({ event: "post_scheduled_now_refused", batch: b.id, format: b.format, code: e instanceof GraphError ? e.code : null }));
    throw new PublishError(`Facebook didn't post it. It's still scheduled. ${e instanceof GraphError ? e.friendly : "Try again."}`, 502);
  } finally {
    await q("UPDATE batches SET upload_lease_until = NULL WHERE id = $1 AND workspace_id = $2", [batchId, currentWorkspace()]);
  }
}

import { waitUntil } from "@vercel/functions";
import type { User } from "../auth.js";
import { deleteBlobs } from "../batches/media.js";
import { createBatch, getBatch, updateBatch, type Batch } from "../batches/repository.js";
import { config } from "../config.js";
import { one, q } from "../db.js";
import { GraphError, graphDelete, graphPost } from "../facebook/graph.js";
import { continueUpload, MOVIE_CHANGED, publish, PublishError } from "../facebook/publish.js";
import { applyImageFile, ThumbError } from "../facebook/thumbnails.js";
import { addSentItem, setItemFlags } from "../inbox/store.js";
import { InboxError } from "../inbox/sync.js";
import { cancelSchedule, createDraft, getPhotoPost, publishDraft, scheduleDraft, updateDraft } from "../studio/photoPosts.js";
import { addPostPhoto, StudioError } from "../studio/studio.js";
import { InstagramError } from "../instagram/access.js";
import { getCopy as getInstagramCopy, type InstagramAsk } from "../instagram/plan.js";
import { inWorkspace } from "../workspace.js";
import { GoogleError, YouTubeError } from "../youtube/google.js";
import { getCopy, type YouTubeAsk } from "../youtube/plan.js";
import { claim, finish, getAction, note, type Action } from "./actions.js";
import { AiToolError, commentOnPage, onPage, pageToken, waitingOn } from "./facebook.js";
import { sendReply } from "./messages.js";
import { placeOf, platformOf } from "./catalog.js";
import { BRANDING_WORK } from "./branding.js";
import { INSTAGRAM_WORK } from "./instagram.js";
import { YOUTUBE_WORK } from "./youtube.js";
import { capLifted } from "./connections.js";
import { handOver, mediaBytes, MediaError, mediaOf } from "./media.js";

/** Carries out what a person approved, from what was written down when it was proposed, never from what the app says later. */

type Result = Record<string, unknown>;
/** `budgetMs`: how long a video may take here before it is left to settleMovies(). */
type Work = (a: Action, user: User, budgetMs?: number) => Promise<Result>;
const text = (a: Action, key: string) => (typeof a.input[key] === "string" ? (a.input[key] as string) : "");

/** A text or photo post goes through the app's own drafts, so it shows in Content and the calendar like any other. */
const feedPost: Work = async (a, user) => {
  const pageId = a.input.page_id;
  const files = await mediaOf(user.workspaceId, a.input.media ?? []);
  let draft = await createDraft(pageId, user.id, files.length ? "photo" : "text");
  const imageIds: string[] = [];
  for (const f of files) imageIds.push((await addPostPhoto({ pageId, userId: user.id, postId: draft.id, bytes: await mediaBytes(f) })).id);
  draft = await updateDraft(draft, { caption: text(a, "message"), aiLabel: a.input.ai_label === true, ...(imageIds.length ? { imageIds } : {}) });
  const tags = a.input.ai_label === true ? ["#AIGenerated"] : [];
  const at = text(a, "scheduled_for");
  const sent = at ? await scheduleDraft(draft, tags, new Date(at)) : await publishDraft(draft, tags);
  const fb = await one<{ fb_post_id: string }>("SELECT fb_post_id FROM photo_posts WHERE id = $1", [sent.id]);
  return { status: at ? "scheduled" : "published", post_id: fb!.fb_post_id, permalink: sent.permalink, ...(at ? { scheduled_for: sent.scheduledFor } : {}) };
};

export const VIDEO_BUDGET_MS = 130_000; // the last round may take 150 s more, inside the function's 300 s
export const LAST_ROUND_MS = 150_000;
async function movieResult(b: Batch): Promise<Result> {
  // It is posted either way: the parts for YouTube and Instagram are only added where they can be read.
  const [copy, reel] = await Promise.all([getCopy(b.id).catch(() => null), getInstagramCopy(b.id).catch(() => null)]);
  return { ...postedMovie(b), ...(copy ? { youtube: { status: copy.status, url: copy.url, note: copy.note ?? "It goes up by itself once Facebook has the video. youtube_get_upload_status shows how far it is." } } : {}), ...(reel ? { instagram: { status: reel.status, account: reel.account, url: reel.url, note: reel.note ?? "It goes up by itself once Facebook has the video. instagram_get_upload_status shows how far it is." } } : {}) };
}
const postedMovie = (b: Batch): Result => ({
  status: b.status === "scheduled" ? "scheduled" : "published",
  post_id: b.fbVideoId,
  video_id: b.fbVideoId,
  permalink: b.fbPermalink,
  upload_id: b.id,
  ...(b.scheduledFor ? { scheduled_for: b.scheduledFor } : {}),
  ...(b.warnings.length ? { warnings: b.warnings } : {}),
  note: "Facebook may still be processing the video. It appears on the Page once that is done.",
});

/** A video goes through the app's own movies: a file the app sent becomes one, or an uploaded one is used. */
const movie: Work = async (a, user, budgetMs = VIDEO_BUDGET_MS) => {
  let id = text(a, "upload_id");
  const at = text(a, "scheduled_for") || null;
  const pageId = a.input.page_id;
  const format = a.tool === "publish_reel" ? ("reel" as const) : ("video" as const);
  const title = text(a, "title") || "Video from an AI app";
  const caption = text(a, "message");
  const hashtags = a.input.ai_label === true ? ["#AIGenerated"] : [];
  let videoPath = text(a, "video_path");
  let thumbPath = text(a, "thumb_path") || null;
  const files = await mediaOf(user.workspaceId, a.input.media ?? []);
  const picture = files.find((f) => f.mime.startsWith("image/"));
  const thumb = picture && { thumbPath: picture.path, thumbName: `thumbnail.${picture.mime.split("/")[1]}` };
  if (!id) {
    const file = files.find((f) => f.mime === "video/mp4");
    if (!file) throw new AiToolError("There is no video to publish.");
    const made = await createBatch({ title, format, durationSec: null, width: null, height: null, uploadedBy: user.id });
    id = made.id;
    videoPath = file.path;
    await updateBatch(id, { pageId, videoPath, videoName: `${id}.mp4`, videoBytes: file.bytes, caption, hashtags, ...thumb });
    await handOver(file);
  } else {
    // Only a movie that is still the one approved, and that nobody is posting, gets the approved words.
    const mine = await q(
      `UPDATE batches SET page_id = $3, title = $4, caption = $5, hashtags = $6, updated_at = now()
       WHERE id = $1 AND workspace_id = $2 AND status NOT IN ('uploading','scheduled','published','removed') AND fb_video_id IS NULL
         AND (page_id IS NULL OR page_id = $3) AND format = $7 AND video_path = $8 AND thumb_path IS NOT DISTINCT FROM $9 RETURNING id`,
      [id, user.workspaceId, pageId, title, caption, JSON.stringify(hashtags), format, videoPath, thumbPath],
    );
    if (!mine.length) throw new AiToolError(MOVIE_CHANGED);
    if (thumb) {
      await updateBatch(id, thumb);
      await deleteBlobs([thumbPath]);
    }
  }
  if (picture) {
    thumbPath = picture.path;
    await handOver(picture);
  }
  await note(a.id, { upload_id: id });
  const started = Date.now();
  const youtube = a.input.youtube ? { ...(a.input.youtube as YouTubeAsk), uncapped: await capLifted(a.connectionId) } : null;
  let b = await publish(id, at, { pageId, format, videoPath, thumbPath, title, caption }, youtube, (a.input.instagram as InstagramAsk | undefined) ?? null);
  try {
    while (b.status === "uploading" && Date.now() - started < budgetMs) {
      const next = await continueUpload(id);
      if (next.updatedAt === b.updatedAt) await new Promise((r) => setTimeout(r, 2_000)); // someone else is sending it
      b = next;
    }
  } catch (e) {
    throw new MaybeSent(messageOf(e));
  }
  if (b.status === "failed") throw new MaybeSent(b.error ?? "Facebook didn't take the video.");
  if (b.status === "uploading") throw new StillSending();
  return movieResult(b);
};
/** The video is too large for one go; settleMovies() carries on with it. */
class StillSending extends Error {}
/** A movie keeps only the words of what went wrong, not whether Facebook had it by then, so it counts as unclear. */
class MaybeSent extends Error {}

/** Why a post in a list of scheduled posts to delete is left alone. */
export const WENT_OUT = "It has already gone out. A post that is up is deleted in Page Manager.";

const WORK: Partial<Record<Action["tool"], Work>> = {
  create_text_post: feedPost,
  publish_photo: feedPost,
  schedule_post: feedPost,
  publish_video: movie,
  publish_reel: movie,
  update_post: async (a) => {
    const id = text(a, "post_id");
    const { video, post } = await onPage(a.input.page_id, id);
    await graphPost(id, await pageToken(a.input.page_id), video ? { description: text(a, "message") } : { message: text(a, "message") });
    await q("UPDATE photo_posts SET message = $3 WHERE page_id = $1 AND fb_post_id = $2", [a.input.page_id, id, text(a, "message")]);
    return { status: "updated", post_id: id, permalink: post.permalink };
  },
  delete_post: async (a) => {
    const id = text(a, "post_id");
    // From a list approved in the chat (groups.ts) only what still waits to go out is deleted; it may have gone out since it was asked.
    if (a.input.scheduled_only === true) {
      if (!(await waitingOn(a.input.page_id, id)).scheduled) throw new AiToolError(WENT_OUT);
    } else await onPage(a.input.page_id, id);
    // One this app scheduled goes back to being a draft, so its words and photos are kept.
    const ours = await one<{ id: string }>("SELECT id FROM photo_posts WHERE page_id = $1 AND fb_post_id = $2 AND status = 'scheduled'", [a.input.page_id, id]);
    const post = ours && (await getPhotoPost(ours.id));
    if (post) {
      await cancelSchedule(post);
      return { status: "deleted", post_id: id, note: "It was scheduled. Its draft is kept in Page Manager." };
    }
    await graphDelete(id, await pageToken(a.input.page_id));
    return { status: "deleted", post_id: id };
  },
  update_video_thumbnail: async (a, user) => {
    const [file] = await mediaOf(user.workspaceId, a.input.media ?? []);
    if (!file) throw new AiToolError("There is no image to use.");
    const r = await applyImageFile(a.input.page_id, text(a, "video_id"), await mediaBytes(file), user.id);
    return { status: "updated", video_id: text(a, "video_id"), thumbnail: r.thumbnail };
  },
  reply_to_comment: async (a, user) => {
    const id = text(a, "comment_id");
    const c = await commentOnPage(a.input.page_id, id);
    const r = await graphPost<{ id: string }>(`${id}/comments`, await pageToken(a.input.page_id), { message: text(a, "message") });
    // It is on Facebook now: a failure to note it here must not look like a failed reply.
    if (c.threadId) await addSentItem(c.threadId, r.id, text(a, "message"), user.id, a.input.page_id).catch((e: unknown) => console.error("[ai apps] replied, but not recorded:", e instanceof Error ? e.message : e));
    return { status: "published", comment_id: r.id };
  },
  send_message: sendReply,
  ...YOUTUBE_WORK,
  ...BRANDING_WORK,
  ...INSTAGRAM_WORK,
};

export async function hideComment(pageId: string, id: string, hidden: boolean) {
  const c = await commentOnPage(pageId, id);
  await graphPost(id, await pageToken(pageId), { is_hidden: hidden });
  if (c.itemId) await setItemFlags(c.itemId, { hidden });
  return { status: hidden ? "hidden" : "shown", comment_id: id };
}

/**
 * Whether nothing was posted, for certain: Facebook, YouTube or Instagram said no, or one of our own checks stopped it first. Anything else may
 * have gone through, such as no answer, or our database failing just after Facebook took the post.
 */
function refused(e: unknown): boolean {
  let root = e;
  for (let x = e; x instanceof Error; x = x.cause) {
    root = x;
    if (x instanceof GraphError) return x.httpStatus < 500 && x.code !== 1 && x.code !== 2; // 1 and 2: Facebook had a problem of its own
    if (x instanceof GoogleError) return x.outOfQuota || (x.status >= 400 && x.status < 500);
    if (x instanceof YouTubeError) return x.status !== 502; // 502: YouTube gave no answer
    if (x instanceof InstagramError && !x.cause) return true; // with a cause, what Instagram answered decides
    if (x.name === "TimeoutError" || x.name === "AbortError" || x instanceof TypeError) return false;
  }
  return [AiToolError, MediaError, StudioError, PublishError, ThumbError, InboxError].some((known) => root instanceof known);
}
export const messageOf = (e: unknown) => (e instanceof GraphError ? e.friendly : e instanceof InboxError ? e.message.replace(/ Your text is kept\.$/, "") : e instanceof Error ? e.message : String(e));

async function work(a: Action, user: User, budgetMs?: number) {
  let result: Result;
  try {
    const fn = WORK[a.tool];
    if (!fn) throw new AiToolError("This can't be carried out.");
    result = await fn(a, user, budgetMs);
  } catch (e) {
    if (e instanceof StillSending) return;
    const known = refused(e);
    console.warn(JSON.stringify({ event: "ai_action_failed", action: a.id, tool: a.tool, known, error: messageOf(e) }));
    await finish(a.id, known ? "failed" : "unknown", { error: known ? messageOf(e) : `${platformOf(a.tool)} didn't confirm this, so it may have gone through. Check the ${placeOf(a.tool)} before trying again. (${messageOf(e)})` });
    return;
  }
  // Outside the try: if this can't be written down, the request stays "running" and settleLost() calls it unclear.
  await finish(a.id, "done", { result });
}

/** Carries out a waiting action for the person who approved it. Waits a while for the result; a slow one goes on by itself. */
export async function approve(id: string, user: User, waitMs = 45_000): Promise<Action> {
  const a = await claim(id, user.id);
  if (a) {
    const job = work(a, user);
    if (config.isVercel) waitUntil(job);
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([job, new Promise<void>((r) => (timer = setTimeout(r, waitMs)))]);
    clearTimeout(timer);
  }
  return (await getAction(id))!;
}

/** One post of a list (groups.ts): carried out to its end here, so the next one starts after it. */
export async function carryOut(id: string, user: User, budgetMs: number): Promise<Action> {
  const a = await claim(id, user.id);
  if (a) await work(a, user, budgetMs);
  return (await getAction(id))!;
}

/** Large videos whose first go ended before the last piece: sends on, and closes those that are through. Runs every 5 minutes. */
export async function settleMovies(budgetMs = 60_000) {
  const started = Date.now();
  // The one left alone longest goes first, so one large video can't keep the others waiting.
  const rows = await q<{ id: string; workspace_id: string; upload_id: string; late: boolean }>(
    `SELECT a.id, a.workspace_id, a.result->>'upload_id' AS upload_id, a.started_at < now() - interval '10 minutes' AS late
     FROM ai_actions a LEFT JOIN batches b ON b.id = a.result->>'upload_id' WHERE a.status = 'running' AND a.result ? 'upload_id' AND a.started_at < now() - interval '4 minutes' ORDER BY b.updated_at NULLS FIRST LIMIT 20`,
  );
  for (const r of rows) {
    if (Date.now() - started > budgetMs) return;
    await inWorkspace(r.workspace_id, async () => {
      let b = await getBatch(r.upload_id);
      if (b?.status === "uploading") b = await continueUpload(b.id);
      if (!b) return finish(r.id, "unknown", { error: "The movie was removed from Page Manager. Check the Page." });
      if (b.status === "published" || b.status === "scheduled") return finish(r.id, "done", { result: await movieResult(b) });
      // A Reel is sent in one go, so one still "uploading" by now was cut off.
      if (b.status !== "uploading" || (b.format === "reel" && r.late)) return finish(r.id, "unknown", { error: b.error ?? "The video didn't finish. Check the Page before trying again." });
    }).catch((e) => console.warn("AI app video failed:", messageOf(e)));
  }
}

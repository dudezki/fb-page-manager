import type { User } from "../auth.js";
import { config } from "../config.js";
import { one, q } from "../db.js";
import { addSentItem, clearDraft, dropYouTubeNotes, refreshThread, upsertItems, upsertThread, type ItemInput, type Thread } from "../inbox/store.js";
import { InboxError } from "../inbox/sync.js";
import { currentWorkspace, inWorkspace } from "../workspace.js";
import { openWorkspaces, youtubeOpen } from "./access.js";
import { accessFor, getTwin } from "./channels.js";
import { accessOf, commentReplies, commentThreads, GoogleError, replyToComment, videosById, type YouTubeComment } from "./google.js";

/**
 * Comments on a Page's YouTube channel, in the Page's Inbox beside Facebook's (Figma 89 D). YouTube sends no notice,
 * so they are fetched: when the super admin opens the list, and every five minutes by the timed job. A person sends
 * every reply; the assistant and automation never answer here. Needs the wider access a channel may give.
 */

/** The longest reply taken here. YouTube's own limit isn't published for replies; edits are held to 10,000. */
export const YOUTUBE_REPLY_MAX = 8000;
/** Comments read from YouTube may be kept 30 days without reading them again; older threads the list no longer returns are dropped. */
const KEEP_DAYS = 30;
/** Threads cut short by the list whose replies are fetched in full each round. One quota unit each. */
const FULL_THREADS_PER_ROUND = 5;

export interface YouTubeInbox {
  /** The channel's name: replies go out as it. */
  channel: string;
  reconnect: boolean;
  /** The channel gave the access comments need. Without it: one line, and Reconnect. */
  canRead: boolean;
  syncedAt: string | null;
  error: string | null;
}

/** What the Inbox shows about the Page's channel; null when it has none, or YouTube is off here. */
export async function youtubeInbox(pageId: string): Promise<YouTubeInbox | null> {
  if (!youtubeOpen()) return null;
  const twin = await getTwin(pageId);
  // Comments aren't on offer while the wider access is switched off: the Inbox then looks as it did, with no prompt to reconnect for nothing.
  if (!twin || (!twin.access.manage && !twin.canGiveMore && !twin.needsReconnect)) return null;
  const s = await one<{ comments_synced_at: Date | null; comments_error: string | null }>("SELECT comments_synced_at, comments_error FROM youtube_channels WHERE id = $1", [twin.ref]);
  return { channel: twin.title, reconnect: twin.needsReconnect, canRead: twin.access.manage, syncedAt: s?.comments_synced_at?.toISOString() ?? null, error: twin.access.manage ? (s?.comments_error ?? null) : null };
}

const inWords = (e: unknown) =>
  !(e instanceof GoogleError)
    ? "Couldn't load comments from YouTube. Try again."
    : e.lostAccess
      ? "YouTube is disconnected."
      : e.outOfQuota
        ? "YouTube's daily limit for this app is used up. Comments load again tomorrow."
        : e.reason === "insufficientPermissions" || e.reason === "ACCESS_TOKEN_SCOPE_INSUFFICIENT"
          ? "This channel hasn't given access to its comments. Reconnect YouTube."
          : "Couldn't load comments from YouTube. Try again.";

const item = (c: YouTubeComment, channelId: string): ItemInput => ({
  fbId: c.id,
  // YouTube has no "by the owner" mark: the writer's channel being this one is how it is told.
  fromPage: c.authorId === channelId,
  senderId: c.authorId,
  senderName: c.authorName,
  text: c.text,
  createdAt: c.at && !Number.isNaN(Date.parse(c.at)) ? new Date(c.at) : new Date(),
});

/**
 * Reads the channel's newest comment threads into the Inbox, unless that was done in the last `minSeconds`. Never
 * throws for YouTube's problems: they are kept with the channel and shown in the list. About 2 quota units a round,
 * plus one for each long thread read in full.
 */
export async function syncYouTubeComments(pageId: string, o: { minSeconds?: number } = {}): Promise<void> {
  if (!youtubeOpen()) return;
  const c = await one<{ id: string; channel_id: string; scopes: string[] }>(
    `UPDATE youtube_channels SET comments_started_at = now()
      WHERE page_id = $1 AND workspace_id = $2 AND refresh_token_enc IS NOT NULL AND comments_started_at < now() - $3 * interval '1 second'
      RETURNING id, channel_id, scopes`,
    [pageId, currentWorkspace(), o.minSeconds ?? 60],
  );
  if (!c || !accessOf(c.scopes).manage) return;
  try {
    const access = await accessFor(c.id);
    const threads = (await commentThreads(access, c.channel_id)).filter((t) => t.comments[0]!.authorId !== c.channel_id); // the channel's own comments aren't conversations to answer

    // The videos' titles and pictures: asked once per video, then kept with its threads.
    const videoIds = [...new Set(threads.flatMap((t) => t.videoId ?? []))];
    const known = new Map(
      (await q<{ post_id: string; post_message: string | null; post_picture: string | null }>("SELECT DISTINCT ON (post_id) post_id, post_message, post_picture FROM inbox_threads WHERE page_id = $1 AND source = 'youtube' AND post_id = ANY($2) AND post_message IS NOT NULL", [pageId, videoIds])).map((r) => [r.post_id, { title: r.post_message, picture: r.post_picture, at: null as string | null }]),
    );
    const unknown = videoIds.filter((id) => !known.has(id));
    if (unknown.length) for (const v of await videosById(access, unknown)) known.set(v.id, { title: v.title, picture: v.thumbnail, at: v.publishedAt });

    let full = 0;
    for (const t of threads) {
      const top = t.comments[0]!;
      const video = t.videoId ? known.get(t.videoId) : undefined;
      const row = await upsertThread({
        pageId,
        kind: "comment",
        source: "youtube",
        fbId: t.id,
        personId: top.authorId,
        personName: top.authorName,
        post: t.videoId ? { id: t.videoId, message: video?.title ?? null, permalink: `https://www.youtube.com/watch?v=${encodeURIComponent(t.videoId)}`, picture: video?.picture ?? null, createdAt: video?.at ?? null } : null,
        permalink: t.videoId ? `https://www.youtube.com/watch?v=${encodeURIComponent(t.videoId)}&lc=${encodeURIComponent(t.id)}` : null,
      });
      if (top.authorPicture) await q("UPDATE inbox_threads SET person_picture = $2, person_picture_at = now() WHERE id = $1 AND person_picture IS DISTINCT FROM $2", [row.id, top.authorPicture]);
      let comments = t.comments;
      // The list sends five replies at most. Read the rest when there are more than are stored.
      if (t.totalReplies > comments.length - 1 && full < FULL_THREADS_PER_ROUND) {
        const have = Number((await one<{ n: string }>("SELECT count(*) AS n FROM inbox_items WHERE thread_id = $1", [row.id]))?.n ?? 0);
        if (have - 1 < t.totalReplies) {
          full++;
          const seen = new Set(comments.map((x) => x.id));
          comments = [...comments, ...(await commentReplies(access, t.id)).filter((x) => !seen.has(x.id))];
        }
      }
      const items = comments.map((x) => item(x, c.channel_id));
      const fresh = await upsertItems(row.id, items);
      const last = items.reduce((a, b) => (b.createdAt > a.createdAt ? b : a));
      await refreshThread(row.id, { created: row.created, initialUnread: !last.fromPage, newFanItems: fresh });
    }
    await q(`DELETE FROM inbox_threads WHERE page_id = $1 AND source = 'youtube' AND last_activity_at < now() - ${KEEP_DAYS} * interval '1 day' AND NOT (fb_id = ANY($2))`, [pageId, threads.map((t) => t.id)]);
    await dropYouTubeNotes([pageId]);
    await q("UPDATE youtube_channels SET comments_synced_at = now(), comments_error = NULL WHERE id = $1", [c.id]);
  } catch (e) {
    await q("UPDATE youtube_channels SET comments_error = $2 WHERE id = $1", [c.id, inWords(e)]).catch(() => {});
    if (!(e instanceof GoogleError)) throw e;
  }
}

/** The timed job's round: the channels not read in the last five minutes, oldest first. For every workspace YouTube is open to. */
export async function youtubeCommentsRound(limit = 10): Promise<{ read: number }> {
  const open = openWorkspaces();
  if (!config.youtube.clientId || !open.length) return { read: 0 };
  const due = await q<{ page_id: string; workspace_id: string }>(
    `SELECT page_id, workspace_id FROM youtube_channels
      WHERE refresh_token_enc IS NOT NULL AND 'https://www.googleapis.com/auth/youtube.force-ssl' = ANY(scopes)
        AND comments_started_at < now() - interval '285 seconds' AND ($1::text[] IS NULL OR workspace_id::text = ANY($1))
      ORDER BY comments_started_at LIMIT $2`,
    [open.includes("*") ? null : open, limit],
  );
  for (const d of due) await inWorkspace(d.workspace_id, () => syncYouTubeComments(d.page_id, { minSeconds: 285 })).catch((e: unknown) => console.warn("YouTube comments:", e instanceof Error ? e.message : e));
  return { read: due.length };
}

/** Answers a YouTube comment as the channel, because a person pressed Reply. 50 quota units. */
export async function replyOnYouTube(thread: Thread, text: string, user: User): Promise<void> {
  if (thread.source !== "youtube") throw new InboxError("This isn't a YouTube comment.", 400);
  if (!text.trim()) throw new InboxError("Write a reply first.", 400);
  if (!youtubeOpen()) throw new InboxError("YouTube isn't switched on for this workspace.", 503);
  const twin = await getTwin(thread.pageId);
  if (!twin || twin.needsReconnect) throw new InboxError("YouTube is disconnected. Reconnect the channel in Settings.", 409);
  if (!twin.access.manage) throw new InboxError("This channel hasn't given access to its comments. Reconnect YouTube.", 409);
  let id: string | null;
  try {
    ({ id } = await replyToComment(await accessFor(twin.ref), thread.fbId, text.trim()));
  } catch (e) {
    if (!(e instanceof GoogleError)) throw e;
    if (e.lostAccess) throw new InboxError("YouTube is disconnected. Reconnect the channel in Settings.", 409, e);
    if (e.outOfQuota) throw new InboxError("YouTube's daily limit for this app is used up. Try again tomorrow.", 503, e);
    if (e.reason === "insufficientPermissions" || e.reason === "ACCESS_TOKEN_SCOPE_INSUFFICIENT") throw new InboxError("This channel hasn't given access to its comments. Reconnect YouTube.", 409, e);
    if (e.reason === "commentTextTooLong") throw new InboxError("YouTube says this reply is too long.", 400, e);
    if (e.reason === "operationNotSupported") throw new InboxError("YouTube doesn't allow replies to this comment.", 409, e);
    if (e.reason === "parentCommentNotFound" || e.status === 404) throw new InboxError("This comment is no longer on YouTube.", 404, e);
    if (e.status === 403) throw new InboxError("YouTube didn't allow this reply. Comments may be turned off for the video.", 403, e);
    // Anything else, a timeout included: it may have gone through, so say so and send nothing twice.
    throw new InboxError("YouTube didn't confirm the reply. Check the video before sending it again.", 502, e);
  }
  await addSentItem(thread.id, id ?? `local:${Date.now()}`, text.trim(), user.id, thread.pageId);
  await clearDraft(thread.id);
}

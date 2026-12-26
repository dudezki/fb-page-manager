import { graphGet } from "../facebook/graph.js";
import { getPageToken } from "../facebook/pages.js";
import { q } from "../db.js";
import { fromGraphComment, type Attachment } from "./attachments.js";
import type { Item, Thread } from "./store.js";

/**
 * When someone comments on a post, Facebook may open a Messenger chat that starts with a notice ("Facebook created this
 * chat because … See comment(https://facebook.com/…)"). This finds the comment and its post, so the chat can show them.
 */
export interface ChatComment {
  /** The comment on Facebook. */
  url: string;
  /** Null when the comment isn't in the Inbox (deleted, or older than the app has read). */
  post: { message: string; picture: string | null } | null;
  attachments: Attachment[];
}

/** The comment a notice links to, or null for any other message. */
export function commentNotice(text: string): { url: string; commentId: string } | null {
  const m = /\((https:\/\/(?:www\.|m\.)?facebook\.com\/[^\s()"<>]+)\)\s*$/i.exec(text);
  if (!m || !text.slice(0, m.index).trim()) return null;
  const params = new URL(m[1]!).searchParams;
  const id = params.get("reply_comment_id") ?? params.get("comment_id");
  return id && /^\d{1,40}$/.test(id) ? { url: m[1]!, commentId: id } : null;
}

interface Row {
  key: string;
  item_id: string;
  fb_id: string;
  attachments: Attachment[] | null;
  thread_id: string;
  post_id: string | null;
  post_message: string | null;
  post_picture: string | null;
}

/** By item id. Comments are stored as "<post>_<comment>", while the notice only has the second half. */
const find = (pageId: string, ids: string[]) =>
  q<Row>(
    `SELECT split_part(i.fb_id, '_', 2) AS key, i.id AS item_id, i.fb_id, i.attachments, t.id AS thread_id, t.post_id, t.post_message, t.post_picture
     FROM inbox_threads t JOIN inbox_items i ON i.thread_id = t.id
     WHERE t.page_id = $1 AND t.kind = 'comment' AND split_part(i.fb_id, '_', 2) = ANY($2::text[])`,
    [pageId, ids],
  );

/** A comment that arrived live comes without its post, and an older post isn't in the sync: ask Facebook once. */
async function fill(pageId: string, r: Row): Promise<void> {
  const token = await getPageToken(pageId);
  if (!token) return;
  const [post, comment] = await Promise.all([
    graphGet<{ message?: string; full_picture?: string; permalink_url?: string; created_time?: string }>(r.post_id!, token, { fields: "message,created_time,permalink_url,full_picture" }),
    graphGet<{ attachment?: unknown }>(r.fb_id, token, { fields: "attachment{type,url,media}" }).catch(() => ({})),
  ]);
  r.post_message = post.message ?? "";
  r.post_picture = post.full_picture ?? null;
  await q("UPDATE inbox_threads SET post_message = $2, post_picture = $3, post_permalink = COALESCE($4, post_permalink), post_created_at = COALESCE($5::timestamptz, post_created_at) WHERE id = $1", [
    r.thread_id, r.post_message, r.post_picture, post.permalink_url ?? null, post.created_time ?? null,
  ]);
  const media = fromGraphComment(comment);
  if (media.length) {
    r.attachments = media;
    await q("UPDATE inbox_items SET attachments = $2::jsonb WHERE id = $1", [r.item_id, JSON.stringify(media)]);
  }
}

/** What each notice in a chat is about, by the id of its message. */
export async function chatComments(thread: Thread, items: Item[]): Promise<Record<string, ChatComment>> {
  if (thread.kind !== "message") return {};
  const notices = items.flatMap((i) => {
    const n = i.fromPage ? null : commentNotice(i.text);
    return n ? [{ item: i.id, ...n }] : [];
  });
  if (!notices.length) return {};
  const rows = await find(thread.pageId, notices.map((n) => n.commentId));
  // The newest few; a refusal or a slow answer leaves the link, which always works.
  const bare = rows.filter((r) => r.post_id && r.post_message === null && !r.post_picture).slice(-3);
  await Promise.race([Promise.all(bare.map((r) => fill(thread.pageId, r).catch(() => {}))), new Promise((done) => setTimeout(done, 4000).unref())]);
  const by = new Map(rows.map((r) => [r.key, r]));
  return Object.fromEntries(
    notices.map((n) => {
      const r = by.get(n.commentId);
      return [n.item, { url: n.url, post: r ? { message: r.post_message ?? "", picture: r.post_picture } : null, attachments: r?.attachments ?? [] }];
    }),
  );
}

import type { User } from "../auth.js";
import { one, q } from "../db.js";
import { graphGet, GraphError, graphPost } from "../facebook/graph.js";
import { getPageToken } from "../facebook/pages.js";
import { addSentItem, clearDraft, dropInstagramComments, dropInstagramNotes, refreshThread, setItemFlags, upsertItems, upsertThread, type ItemInput, type Thread } from "../inbox/store.js";
import { fbDate, InboxError } from "../inbox/sync.js";
import { currentWorkspace, inWorkspace } from "../workspace.js";
import { instagramOpen, openWorkspaces } from "./access.js";
import { getAccount, refresh } from "./account.js";
import { mediaPicture, rightsOf, type GraphMedia } from "./library.js";

/**
 * Comments on a Page's Instagram account, in the Page's Inbox beside Facebook's and YouTube's (Figma 104). They are
 * fetched: when the super admin opens the list, and every five minutes by the timed job. Instagram lists comments per
 * post only, so the newest posts are listed and those whose comment count moved are read. A person sends every reply;
 * the assistant and automation never answer here.
 */

const PERMISSION = "instagram_manage_comments";
/** The newest posts whose comments are followed. Also the most Instagram lists in one request here. */
const POSTS = 50;
/** Comments a request, and requests a post: the newest 200 of each. */
const PER_PAGE = 50;
const PAGES = 4;
/** Posts read at once. */
const AT_ONCE = 5;
/** A thread is kept this long after its last comment. */
const KEEP_DAYS = 30;
/** A post whose count didn't move is read again after this, for what the count doesn't show: a comment hidden or replaced, an expired picture link. */
const REREAD_SECONDS = 3600;
/** Something this new that Instagram doesn't list yet is not taken for deleted. */
const GRACE = "interval '10 minutes'";

export interface InstagramInbox {
  /** The account's username: replies go out as it. */
  account: string;
  reconnect: boolean;
  /** The Page's token may read comments. */
  canRead: boolean;
  syncedAt: string | null;
  error: string | null;
}

/** What the Inbox shows about the Page's account; null when it has none, or Instagram is off here. */
export async function instagramInbox(pageId: string): Promise<InstagramInbox | null> {
  if (!instagramOpen()) return null;
  const account = await getAccount(pageId);
  if (!account) return null;
  const s = await one<{ at: Date | null; error: string | null; allowed: boolean | null }>("SELECT comments_synced_at AS at, comments_error AS error, comments_allowed AS allowed FROM instagram_accounts WHERE page_id = $1", [pageId]);
  const canRead = s?.allowed !== false;
  return { account: account.username, reconnect: account.needsReconnect, canRead, syncedAt: s?.at?.toISOString() ?? null, error: canRead && !account.needsReconnect ? (s?.error ?? null) : null };
}

interface GraphComment {
  id: string;
  text?: string;
  timestamp?: string;
  username?: string;
  from?: { id?: string; username?: string };
  hidden?: boolean;
  parent_id?: string;
  replies?: Listed<GraphComment>;
}
interface Listed<T> { data?: T[]; paging?: { cursors?: { after?: string }; next?: string } }
const FIELDS = "id,text,timestamp,username,from,hidden";

/** Up to `pages` pages of a list, and whether that was all of it. */
async function all<T>(path: string, token: string, fields: string, pages: number): Promise<{ data: T[]; whole: boolean }> {
  const data: T[] = [];
  let after: string | undefined;
  for (let n = 0; n < pages; n++) {
    const r = await graphGet<Listed<T>>(path, token, { fields, limit: PER_PAGE, after });
    data.push(...(r.data ?? []));
    after = r.paging?.next ? r.paging.cursors?.after : undefined;
    if (!after) return { data, whole: !r.paging?.next };
  }
  return { data, whole: false };
}

const inWords = (e: unknown) =>
  !(e instanceof GraphError)
    ? "Couldn't load comments from Instagram. Try again."
    : e.isTokenProblem
      ? "The Page needs to be reconnected."
      : e.isRateLimit
        ? "The limit for this app is reached. Comments load again later."
        : e.isPermission
          ? "Reading comments wasn't allowed. Check the permissions in Settings."
          : "Couldn't load comments from Instagram. Try again.";

/** Instagram may leave out who wrote a comment. The "ig:" keeps its people apart from Facebook's, whose ids are numbers too. */
function item(c: GraphComment, account: { ig_id: string; username: string }): ItemInput {
  const username = c.from?.username ?? c.username ?? "";
  const id = c.from?.id ?? "";
  return {
    fbId: c.id,
    fromPage: id === account.ig_id || (!!username && username === account.username),
    senderId: id ? `ig:${id}` : username ? `ig:@${username}` : "",
    senderName: username ? `@${username}` : "",
    text: c.text ?? "",
    createdAt: fbDate(c.timestamp),
    hidden: c.hidden === true,
  };
}

interface Account { id: string; ig_id: string; username: string; comments_seen: Seen }
/** By post: its comment count, and when it was read (seconds). */
type Seen = Record<string, [count: number, at: number]>;

/** Reads one post's comments into the Inbox, and drops the threads and replies that are gone from it. */
async function readPost(pageId: string, account: Account, m: GraphMedia, token: string): Promise<void> {
  const { data, whole } = m.comments_count === 0 ? { data: [], whole: true } : await all<GraphComment>(`${m.id}/comments`, token, `${FIELDS},parent_id,replies{${FIELDS}}`, PAGES);
  const since = Date.now() - KEEP_DAYS * 86_400_000;
  for (const c of data) {
    if (c.parent_id) continue;
    const top = item(c, account);
    if (top.fromPage) continue; // the account's own comments aren't conversations to answer
    // The list sends the first replies only when there are many.
    const more = c.replies?.paging?.next ? await all<GraphComment>(`${c.id}/replies`, token, FIELDS, PAGES) : { data: c.replies?.data ?? [], whole: true };
    const items = [top, ...more.data.map((r) => item(r, account))];
    const last = items.reduce((a, b) => (b.createdAt > a.createdAt ? b : a));
    if (last.createdAt.getTime() < since) continue;
    const row = await upsertThread({
      pageId,
      kind: "comment",
      source: "instagram",
      fbId: c.id,
      personId: top.senderId,
      personName: top.senderName,
      post: { id: m.id, message: m.caption ?? "", permalink: m.permalink ?? null, picture: mediaPicture(m), createdAt: m.timestamp ? fbDate(m.timestamp).toISOString() : null },
      permalink: m.permalink ?? null,
      hidden: top.hidden,
    });
    const fresh = await upsertItems(row.id, items, true);
    if (more.whole) await q(`DELETE FROM inbox_items WHERE thread_id = $1 AND NOT (fb_id = ANY($2)) AND created_at < now() - ${GRACE}`, [row.id, items.map((i) => i.fbId)]);
    await refreshThread(row.id, { created: row.created, initialUnread: !last.fromPage, newFanItems: fresh });
  }
  // A hidden comment stays, in case Instagram leaves it out of the list.
  if (whole && m.is_comment_enabled !== false) {
    await q(`DELETE FROM inbox_threads WHERE page_id = $1 AND source = 'instagram' AND post_id = $2 AND NOT hidden AND NOT (fb_id = ANY($3)) AND last_activity_at < now() - ${GRACE}`, [pageId, m.id, data.map((c) => c.id)]);
  }
}

/**
 * Reads what is new on the account's newest posts, unless that was done in the last `minSeconds`. Never throws for
 * Instagram's problems: they are kept with the account and shown in the list. Two requests a round, plus one for each
 * post with news. `reread`: how old a post's reading may be before it is read again without news.
 */
export async function syncInstagramComments(pageId: string, o: { minSeconds?: number; reread?: number } = {}): Promise<void> {
  if (!instagramOpen()) return;
  const a = await one<Account>(
    `UPDATE instagram_accounts SET comments_started_at = now()
      WHERE page_id = $1 AND workspace_id = $2 AND lost_at IS NULL AND comments_started_at < now() - $3 * interval '1 second'
      RETURNING id, ig_id, username, comments_seen`,
    [pageId, currentWorkspace(), o.minSeconds ?? 60],
  );
  const token = a && (await getPageToken(pageId));
  if (!a || !token) return;
  const seen: Seen = {};
  let failed: unknown = null;
  try {
    const allowed = (await rightsOf(token)).comments;
    await q("UPDATE instagram_accounts SET comments_allowed = $2 WHERE id = $1", [a.id, allowed]);
    if (!allowed) return;
    const list = await graphGet<Listed<GraphMedia>>(`${a.ig_id}/media`, token, {
      fields: "id,caption,media_type,media_url,thumbnail_url,permalink,timestamp,comments_count,is_comment_enabled,children{media_type,media_url,thumbnail_url}",
      limit: POSTS,
    });
    const posts = list.data ?? [];
    const now = Math.floor(Date.now() / 1000);
    const due = posts.filter((m) => {
      const was = a.comments_seen[m.id];
      if (was) seen[m.id] = was;
      return !was || was[0] !== (m.comments_count ?? -1) || (m.comments_count !== 0 && now - was[1] > (o.reread ?? REREAD_SECONDS));
    });
    let stop = false;
    const worker = async () => {
      for (let m = due.shift(); m && !stop; m = due.shift()) {
        try {
          await readPost(pageId, a, m, token);
          seen[m.id] = [m.comments_count ?? -1, now];
        } catch (e) {
          if (e instanceof GraphError && e.code === 100 && e.subcode === 33) continue; // deleted meanwhile
          failed ??= e;
          // One post's fault doesn't keep the others; a refusal of everything does.
          if (!(e instanceof GraphError) || e.isRateLimit || e.isTokenProblem || e.isPermission) stop = true;
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(AT_ONCE, due.length) }, worker));
    // The list had every post there is: comments of any other post went with it.
    if (posts.length && !list.paging?.next) await q("DELETE FROM inbox_threads WHERE page_id = $1 AND source = 'instagram' AND NOT (post_id = ANY($2))", [pageId, posts.map((m) => m.id)]);
    await q(`DELETE FROM inbox_threads WHERE page_id = $1 AND source = 'instagram' AND last_activity_at < now() - ${KEEP_DAYS} * interval '1 day'`, [pageId]);
    await dropInstagramNotes([pageId]);
  } catch (e) {
    failed ??= e;
  }
  const kept = await one(
    "UPDATE instagram_accounts SET comments_error = $3, comments_synced_at = CASE WHEN $3::text IS NULL THEN now() ELSE comments_synced_at END, comments_seen = comments_seen || $4::jsonb WHERE id = $1 AND ig_id = $2 RETURNING 1 AS ok",
    [a.id, a.ig_id, failed ? inWords(failed) : null, JSON.stringify(seen)],
  );
  if (!kept) await dropInstagramComments([pageId]); // disconnected while this ran
  if (failed instanceof GraphError) {
    console.warn(JSON.stringify({ event: "instagram_comments_failed", code: failed.code, subcode: failed.subcode }));
    if (failed.isTokenProblem) await refresh(pageId); // marks the account as lost when it is
  } else if (failed) throw failed;
}

/** The timed job's round: the accounts not read in the last five minutes, oldest first, for at most two minutes. */
export async function instagramCommentsRound(limit = 10): Promise<{ read: number }> {
  const open = openWorkspaces();
  if (!open.length) return { read: 0 };
  const due = await q<{ page_id: string; workspace_id: string }>(
    `SELECT a.page_id, a.workspace_id FROM instagram_accounts a JOIN pages p ON p.id = a.page_id
      WHERE p.token_enc IS NOT NULL AND a.lost_at IS NULL AND a.comments_started_at < now() - interval '285 seconds' AND ($1::text[] IS NULL OR a.workspace_id::text = ANY($1))
      ORDER BY a.comments_started_at LIMIT $2`,
    [open.includes("*") ? null : open, limit],
  );
  const until = Date.now() + 120_000;
  let read = 0;
  for (const d of due) {
    if (Date.now() > until) break;
    await inWorkspace(d.workspace_id, () => syncInstagramComments(d.page_id, { minSeconds: 285 })).catch((e: unknown) => console.warn("Instagram comments:", e instanceof Error ? e.message : e));
    read++;
  }
  return { read };
}

/** The token to act with, or why there is none. */
async function reach(pageId: string): Promise<string> {
  if (!instagramOpen()) throw new InboxError("Instagram isn't switched on for this workspace.", 503);
  const account = await getAccount(pageId);
  const token = account && !account.needsReconnect ? await getPageToken(pageId) : null;
  if (!token) throw new InboxError("Instagram needs the Page reconnected. Open its Settings.", 409);
  return token;
}
/** Instagram's refusal in words for the person. `unsure`: it gave no answer, so it may have been done. */
function refused(e: unknown, unsure: string): never {
  if (!(e instanceof GraphError) || e.httpStatus >= 500 || e.code === 1 || e.code === 2) throw new InboxError(unsure, 502, e);
  console.warn(JSON.stringify({ event: "instagram_comment_refused", code: e.code, subcode: e.subcode }));
  if (e.isTokenProblem) throw new InboxError("Instagram needs the Page reconnected. Open its Settings.", 409, e);
  if (e.isRateLimit) throw new InboxError("Instagram's limit for this app is reached. Wait a while and try again.", 503, e);
  if (e.isPermission) throw new InboxError(`Instagram refused. The Page's token needs ${PERMISSION}, and comments must be on for the post.`, 403, e);
  if (e.code === 100 && e.subcode === 33) throw new InboxError("This comment is no longer on Instagram.", 404, e);
  throw new InboxError("Instagram didn't accept this. Try again.", 502, e);
}

/** Answers a comment as the account, because a person pressed Send. Instagram puts it under the top-level comment. */
export async function replyOnInstagram(thread: Thread, text: string, user: User): Promise<void> {
  if (thread.source !== "instagram") throw new InboxError("This isn't an Instagram comment.", 400);
  if (!text.trim()) throw new InboxError("Write a reply first.", 400);
  if (thread.hidden) throw new InboxError("Unhide this comment to reply to it.", 409);
  const token = await reach(thread.pageId);
  let id: string | undefined;
  try {
    ({ id } = await graphPost<{ id?: string }>(`${thread.fbId}/replies`, token, { message: text.trim() }));
  } catch (e) {
    return refused(e, "Instagram didn't confirm the reply. Check the post before sending it again.");
  }
  await addSentItem(thread.id, id ?? `local:${Date.now()}`, text.trim(), user.id, thread.pageId);
  await clearDraft(thread.id);
}

/** Hides a comment on Instagram, or shows it again. */
export async function hideOnInstagram(pageId: string, comment: { id: string; fbId: string }, hidden: boolean): Promise<void> {
  const token = await reach(pageId);
  try {
    await graphPost(comment.fbId, token, { hide: hidden });
  } catch (e) {
    return refused(e, "Instagram didn't answer, so it may have been done. Refresh to see.");
  }
  await setItemFlags(comment.id, { hidden });
}

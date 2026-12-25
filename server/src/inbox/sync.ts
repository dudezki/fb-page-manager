import { inPageWorkspace } from "../workspace.js";
import { attachmentText, fromGraphComment, fromGraphMessage } from "./attachments.js";
import { GraphError, graphGet } from "../facebook/graph.js";
import { getPageToken } from "../facebook/pages.js";
import { claimSync, finishSync, peopleNeedingPictures, refreshThread, setPersonPicture, syncsDue, upsertItems, upsertThread, type ItemInput, type ThreadKind } from "./store.js";

/**
 * Pulls recent Messenger conversations and Page post comments from Facebook into our tables. Bounded by a time
 * budget so a list request never waits long; whatever didn't fit arrives with the next sync or the webhook.
 */

export class InboxError extends Error {
  constructor(
    message: string,
    readonly status = 400,
    /** What Facebook or the network said, for callers that must know whether it may have gone through. */
    cause?: unknown,
  ) {
    super(message, { cause });
  }
}

/** The permissions each half of the Inbox needs, as the UI names them. */
export const NEEDED_PERMISSIONS: Record<ThreadKind, string[]> = {
  message: ["pages_messaging", "pages_read_engagement", "pages_manage_metadata"],
  comment: ["pages_read_user_content", "pages_manage_engagement"],
};

export const isPermissionError = (e: unknown) =>
  e instanceof GraphError && (e.isPermission || (e.code === 100 && /permission|pages_/i.test(e.message)) || e.code === 3);

export const friendlyError = (e: unknown) => (e instanceof GraphError ? e.friendly : e instanceof Error ? e.message : String(e));

/** Graph timestamps look like 2026-12-18T09:02:00+0000; make the offset ISO so every runtime parses it. */
export function fbDate(s: string | undefined | null): Date {
  if (!s) return new Date();
  const d = new Date(s.replace(/([+-]\d{2})(\d{2})$/, "$1:$2"));
  return Number.isNaN(d.getTime()) ? new Date() : d;
}

interface FbFrom {
  id?: string;
  name?: string;
}

interface Conversation {
  id: string;
  updated_time?: string;
  unread_count?: number;
  participants?: { data?: FbFrom[] };
  messages?: { data?: { id: string; message?: string; from?: FbFrom; created_time?: string; attachments?: unknown; sticker?: unknown }[] };
}

async function syncMessages(pageId: string, token: string, deadline: number) {
  const r = await graphGet<{ data: Conversation[] }>(`${pageId}/conversations`, token, {
    platform: "messenger",
    fields: "participants,updated_time,unread_count,messages.limit(20){id,message,from,created_time,sticker,attachments{mime_type,name,file_url,image_data{url,preview_url,width,height,render_as_sticker},video_data{url,preview_url,width,height}}}",
    limit: 25,
  });
  for (const conv of r.data ?? []) {
    if (Date.now() > deadline) break;
    const person = conv.participants?.data?.find((p) => p.id && p.id !== pageId);
    if (!person?.id) continue;
    const t = await upsertThread({ pageId, kind: "message", fbId: person.id, personId: person.id, personName: person.name ?? "", conversationId: conv.id });
    const items: ItemInput[] = (conv.messages?.data ?? []).map((m) => {
      const attachments = fromGraphMessage(m);
      return {
        fbId: m.id,
        fromPage: m.from?.id === pageId,
        senderId: m.from?.id ?? "",
        senderName: m.from?.name ?? "",
        text: m.message?.trim() ? m.message : attachmentText(attachments),
        createdAt: fbDate(m.created_time),
        attachments,
      };
    });
    const fresh = await upsertItems(t.id, items);
    await refreshThread(t.id, { created: t.created, initialUnread: (conv.unread_count ?? 0) > 0, newFanItems: fresh, readOnFacebook: conv.unread_count === 0 });
  }
}

interface FbPost {
  id: string;
  message?: string;
  created_time?: string;
  permalink_url?: string;
  full_picture?: string;
}

interface FbComment {
  id: string;
  from?: FbFrom;
  message?: string;
  created_time?: string;
  is_hidden?: boolean;
  user_likes?: boolean;
  permalink_url?: string;
  attachment?: unknown;
  comments?: { data?: FbComment[] };
}

const commentItem = (c: FbComment, pageId: string): ItemInput => ({
  fbId: c.id,
  fromPage: c.from?.id === pageId,
  senderId: c.from?.id ?? "",
  senderName: c.from?.name ?? "",
  text: c.message ?? "",
  createdAt: fbDate(c.created_time),
  attachments: fromGraphComment(c),
  hidden: !!c.is_hidden,
  liked: !!c.user_likes,
});

async function syncPostComments(pageId: string, token: string, post: FbPost, deadline: number) {
  const r = await graphGet<{ data: FbComment[] }>(`${post.id}/comments`, token, {
    fields: "id,from,message,created_time,is_hidden,comment_count,permalink_url,user_likes,attachment{type,url,media},comments.limit(25){id,from,message,created_time,is_hidden,user_likes,attachment{type,url,media}}",
    filter: "toplevel",
    order: "reverse_chronological",
    limit: 25,
  });
  const postInfo = { id: post.id, message: post.message ?? "", permalink: post.permalink_url ?? null, picture: post.full_picture ?? null, createdAt: post.created_time ? fbDate(post.created_time).toISOString() : null };
  for (const c of r.data ?? []) {
    if (Date.now() > deadline) break;
    if (c.from?.id === pageId) continue; // the Page's own comments aren't conversations to answer
    const t = await upsertThread({
      pageId,
      kind: "comment",
      fbId: c.id,
      personId: c.from?.id ?? "",
      personName: c.from?.name ?? "",
      post: postInfo,
      permalink: c.permalink_url ?? null,
      hidden: !!c.is_hidden,
    });
    const items = [commentItem(c, pageId), ...(c.comments?.data ?? []).map((x) => commentItem(x, pageId))];
    const fresh = await upsertItems(t.id, items, true);
    const last = items.reduce((a, b) => (b.createdAt > a.createdAt ? b : a));
    await refreshThread(t.id, { created: t.created, initialUnread: !last.fromPage, newFanItems: fresh });
  }
}

async function syncComments(pageId: string, token: string, deadline: number) {
  const r = await graphGet<{ data: FbPost[] }>(`${pageId}/posts`, token, { fields: "id,message,created_time,permalink_url,full_picture", limit: 25 });
  const posts = r.data ?? [];
  let next = 0;
  // A few posts at a time keeps Facebook's rate limits and our connection pool comfortable.
  const worker = async () => {
    while (next < posts.length && Date.now() < deadline) {
      const post = posts[next++]!;
      await syncPostComments(pageId, token, post, deadline);
    }
  };
  await Promise.all([worker(), worker(), worker()]);
}

/**
 * One person's profile picture, as Facebook gives it to this Page. Messenger: the User Profile API (needs
 * pages_messaging, and only works for people who messaged the Page). Comments: the commenter's picture edge.
 * Returns null for Facebook's grey placeholder so initials show instead.
 */
async function lookupPicture(kind: ThreadKind, personId: string, token: string): Promise<string | null> {
  if (kind === "message") {
    const r = await graphGet<{ profile_pic?: string }>(personId, token, { fields: "profile_pic" });
    return r.profile_pic || null;
  }
  const r = await graphGet<{ data?: { url?: string; is_silhouette?: boolean } }>(`${personId}/picture`, token, { redirect: 0, type: "normal" });
  return r.data?.url && !r.data.is_silhouette ? r.data.url : null;
}

/**
 * Fills in profile pictures with whatever time the sync has left. Best effort: a refusal never fails the sync;
 * it is logged once per run, with Facebook's reason, and asked again in six hours.
 */
async function syncPictures(pageId: string, kind: ThreadKind, token: string, deadline: number) {
  if (Date.now() > deadline) return;
  const people = await peopleNeedingPictures(pageId, kind, 12);
  let next = 0;
  let logged = false;
  const worker = async () => {
    while (next < people.length && Date.now() < deadline) {
      const id = people[next++]!;
      let url: string | null = null;
      try {
        url = await lookupPicture(kind, id, token);
      } catch (e) {
        if (!logged) console.warn(`[inbox] no profile picture for ${kind} people on Page ${pageId}: ${friendlyError(e)}`);
        logged = true;
        // A rate limit or a revoked token isn't about this person: leave them due and stop asking this run.
        if (e instanceof GraphError && (e.isRateLimit || e.isTokenProblem)) {
          next = people.length;
          return;
        }
      }
      await setPersonPicture(pageId, kind, id, url);
    }
  };
  await Promise.all([worker(), worker(), worker()]);
}

/**
 * Syncs one half of a Page's Inbox when it hasn't been synced in the last minute (10 s when `force`, for the
 * refresh button). Never throws for Facebook problems: they're recorded in the sync state the list returns.
 */
export async function syncInbox(pageId: string, kind: ThreadKind, o: { force?: boolean; budgetMs?: number; minSeconds?: number } = {}) {
  if (!(await claimSync(pageId, kind, o.minSeconds ?? (o.force ? 10 : 60)))) return;
  const token = await getPageToken(pageId);
  if (!token) {
    await finishSync(pageId, kind, { error: "This Page has no token. Connect it in Settings.", permissionMissing: false });
    return;
  }
  const deadline = Date.now() + (o.budgetMs ?? 8000);
  try {
    if (kind === "message") await syncMessages(pageId, token, deadline);
    else await syncComments(pageId, token, deadline);
    await syncPictures(pageId, kind, token, deadline);
    await finishSync(pageId, kind, { error: null, permissionMissing: false });
  } catch (e) {
    if (isPermissionError(e)) await finishSync(pageId, kind, { error: friendlyError(e), permissionMissing: true });
    else if (e instanceof GraphError) await finishSync(pageId, kind, { error: e.friendly, permissionMissing: false });
    else {
      await finishSync(pageId, kind, { error: "Couldn't load from Facebook. Try again.", permissionMissing: false }).catch(() => {});
      throw e;
    }
  }
}

const WATCHED_SECONDS = 5 * 60;
const OTHER_SECONDS = 15 * 60;

/**
 * The safety net under the webhooks while someone has the app open: a missed or missing webhook still shows up, within
 * 5 minutes on the Page being looked at and 15 on the others. A few at a time; a comment sync is up to 26 Facebook calls.
 */
export async function safetySync(pageIds: string[], watched: string[]) {
  if (!pageIds.length) return;
  const due = await syncsDue(pageIds, watched, { watchedSeconds: WATCHED_SECONDS, otherSeconds: OTHER_SECONDS, limit: 2 });
  for (const d of due) {
    await inPageWorkspace(d.page_id, () => syncInbox(d.page_id, d.kind, { minSeconds: watched.includes(d.page_id) ? WATCHED_SECONDS : OTHER_SECONDS }));
  }
}

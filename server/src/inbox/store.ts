import { INTEREST_DAYS, interestBar, MIN_STYLE_MESSAGES, toBars, type StoredStyle } from "./chatStyle.js";
import type { Attachment } from "./attachments.js";
import { personReplied } from "../automation/handover.js";
import { one, q } from "../db.js";
import { currentWorkspace, pageInWorkspace } from "../workspace.js";
import type { CommentEvent, InboxEvent, MessageEvent } from "./webhook.js";

/** Inbox storage: threads, their items, per-person notes, one saved draft per thread, and sync state. */

export type ThreadKind = "message" | "comment";
export type ThreadSource = "facebook" | "youtube" | "instagram";

export interface Thread {
  id: string;
  pageId: string;
  kind: ThreadKind;
  /** Where it came from: the Page on Facebook, or its YouTube channel or Instagram account (comments only; super admin only). */
  source: ThreadSource;
  fbId: string;
  personId: string;
  personName: string;
  /** The person's Facebook profile picture; null until a sync finds one (initials show meanwhile). */
  personPicture: string | null;
  post: { id: string; message: string | null; permalink: string | null; picture: string | null; createdAt: string | null } | null;
  permalink: string | null;
  snippet: string;
  lastFanAt: string | null;
  lastActivityAt: string;
  unread: boolean;
  needsReply: boolean;
  hidden: boolean;
  hasDraft: boolean;
  /** When its draft last changed, so an open chat can tell that it did. */
  draftAt: string | null;
  /** Who is answering this chat on a Page whose assistant is On: nobody in particular, the assistant, or a person. */
  handler: "none" | "assistant" | "person";
  /** Set while a chat the assistant handed over still waits for a person, with why. */
  handedOverAt: string | null;
  handoverReason: string | null;
  tags: string[];
}

export interface Item {
  id: string;
  fbId: string;
  fromPage: boolean;
  senderName: string;
  text: string;
  hidden: boolean;
  liked: boolean;
  attachments: Attachment[];
  sentByName: string | null;
  /** Sent by the assistant, not by a person. */
  automated: boolean;
  createdAt: string;
}

export interface Draft {
  text: string;
  provider: string | null;
  updatedAt: string;
  updatedByName: string | null;
  /** The automatic run that wrote it: a test reply, or one held back with the reason. */
  run: { outcome: string; reason: string | null; provider: string | null; costUsd: number | null } | null;
}

const iso = (d: unknown) => (d instanceof Date ? d.toISOString() : null);

const THREAD_COLS = `t.id, t.page_id, t.kind, t.source, t.fb_id, t.person_id, t.person_name, t.person_picture, t.post_id, t.post_message, t.post_permalink, t.post_picture,
  t.post_created_at, t.permalink, t.snippet, t.last_fan_at, t.last_activity_at, t.unread, t.needs_reply, t.hidden, t.handler, t.handed_over_at, t.handover_reason, t.tags,
  (SELECT d.updated_at FROM inbox_drafts d WHERE d.thread_id = t.id) AS draft_at`;

const threadFromRow = (r: Record<string, unknown>): Thread => ({
  id: r.id as string,
  pageId: r.page_id as string,
  kind: r.kind as ThreadKind,
  source: r.source as ThreadSource,
  fbId: r.fb_id as string,
  personId: r.person_id as string,
  personName: r.person_name as string,
  personPicture: (r.person_picture as string) ?? null,
  post: r.post_id
    ? {
        id: r.post_id as string,
        message: (r.post_message as string) ?? null,
        permalink: (r.post_permalink as string) ?? null,
        picture: (r.post_picture as string) ?? null,
        createdAt: iso(r.post_created_at),
      }
    : null,
  permalink: (r.permalink as string) ?? null,
  snippet: r.snippet as string,
  lastFanAt: iso(r.last_fan_at),
  lastActivityAt: iso(r.last_activity_at)!,
  unread: r.unread as boolean,
  needsReply: r.needs_reply as boolean,
  hidden: r.hidden as boolean,
  hasDraft: !!r.draft_at,
  draftAt: iso(r.draft_at),
  handler: r.handler as Thread["handler"],
  handedOverAt: iso(r.handed_over_at),
  handoverReason: (r.handover_reason as string) ?? null,
  tags: (r.tags as string[] | null) ?? [],
});

// ---- Reading -----------------------------------------------------------------------------

/** `more`: also the threads from the Page's YouTube channel or Instagram account, which only the super admin may see. */
export async function listThreads(pageId: string, kind: ThreadKind, limit = 200, more: ThreadSource[] = []): Promise<Thread[]> {
  const rows = await q(`SELECT ${THREAD_COLS} FROM inbox_threads t WHERE t.page_id = $1 AND t.kind = $2 AND t.source = ANY($4) ORDER BY t.last_activity_at DESC LIMIT $3`, [
    pageId,
    kind,
    limit,
    ["facebook", ...more],
  ]);
  return rows.map(threadFromRow);
}

export interface PageCounts {
  message: number;
  /** Facebook comments. */
  comment: number;
  /** Comments on the Page's YouTube channel. Only the super admin is told (see live/hub.ts and the counts route). */
  youtube: number;
  /** The same for its Instagram account. */
  instagram: number;
  /** Goes up with every change to the Page's Inbox, so an older answer never replaces a newer one. */
  rev: number;
}

/**
 * What is waiting on each Page: unread chats the assistant isn't answering, chats it handed over, and visible comments
 * without a reply. `null` means every Page. The condition matches the index inbox_threads_waiting.
 */
export async function countsByPage(pageIds: string[] | null): Promise<Record<string, PageCounts>> {
  if (pageIds && !pageIds.length) return {};
  const rows = await q<{ id: string; rev: string; m: string; c: string; y: string; ig: string }>(
    `SELECT p.id, p.inbox_rev AS rev, count(t.id) FILTER (WHERE t.kind = 'message') AS m, count(t.id) FILTER (WHERE t.kind = 'comment' AND t.source = 'facebook') AS c,
            count(t.id) FILTER (WHERE t.kind = 'comment' AND t.source = 'youtube') AS y,
            count(t.id) FILTER (WHERE t.kind = 'comment' AND t.source = 'instagram') AS ig
     FROM pages p LEFT JOIN inbox_threads t
       ON t.page_id = p.id AND ((t.kind = 'message' AND (t.handed_over_at IS NOT NULL OR (t.unread AND t.handler <> 'assistant'))) OR (t.kind = 'comment' AND t.needs_reply AND NOT t.hidden))
     WHERE $1::text[] IS NULL OR p.id = ANY($1)
     GROUP BY p.id`,
    [pageIds],
  );
  return Object.fromEntries(rows.map((r) => [r.id, { message: Number(r.m), comment: Number(r.c), youtube: Number(r.y), instagram: Number(r.ig), rev: Number(r.rev) }]));
}

/** What anyone but the super admin is told: Facebook's numbers. YouTube and Instagram are the super admin's (role table in DEPLOY.md). */
export const facebookCounts = (c: PageCounts): PageCounts => ({ ...c, youtube: 0, instagram: 0 });

/** One Page's counts. `everywhere`: with its YouTube channel's and Instagram account's. */
export async function inboxCounts(pageId: string, everywhere = false): Promise<Omit<PageCounts, "rev">> {
  const { rev: _, ...c } = (await countsByPage([pageId]))[pageId] ?? { message: 0, comment: 0, youtube: 0, instagram: 0, rev: 0 };
  return everywhere ? c : { ...c, youtube: 0, instagram: 0 };
}

/** Each Page's change number: the one small question asked every few seconds while someone is watching. */
export async function inboxRevs(): Promise<Map<string, number>> {
  return new Map((await q<{ id: string; rev: string }>("SELECT id, inbox_rev AS rev FROM pages")).map((r) => [r.id, Number(r.rev)]));
}

export async function getThread(id: string): Promise<Thread | null> {
  const r = await one(`SELECT ${THREAD_COLS} FROM inbox_threads t WHERE t.id = $1 AND ${pageInWorkspace("$2", "t.page_id")}`, [id, currentWorkspace()]);
  return r ? threadFromRow(r) : null;
}

export async function listItems(threadId: string, limit = 200): Promise<Item[]> {
  const rows = await q<Record<string, unknown>>(
    `SELECT * FROM (
       SELECT i.id, i.fb_id, i.from_page, i.sender_name, i.text, i.hidden, i.liked, i.created_at, i.attachments, i.automated, NULLIF(u.name, '') AS sent_by_name, u.email AS sent_by_email
       FROM inbox_items i LEFT JOIN users u ON u.id = i.sent_by
       WHERE i.thread_id = $1 ORDER BY i.created_at DESC LIMIT $2
     ) x ORDER BY created_at`,
    [threadId, limit],
  );
  return rows.map((r) => ({
    id: r.id as string,
    fbId: r.fb_id as string,
    fromPage: r.from_page as boolean,
    senderName: r.sender_name as string,
    text: r.text as string,
    hidden: r.hidden as boolean,
    liked: r.liked as boolean,
    attachments: (r.attachments as Attachment[] | null) ?? [],
    sentByName: (r.sent_by_name as string) ?? (r.sent_by_email as string) ?? null,
    automated: r.automated as boolean,
    createdAt: iso(r.created_at)!,
  }));
}

export async function getItem(id: string): Promise<(Pick<Item, "id" | "fbId" | "fromPage" | "text" | "hidden" | "liked" | "attachments"> & { threadId: string }) | null> {
  const r = await one<{ id: string; thread_id: string; fb_id: string; from_page: boolean; text: string; hidden: boolean; liked: boolean; attachments: Attachment[] | null }>(
    `SELECT i.id, i.thread_id, i.fb_id, i.from_page, i.text, i.hidden, i.liked, i.attachments FROM inbox_items i JOIN inbox_threads t ON t.id = i.thread_id
     WHERE i.id = $1 AND ${pageInWorkspace("$2", "t.page_id")}`,
    [id, currentWorkspace()],
  );
  return r ? { id: r.id, threadId: r.thread_id, fbId: r.fb_id, fromPage: r.from_page, text: r.text, hidden: r.hidden, liked: r.liked, attachments: r.attachments ?? [] } : null;
}

export async function markRead(threadId: string) {
  await q("UPDATE inbox_threads SET unread = false WHERE id = $1 AND unread", [threadId]);
}

/** What the person panel shows: only figures we actually have. */
export async function personStats(pageId: string, personId: string) {
  if (!personId) return { messages: 0, firstMessageAt: null, lastMessageAt: null, comments: 0, hiddenComments: 0 };
  const r = await one<Record<string, unknown>>(
    `SELECT count(*) FILTER (WHERE t.kind = 'message') AS messages,
            min(i.created_at) FILTER (WHERE t.kind = 'message') AS first_message,
            max(i.created_at) FILTER (WHERE t.kind = 'message') AS last_message,
            count(*) FILTER (WHERE t.kind = 'comment') AS comments,
            count(*) FILTER (WHERE t.kind = 'comment' AND i.hidden) AS hidden_comments
     FROM inbox_items i JOIN inbox_threads t ON t.id = i.thread_id
     WHERE t.page_id = $1 AND NOT i.from_page AND i.sender_id = $2`,
    [pageId, personId],
  );
  return {
    messages: Number(r?.messages ?? 0),
    firstMessageAt: iso(r?.first_message),
    lastMessageAt: iso(r?.last_message),
    comments: Number(r?.comments ?? 0),
    hiddenComments: Number(r?.hidden_comments ?? 0),
  };
}

// ---- Notes and drafts --------------------------------------------------------------------

export async function getNotes(pageId: string, personId: string): Promise<string> {
  if (!personId) return "";
  return (await one<{ notes: string }>("SELECT notes FROM inbox_person_notes WHERE page_id = $1 AND person_id = $2", [pageId, personId]))?.notes ?? "";
}

/** Saves the notes; `userId` is null when the assistant wrote them. `readThrough` is set when they come from an AI reading: the newest message it saw. */
export async function saveNotes(pageId: string, personId: string, notes: string, userId: string | null, readThrough?: string) {
  await q(
    `INSERT INTO inbox_person_notes (page_id, person_id, notes, updated_by, insight_at) VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (page_id, person_id) DO UPDATE SET notes = EXCLUDED.notes, updated_by = EXCLUDED.updated_by, updated_at = now(),
       insight_at = COALESCE(EXCLUDED.insight_at, inbox_person_notes.insight_at)`,
    [pageId, personId, notes, userId, readThrough ?? null],
  );
}

/**
 * The notes about YouTube commenters go with their comments: deletes those of these Pages' commenters who have no
 * comment left here. Call it after deleting threads, in the same transaction where there is one (`run`). YouTube's
 * channel ids start with "UC"; Facebook's ids are numbers, so its people are never touched.
 */
export const dropYouTubeNotes = (pageIds: string[], run: (sql: string, values: unknown[]) => Promise<unknown> = q) =>
  run(
    `DELETE FROM inbox_person_notes n WHERE n.page_id = ANY($1) AND n.person_id LIKE 'UC%'
       AND NOT EXISTS (SELECT 1 FROM inbox_threads t WHERE t.page_id = n.page_id AND t.source = 'youtube' AND t.person_id = n.person_id)`,
    [pageIds],
  );

type Run = (sql: string, values: unknown[]) => Promise<unknown>;
/** The same for Instagram's commenters, whose ids are stored as "ig:…" (instagram/comments.ts). */
export const dropInstagramNotes = (pageIds: string[], run: Run = q) =>
  run(
    `DELETE FROM inbox_person_notes n WHERE n.page_id = ANY($1) AND n.person_id LIKE 'ig:%'
       AND NOT EXISTS (SELECT 1 FROM inbox_threads t WHERE t.page_id = n.page_id AND t.source = 'instagram' AND t.person_id = n.person_id)`,
    [pageIds],
  );
/** Every Instagram comment of these Pages, with the notes about who wrote them. */
export async function dropInstagramComments(pageIds: string[], run: Run = q) {
  await run("DELETE FROM inbox_threads WHERE page_id = ANY($1) AND source = 'instagram'", [pageIds]);
  await dropInstagramNotes(pageIds, run);
}

/** Until when the AI has read this person's messages for the notes, and how many they sent since. */
export async function insightState(pageId: string, personId: string): Promise<{ readAt: string | null; newItems: number }> {
  if (!personId) return { readAt: null, newItems: 0 };
  const r = await one<{ insight_at: Date | null; n: number }>(
    `SELECT p.insight_at, (SELECT count(*)::int FROM inbox_items i JOIN inbox_threads t ON t.id = i.thread_id
        WHERE t.page_id = $1 AND i.sender_id = $2 AND NOT i.from_page AND i.created_at > p.insight_at) AS n
     FROM inbox_person_notes p WHERE p.page_id = $1 AND p.person_id = $2`,
    [pageId, personId],
  );
  return { readAt: iso(r?.insight_at), newItems: r?.insight_at ? r.n : 0 };
}

/** How the AI read this person's way of chatting, with the newest message it saw. */
export async function getChatStyle(pageId: string, personId: string): Promise<{ style: StoredStyle; readAt: string } | null> {
  if (!personId) return null;
  const r = await one<{ chat_style: StoredStyle | null; chat_style_at: Date | null }>("SELECT chat_style, chat_style_at FROM inbox_person_notes WHERE page_id = $1 AND person_id = $2", [pageId, personId]);
  return r?.chat_style && r.chat_style_at ? { style: r.chat_style, readAt: r.chat_style_at.toISOString() } : null;
}

export async function saveChatStyle(pageId: string, personId: string, style: StoredStyle, readThrough: string) {
  await q(
    `INSERT INTO inbox_person_notes (page_id, person_id, notes, chat_style, chat_style_at) VALUES ($1, $2, '', $3, $4)
     ON CONFLICT (page_id, person_id) DO UPDATE SET chat_style = EXCLUDED.chat_style, chat_style_at = EXCLUDED.chat_style_at`,
    [pageId, personId, JSON.stringify(style), readThrough],
  );
}

/** The person panel's "Chat psychology": the bars, or how many messages are still needed. Free: nothing here asks the AI. */
export async function chatStyleState(pageId: string, personId: string, timezone: string) {
  const needed = MIN_STYLE_MESSAGES;
  if (!personId) return { have: 0, needed, newItems: 0, reading: null };
  const saved = await getChatStyle(pageId, personId);
  const n = await one<{ have: number; newer: number; first: Date | null }>(
    `SELECT count(*)::int AS have, count(*) FILTER (WHERE i.created_at > $3)::int AS newer, min(i.created_at) AS first
     FROM inbox_items i JOIN inbox_threads t ON t.id = i.thread_id
     WHERE t.page_id = $1 AND t.person_id = $2 AND i.sender_id = $2 AND NOT i.from_page AND i.text <> ''`,
    [pageId, personId, saved?.readAt ?? null],
  );
  const base = { have: n?.have ?? 0, needed, newItems: n?.newer ?? 0 };
  if (!saved) return { ...base, newItems: 0, reading: null };
  const [texts, recent] = await Promise.all([
    q<{ id: string; text: string }>("SELECT i.id::text AS id, i.text FROM inbox_items i JOIN inbox_threads t ON t.id = i.thread_id WHERE t.page_id = $1 AND i.id::text = ANY($2) AND i.text <> ''", [pageId, saved.style.traits.flatMap((t) => t.items)]),
    q<{ from_page: boolean; kind: ThreadKind; created_at: Date }>(
      `SELECT i.from_page, t.kind, i.created_at FROM inbox_items i JOIN inbox_threads t ON t.id = i.thread_id
       WHERE t.page_id = $1 AND t.person_id = $2 AND (i.from_page OR i.sender_id = $2) AND i.created_at > now() - make_interval(days => $3)
       ORDER BY i.created_at`,
      [pageId, personId, INTEREST_DAYS + 1],
    ),
  ]);
  const interest = interestBar(recent.map((r) => ({ fromPage: r.from_page, comment: r.kind === "comment", at: r.created_at })), n?.first ?? null, new Date(), timezone);
  const { withheld, tips, care } = saved.style;
  return { ...base, reading: { withheld, tips, care, bars: toBars(saved.style, new Map(texts.map((t) => [t.id, t.text])), interest) } };
}
export type ChatStyleState = Awaited<ReturnType<typeof chatStyleState>>;

export interface HistoryItem {
  id: string;
  fromPage: boolean;
  text: string;
  comment: boolean;
  createdAt: string;
}

/** What this person and the Page wrote to each other, chats and comments together, oldest first. Other people's comments are left out. */
export async function personHistory(pageId: string, personId: string, limit: number): Promise<HistoryItem[]> {
  const rows = await q<{ id: string; from_page: boolean; text: string; kind: ThreadKind; created_at: Date }>(
    `SELECT i.id::text AS id, i.from_page, i.text, t.kind, i.created_at FROM inbox_items i JOIN inbox_threads t ON t.id = i.thread_id
     WHERE t.page_id = $1 AND t.person_id = $2 AND (i.from_page OR i.sender_id = $2) AND i.text <> ''
     ORDER BY i.created_at DESC LIMIT $3`,
    [pageId, personId, limit],
  );
  return rows.reverse().map((r) => ({ id: r.id, fromPage: r.from_page, text: r.text, comment: r.kind === "comment", createdAt: r.created_at.toISOString() }));
}

export async function getDraft(threadId: string): Promise<Draft | null> {
  const r = await one<Record<string, unknown>>(
    `SELECT d.text, d.provider, d.updated_at, COALESCE(NULLIF(u.name, ''), u.email) AS by_name, a.outcome, a.reason, a.provider AS run_provider, a.cost_usd::float8 AS cost
     FROM inbox_drafts d LEFT JOIN users u ON u.id = d.updated_by LEFT JOIN automation_runs a ON a.id = d.run_id WHERE d.thread_id = $1`,
    [threadId],
  );
  return r
    ? {
        text: r.text as string,
        provider: (r.provider as string) ?? null,
        updatedAt: iso(r.updated_at)!,
        updatedByName: (r.by_name as string) ?? null,
        run: r.outcome ? { outcome: r.outcome as string, reason: (r.reason as string) ?? null, provider: (r.run_provider as string) ?? null, costUsd: (r.cost as number) ?? null } : null,
      }
    : null;
}

/** Saves the draft; `provider` undefined keeps the stored one (a person editing an AI draft). Empty text removes it. */
export async function saveDraft(threadId: string, text: string, userId: string, provider?: string | null): Promise<Draft | null> {
  if (!text.trim()) {
    await clearDraft(threadId);
    return null;
  }
  await q(
    `INSERT INTO inbox_drafts (thread_id, text, provider, updated_by) VALUES ($1, $2, $3, $4)
     ON CONFLICT (thread_id) DO UPDATE SET text = EXCLUDED.text, updated_by = EXCLUDED.updated_by, updated_at = now(),
       provider = CASE WHEN $5::boolean THEN EXCLUDED.provider ELSE inbox_drafts.provider END,
       run_id = CASE WHEN $5::boolean THEN NULL ELSE inbox_drafts.run_id END`,
    [threadId, text, provider ?? null, userId, provider !== undefined],
  );
  return getDraft(threadId);
}

/** Open Inboxes look again: a draft the assistant writes or removes changes no thread, so the trigger misses it. */
const TELL = "UPDATE pages SET inbox_rev = inbox_rev + 1 WHERE id = (SELECT t.page_id FROM inbox_threads t JOIN changed c ON c.thread_id = t.id)";

/**
 * Saves what the assistant wrote as the draft. False, and nothing saved, when a person is working on a draft or the
 * team has written since `at`, the message it answers.
 */
export async function saveAssistantDraft(threadId: string, text: string, provider: string | null, runId: string, at: Date): Promise<boolean> {
  const r = await one(
    `WITH changed AS (
       INSERT INTO inbox_drafts (thread_id, text, provider, run_id)
       SELECT $1::uuid, $2::text, $3::text, $4::uuid
       WHERE NOT EXISTS (SELECT 1 FROM inbox_items WHERE thread_id = $1::uuid AND from_page AND NOT automated AND created_at >= $5::timestamptz)
       ON CONFLICT (thread_id) DO UPDATE SET text = EXCLUDED.text, provider = EXCLUDED.provider, run_id = EXCLUDED.run_id, updated_at = now()
       WHERE inbox_drafts.updated_by IS NULL
       RETURNING thread_id
     )
     ${TELL} RETURNING 1 AS ok`,
    [threadId, text, provider, runId, at],
  );
  return !!r;
}

/** Removes a draft the assistant wrote and nobody touched: a newer message made it out of date. */
export async function clearAssistantDraft(threadId: string) {
  await q(`WITH changed AS (DELETE FROM inbox_drafts WHERE thread_id = $1 AND updated_by IS NULL AND run_id IS NOT NULL RETURNING thread_id) ${TELL}`, [threadId]);
}

export async function clearDraft(threadId: string) {
  await q("DELETE FROM inbox_drafts WHERE thread_id = $1", [threadId]);
}

// ---- Writing threads and items (sync, webhook, sending) ------------------------------------

export interface ThreadInput {
  pageId: string;
  kind: ThreadKind;
  fbId: string;
  personId: string;
  personName: string;
  conversationId?: string | null;
  post?: { id: string; message: string | null; permalink: string | null; picture: string | null; createdAt: string | null } | null;
  permalink?: string | null;
  hidden?: boolean;
  /** Facebook unless said. */
  source?: ThreadSource;
}

export interface ItemInput {
  fbId: string;
  fromPage: boolean;
  senderId: string;
  senderName: string;
  text: string;
  createdAt: Date;
  hidden?: boolean;
  liked?: boolean;
  attachments?: Attachment[];
}

/** Inserts or updates a thread; values that aren't known (empty) never erase what's stored. */
export async function upsertThread(t: ThreadInput): Promise<{ id: string; created: boolean }> {
  const r = await one<{ id: string; created: boolean }>(
    `INSERT INTO inbox_threads (page_id, kind, fb_id, person_id, person_name, conversation_id, post_id, post_message, post_permalink, post_picture,
                                post_created_at, permalink, hidden, source)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, COALESCE($13, false), $14)
     ON CONFLICT (page_id, kind, fb_id) DO UPDATE SET
       person_id = COALESCE(NULLIF(EXCLUDED.person_id, ''), inbox_threads.person_id),
       person_name = COALESCE(NULLIF(EXCLUDED.person_name, ''), inbox_threads.person_name),
       conversation_id = COALESCE(EXCLUDED.conversation_id, inbox_threads.conversation_id),
       post_id = COALESCE(EXCLUDED.post_id, inbox_threads.post_id),
       post_message = COALESCE(EXCLUDED.post_message, inbox_threads.post_message),
       post_permalink = COALESCE(EXCLUDED.post_permalink, inbox_threads.post_permalink),
       post_picture = COALESCE(EXCLUDED.post_picture, inbox_threads.post_picture),
       post_created_at = COALESCE(EXCLUDED.post_created_at, inbox_threads.post_created_at),
       permalink = COALESCE(EXCLUDED.permalink, inbox_threads.permalink),
       hidden = COALESCE($13, inbox_threads.hidden)
     RETURNING id, (xmax = 0) AS created`,
    [
      t.pageId,
      t.kind,
      t.fbId,
      t.personId,
      t.personName,
      t.conversationId ?? null,
      t.post?.id ?? null,
      t.post?.message ?? null,
      t.post?.permalink ?? null,
      t.post?.picture ?? null,
      t.post?.createdAt ?? null,
      t.permalink ?? null,
      t.hidden ?? null,
      t.source ?? "facebook",
    ],
  );
  return { id: r!.id, created: r!.created };
}

/**
 * People whose picture is due a lookup: never tried, found but older than two days (Facebook's links expire),
 * or refused more than six hours ago (so a permission granted later shows up the same day). One row per person.
 */
export async function peopleNeedingPictures(pageId: string, kind: ThreadKind, limit: number): Promise<string[]> {
  const rows = await q<{ person_id: string }>(
    `SELECT person_id FROM inbox_threads
      WHERE page_id = $1 AND kind = $2 AND person_id <> '' AND source = 'facebook'
      GROUP BY person_id
     HAVING bool_or(person_picture_at IS NULL)
         OR max(person_picture_at) < now() - CASE WHEN bool_or(person_picture IS NOT NULL) THEN interval '2 days' ELSE interval '6 hours' END
      ORDER BY max(last_activity_at) DESC
      LIMIT $3`,
    [pageId, kind, limit],
  );
  return rows.map((r) => r.person_id);
}

/** Records a lookup for every thread of that person. A failed lookup (null) keeps the picture already stored. */
export async function setPersonPicture(pageId: string, kind: ThreadKind, personId: string, url: string | null) {
  await q(
    `UPDATE inbox_threads SET person_picture = COALESCE($4, person_picture), person_picture_at = now()
      WHERE page_id = $1 AND kind = $2 AND person_id = $3`,
    [pageId, kind, personId, url],
  );
}

/**
 * Upserts items in one statement. Returns how many new items came from the fan. `sent_by` is never overwritten;
 * hidden and liked are only updated when the caller read them from Facebook (`flagsKnown`).
 */
export async function upsertItems(threadId: string, items: ItemInput[], flagsKnown = false): Promise<number> {
  if (!items.length) return 0;
  const rows = await q<{ inserted: boolean; from_page: boolean }>(
    `INSERT INTO inbox_items (thread_id, fb_id, from_page, sender_id, sender_name, text, hidden, liked, created_at, attachments)
     SELECT $1, x.fb_id, x.from_page, x.sender_id, x.sender_name, x.text, x.hidden, x.liked, x.created_at, x.attachments::jsonb
     FROM unnest($2::text[], $3::bool[], $4::text[], $5::text[], $6::text[], $7::bool[], $8::bool[], $9::timestamptz[], $11::text[])
       AS x(fb_id, from_page, sender_id, sender_name, text, hidden, liked, created_at, attachments)
     ON CONFLICT (thread_id, fb_id) DO UPDATE SET
       text = EXCLUDED.text,
       -- Facebook's media links expire: a fresh read replaces them, an empty one never erases them.
       attachments = CASE WHEN EXCLUDED.attachments = '[]'::jsonb THEN inbox_items.attachments ELSE EXCLUDED.attachments END,
       hidden = CASE WHEN $10::boolean THEN EXCLUDED.hidden ELSE inbox_items.hidden END,
       liked = CASE WHEN $10::boolean THEN EXCLUDED.liked ELSE inbox_items.liked END,
       -- Facebook may name people only later, once the app has the permission.
       sender_id = COALESCE(NULLIF(EXCLUDED.sender_id, ''), inbox_items.sender_id),
       sender_name = COALESCE(NULLIF(EXCLUDED.sender_name, ''), inbox_items.sender_name)
     RETURNING (xmax = 0) AS inserted, from_page`,
    [
      threadId,
      items.map((i) => i.fbId),
      items.map((i) => i.fromPage),
      items.map((i) => i.senderId),
      items.map((i) => i.senderName),
      items.map((i) => i.text),
      items.map((i) => i.hidden ?? false),
      items.map((i) => i.liked ?? false),
      items.map((i) => i.createdAt.toISOString()),
      flagsKnown,
      items.map((i) => JSON.stringify(i.attachments ?? [])),
    ],
  );
  return rows.filter((r) => r.inserted && !r.from_page).length;
}

/**
 * Recomputes a thread's summary from its items. A new thread starts as `initialUnread`; an existing one
 * turns unread when new fan items arrived, and stays read otherwise (opening it in the app marks it read).
 * `readOnFacebook`: Facebook counts nothing unread, so a chat whose last message is the Page's was handled there.
 * Being answered is not enough on its own: an automatic reply would hide chats nobody has looked at. Nor is it when
 * the assistant answered last, because it marks messages as seen itself.
 */
export async function refreshThread(threadId: string, o: { created: boolean; initialUnread: boolean; newFanItems: number; readOnFacebook?: boolean }) {
  await q(
    `UPDATE inbox_threads t SET
       last_activity_at = COALESCE(s.last_at, t.last_activity_at),
       last_fan_at = s.last_fan,
       snippet = COALESCE(s.snippet, ''),
       needs_reply = COALESCE(NOT s.last_from_page, false),
       unread = CASE WHEN $2::boolean THEN $3::boolean ELSE (t.unread OR $4::boolean) AND NOT ($5::boolean AND COALESCE(s.last_from_page AND NOT s.last_automated, false)) END
     FROM (
       SELECT max(created_at) AS last_at, max(created_at) FILTER (WHERE NOT from_page) AS last_fan,
              (SELECT text FROM inbox_items WHERE thread_id = $1 ORDER BY created_at DESC LIMIT 1) AS snippet,
              (SELECT from_page FROM inbox_items WHERE thread_id = $1 ORDER BY created_at DESC LIMIT 1) AS last_from_page,
              (SELECT automated FROM inbox_items WHERE thread_id = $1 ORDER BY created_at DESC LIMIT 1) AS last_automated
       FROM inbox_items WHERE thread_id = $1
     ) s
     WHERE t.id = $1`,
    [threadId, o.created, o.initialUnread, o.newFanItems > 0, o.readOnFacebook ?? false],
  );
}

/** Stores a reply sent from the app, with who sent it; null for the assistant, whose replies leave the chat unread for the team. */
export async function addSentItem(threadId: string, fbId: string, text: string, userId: string | null, pageId: string, attachments: Attachment[] = []) {
  await q(
    `INSERT INTO inbox_items (thread_id, fb_id, from_page, sender_id, text, sent_by, created_at, attachments, automated) VALUES ($1, $2, true, $3, $4, $5, now(), $6::jsonb, $5::uuid IS NULL)
     ON CONFLICT (thread_id, fb_id) DO UPDATE SET sent_by = EXCLUDED.sent_by, automated = EXCLUDED.automated`,
    [threadId, fbId, pageId, text, userId, JSON.stringify(attachments)],
  );
  await refreshThread(threadId, { created: false, initialUnread: false, newFanItems: 0 });
  if (userId) await q("UPDATE inbox_threads SET unread = false WHERE id = $1", [threadId]);
}

export async function setItemFlags(itemId: string, flags: { hidden?: boolean; liked?: boolean }) {
  await q("UPDATE inbox_items SET hidden = COALESCE($2, hidden), liked = COALESCE($3, liked) WHERE id = $1", [itemId, flags.hidden ?? null, flags.liked ?? null]);
  // Hiding the top-level comment hides the thread.
  if (flags.hidden !== undefined) {
    await q("UPDATE inbox_threads t SET hidden = $2 FROM inbox_items i WHERE i.id = $1 AND t.id = i.thread_id AND t.fb_id = i.fb_id", [itemId, flags.hidden]);
  }
}

// ---- Sync state -----------------------------------------------------------------------------

export interface SyncState {
  syncedAt: string | null;
  error: string | null;
  permissionMissing: boolean;
}

/** Claims the right to sync, so two requests don't sync the same Page at once. False when synced (or started) recently. */
export async function claimSync(pageId: string, kind: ThreadKind, minSeconds: number): Promise<boolean> {
  const r = await one(
    `INSERT INTO inbox_sync (page_id, kind, started_at) VALUES ($1, $2, now())
     ON CONFLICT (page_id, kind) DO UPDATE SET started_at = now()
     WHERE inbox_sync.started_at < now() - make_interval(secs => $3)
     RETURNING 1 AS ok`,
    [pageId, kind, minSeconds],
  );
  return !!r;
}

/** Connected Pages among these whose Inbox was not synced for a while, longest ago first. The watched Pages are due sooner. */
export async function syncsDue(pageIds: string[], watched: string[], o: { watchedSeconds: number; otherSeconds: number; limit: number }) {
  return q<{ page_id: string; kind: ThreadKind }>(
    `SELECT p.id AS page_id, k.kind FROM pages p CROSS JOIN (VALUES ('message'), ('comment')) k(kind)
     LEFT JOIN inbox_sync s ON s.page_id = p.id AND s.kind = k.kind
     WHERE p.id = ANY($1) AND p.token_enc IS NOT NULL
       AND COALESCE(s.started_at, 'epoch') < now() - make_interval(secs => CASE WHEN p.id = ANY($2) THEN $3::int ELSE $4::int END)
     ORDER BY (p.id = ANY($2)) DESC, COALESCE(s.started_at, 'epoch') LIMIT $5`,
    [pageIds, watched, o.watchedSeconds, o.otherSeconds, o.limit],
  );
}

export async function finishSync(pageId: string, kind: ThreadKind, o: { error: string | null; permissionMissing: boolean }) {
  await q(
    `UPDATE inbox_sync SET synced_at = CASE WHEN $3::text IS NULL THEN now() ELSE synced_at END, error = $3, permission_missing = $4
     WHERE page_id = $1 AND kind = $2`,
    [pageId, kind, o.error, o.permissionMissing],
  );
}

export async function syncState(pageId: string, kind: ThreadKind): Promise<SyncState> {
  const r = await one<{ synced_at: Date | null; error: string | null; permission_missing: boolean }>(
    "SELECT synced_at, error, permission_missing FROM inbox_sync WHERE page_id = $1 AND kind = $2",
    [pageId, kind],
  );
  return { syncedAt: iso(r?.synced_at), error: r?.error ?? null, permissionMissing: r?.permission_missing ?? false };
}

// ---- Webhook events -------------------------------------------------------------------------

/** A customer's message that was just stored, for the automation. */
export interface StoredMessage {
  pageId: string;
  threadId: string;
  mid: string;
  at: Date;
}

async function applyMessage(ev: MessageEvent): Promise<StoredMessage | null> {
  const t = await upsertThread({ pageId: ev.pageId, kind: "message", fbId: ev.personId, personId: ev.personId, personName: "" });
  const fresh = await upsertItems(t.id, [
    { fbId: ev.mid, fromPage: ev.fromPage, senderId: ev.fromPage ? ev.pageId : ev.personId, senderName: "", text: ev.text, createdAt: ev.at, attachments: ev.attachments },
  ]);
  // The assistant's own reply coming back, which may be before the send call has returned.
  const automatic = ev.fromPage && !!(await one(
    `UPDATE inbox_items i SET automated = true WHERE i.thread_id = $1 AND i.fb_id = $2
       AND (i.automated OR EXISTS (SELECT 1 FROM automation_runs r WHERE r.id = $3::uuid AND r.thread_id = $1)) RETURNING 1 AS ok`,
    [t.id, ev.mid, ev.runId],
  ));
  await refreshThread(t.id, { created: t.created, initialUnread: !ev.fromPage, newFanItems: fresh });
  if (automatic) return null;
  if (!ev.fromPage) return { pageId: ev.pageId, threadId: t.id, mid: ev.mid, at: ev.at };
  // Someone answered, here or in Meta Business Suite.
  await personReplied(t.id, null);
  return null;
}

async function applyComment(ev: CommentEvent) {
  const fromPage = ev.fromId === ev.pageId;
  if (ev.verb === "remove") {
    await q("DELETE FROM inbox_threads WHERE page_id = $1 AND kind = 'comment' AND fb_id = $2", [ev.pageId, ev.commentId]);
    const gone = await q<{ thread_id: string }>(
      `DELETE FROM inbox_items i USING inbox_threads t WHERE t.id = i.thread_id AND t.page_id = $1 AND i.fb_id = $2 RETURNING i.thread_id`,
      [ev.pageId, ev.commentId],
    );
    for (const g of gone) await refreshThread(g.thread_id, { created: false, initialUnread: false, newFanItems: 0 });
    return;
  }
  if (ev.verb === "hide" || ev.verb === "unhide") {
    const hidden = ev.verb === "hide";
    await q("UPDATE inbox_threads SET hidden = $3 WHERE page_id = $1 AND kind = 'comment' AND fb_id = $2", [ev.pageId, ev.commentId, hidden]);
    await q(`UPDATE inbox_items i SET hidden = $3 FROM inbox_threads t WHERE t.id = i.thread_id AND t.page_id = $1 AND i.fb_id = $2`, [ev.pageId, ev.commentId, hidden]);
    return;
  }

  // add or edited
  let threadId: string;
  let created = false;
  if (!ev.parentId) {
    if (fromPage) return; // the Page's own top-level comments aren't conversations to answer
    const t = await upsertThread({ pageId: ev.pageId, kind: "comment", fbId: ev.commentId, personId: ev.fromId, personName: ev.fromName, post: { id: ev.postId, message: null, permalink: null, picture: null, createdAt: null } });
    threadId = t.id;
    created = t.created;
  } else {
    const found = await one<{ id: string }>(
      `SELECT t.id FROM inbox_threads t WHERE t.page_id = $1 AND t.kind = 'comment' AND t.fb_id = $2
       UNION ALL
       SELECT i.thread_id FROM inbox_items i JOIN inbox_threads t ON t.id = i.thread_id WHERE t.page_id = $1 AND t.kind = 'comment' AND i.fb_id = $2
       LIMIT 1`,
      [ev.pageId, ev.parentId],
    );
    if (!found) return; // the comment it answers isn't stored yet; the next sync brings the whole thread
    threadId = found.id;
  }
  const fresh = await upsertItems(threadId, [
    { fbId: ev.commentId, fromPage, senderId: ev.fromId, senderName: ev.fromName, text: ev.text, createdAt: ev.at, attachments: ev.attachments },
  ]);
  await refreshThread(threadId, { created, initialUnread: !fromPage, newFanItems: fresh });
}

/** Stores webhook events for Pages we manage; events for other Pages are ignored. Returns the customers' Messenger messages. */
export async function applyEvents(events: InboxEvent[]): Promise<StoredMessage[]> {
  if (!events.length) return [];
  const known = new Set(
    (await q<{ id: string }>("SELECT id FROM pages WHERE id = ANY($1::text[])", [[...new Set(events.map((e) => e.pageId))]])).map((r) => r.id),
  );
  const messages: StoredMessage[] = [];
  for (const ev of events) {
    if (!known.has(ev.pageId)) continue;
    if (ev.type === "message") {
      const m = await applyMessage(ev);
      if (m) messages.push(m);
    } else await applyComment(ev);
  }
  return messages;
}

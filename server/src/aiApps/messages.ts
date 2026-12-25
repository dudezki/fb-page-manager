import type { User } from "../auth.js";
import { one, tx } from "../db.js";
import type { Page } from "../facebook/pages.js";
import { InboxError, syncInbox } from "../inbox/sync.js";
import { sendMessage } from "../inbox/send.js";
import { getThread, listItems, listThreads, syncState, type Item, type Thread } from "../inbox/store.js";
import { findGaps, REPLY_WINDOW_MS, windowLeftMs } from "../inbox/text.js";
import type { Action } from "./actions.js";
import { AiToolError } from "./facebook.js";

/**
 * Messenger for AI apps, on top of the Inbox. An app reads names, text and times, and prepares one reply to someone who
 * wrote in the last 24 hours. Every reply is sent by a person, in Page Manager or on a card (card.ts), who sees the newest messages first:
 * strangers write these chats, so what an AI app makes of them is never enough to send something.
 */

const READ = 30;
/** What the person sees of the chat above a reply that waits: at least this many, and everything new since it was prepared. */
const SHOWN = 3;
/** Kept free before the window closes, so a reply never slips past it on its way to Facebook. */
const MARGIN_MS = 15_000;

const KINDS: Record<string, string> = { image: "Photo", video: "Video", audio: "Voice message", sticker: "Sticker", file: "File" };
const nameOf = (t: Pick<Thread, "personName">) => t.personName.trim() || "Messenger user";
const replyUntil = (t: Thread) => (t.lastFanAt ? new Date(Date.parse(t.lastFanAt) + REPLY_WINDOW_MS).toISOString() : null);
const canReply = (t: Thread) => windowLeftMs(t.lastFanAt) > MARGIN_MS;
const line = (i: Item) => ({ text: i.text, at: i.createdAt, ...(i.attachments.length ? { attached: i.attachments.map((a) => KINDS[a.kind] ?? "File") } : {}) });

/** A chat of this Page. One of another Page, or a comment thread, looks missing. */
async function chatOn(pageId: string, id: string): Promise<Thread> {
  const t = await getThread(id);
  if (!t || t.pageId !== pageId || t.kind !== "message") throw new AiToolError("There is no such chat on this Page. Use list_chats.");
  return t;
}

/** Brings in what the webhook may have missed. Does nothing when that was done in the last minute. */
async function fresh(pageId: string, budgetMs?: number): Promise<string | undefined> {
  await syncInbox(pageId, "message", { budgetMs }).catch((e: unknown) => console.warn("[ai apps] chats not refreshed:", e instanceof Error ? e.message : e));
  const s = await syncState(pageId, "message");
  if (s.permissionMissing) return "Facebook doesn't let Page Manager read this Page's messages: its token needs pages_messaging.";
  return s.error ? `This may be out of date. ${s.error}` : undefined;
}

export async function listChats(page: Page, o: { waitingOnly: boolean; limit: number }) {
  const problem = await fresh(page.id);
  const all = await listThreads(page.id, "message");
  const chats = all.filter((t) => !o.waitingOnly || t.needsReply).slice(0, o.limit);
  return {
    chats: chats.map((t) => ({ chat_id: t.id, name: nameOf(t), last_message: t.snippet, last_message_at: t.lastActivityAt, waits_for_reply: t.needsReply, can_reply_until: canReply(t) ? replyUntil(t) : null })),
    ...(problem ? { problem } : chats.length ? {} : { note: all.length ? "Nobody is waiting for a reply." : "No chats on this Page yet." }),
  };
}

export async function readChat(page: Page, id: string) {
  const t = await chatOn(page.id, id);
  const problem = await fresh(page.id);
  const now = (await getThread(id)) ?? t;
  return {
    chat_id: t.id,
    name: nameOf(now),
    can_reply_until: canReply(now) ? replyUntil(now) : null,
    messages: (await listItems(t.id, READ)).map((i) => ({ from: i.fromPage ? "page" : "person", ...line(i) })),
    ...(problem ? { problem } : {}),
  };
}

const newestFrom = (threadId: string) => one<{ id: string }>("SELECT id FROM inbox_items WHERE thread_id = $1 AND NOT from_page ORDER BY created_at DESC, id LIMIT 1", [threadId]);

/** Checks a reply and writes down which message it answers. */
export async function prepareReply(page: Page, id: string, message: string) {
  const t = await chatOn(page.id, id);
  checkOpen(t);
  // Said without the words themselves: errors stay in the log.
  if (findGaps(message).length) throw new AiToolError("The reply still has blanks in [brackets]. Fill them in first. Ask the person if you don't know them.");
  return { input: { chat_id: t.id, message, person: nameOf(t), answers: (await newestFrom(t.id))?.id }, summary: `Reply to ${nameOf(t)} as ${page.name}` };
}

function checkOpen(t: Thread) {
  if (!canReply(t)) throw new AiToolError(`${nameOf(t)} last wrote more than 24 hours ago, so Facebook won't deliver a reply. It can go out once they write again.`);
  if (!t.personId) throw new AiToolError("Facebook hasn't said yet who this chat is with. Try again after they write.");
}

export interface WaitingChat {
  threadId: string;
  person: string;
  messages: { fromPage: boolean; text: string; at: string; attached?: string[] }[];
  /** The newest message shown, and the newest of theirs: one that arrives late can carry an earlier time. Sent back with the yes, so a newer one is read first. */
  seen: string | null;
  /** Null once the 24 hours are over. */
  replyUntil: string | null;
  /** Since the reply was prepared, the person wrote again or someone answered. */
  since: "wrote" | "answered" | null;
  /** The Page's own assistant is answering this chat; sending takes it over. */
  assistant: boolean;
}

/** What belongs beside a reply that waits. Null when the chat is gone. */
export async function waitingChat(a: Action): Promise<WaitingChat | null> {
  const t = a.pageId ? await chatOn(a.pageId, String(a.input.chat_id)).catch(() => null) : null;
  if (!t) return null;
  const recent = await listItems(t.id, READ);
  const last = recent.at(-1);
  const theirs = await newestFrom(t.id);
  // One that arrived late can sit above the Page's own last message, so theirs is looked up by itself.
  const at = (itemId: unknown) => recent.findIndex((i) => i.id === itemId);
  const from = [Math.max(0, recent.length - SHOWN), at(theirs?.id), at(a.input.answers) + 1].filter((n) => n >= 0 && n < recent.length);
  const items = recent.slice(Math.min(...from, recent.length));
  const start = items.findIndex((i) => !i.fromPage);
  return {
    threadId: t.id,
    person: nameOf(t),
    messages: items.slice(Math.max(0, start)).map((i) => ({ fromPage: i.fromPage, ...line(i) })),
    seen: last ? `${last.id}.${theirs?.id ?? ""}` : null,
    replyUntil: canReply(t) ? replyUntil(t) : null,
    since: last?.fromPage && last.createdAt > a.createdAt ? "answered" : theirs && theirs.id !== a.input.answers ? "wrote" : null,
    assistant: t.handler === "assistant",
  };
}

/** Before a yes counts: the chat is as the person saw it, and the reply can still be delivered. */
export async function checkSeen(a: Action, seen: string | undefined) {
  await fresh(a.pageId!, 4_000);
  const t = await chatOn(a.pageId!, String(a.input.chat_id));
  checkOpen(t);
  if ((await waitingChat(a))?.seen !== seen) throw new InboxError("There is a newer message in this chat. Read it, then send.", 409);
}

/** Sends what was approved, as a normal answer inside the 24 hours. A draft someone is writing in the Inbox stays. */
export async function sendReply(a: Action, user: User) {
  const t = await chatOn(a.input.page_id, String(a.input.chat_id));
  checkOpen(t);
  await sendMessage(t, String(a.input.message), user, undefined, { keepDraft: true });
  return { status: "sent", chat_id: t.id };
}

/** Puts the reply in the Inbox's reply box and drops the request: both, or neither. */
export async function moveToInbox(a: Action, user: User): Promise<{ threadId: string }> {
  const t = await chatOn(a.pageId!, String(a.input.chat_id));
  await tx(async (c) => {
    const mine = await c.query("UPDATE ai_actions SET status = 'declined', approved_by = $2, error = 'Moved to the Inbox to edit.', finished_at = now() WHERE id = $1 AND status = 'waiting' RETURNING id", [a.id, user.id]);
    if (!mine.rows.length) throw new InboxError("This request was already settled.", 409);
    // A draft a person is writing is theirs. The assistant's own drafts name nobody.
    const saved = await c.query(
      `INSERT INTO inbox_drafts (thread_id, text, updated_by) VALUES ($1, $2, $3)
       ON CONFLICT (thread_id) DO UPDATE SET text = EXCLUDED.text, provider = NULL, run_id = NULL, updated_by = EXCLUDED.updated_by, updated_at = now()
       WHERE inbox_drafts.updated_by IS NULL OR inbox_drafts.text = EXCLUDED.text RETURNING thread_id`,
      [t.id, String(a.input.message), user.id],
    );
    if (!saved.rows.length) throw new InboxError("This chat already has a draft. Send or clear it in the Inbox first.", 409);
  });
  return { threadId: t.id };
}

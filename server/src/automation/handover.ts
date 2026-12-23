import { one, q } from "../db.js";
import { ASKED_TO_STOP } from "./walk.js";

/**
 * Who is answering a chat. On a Page whose assistant is On, a chat is with the assistant, with a person, or with
 * nobody yet. In Test the assistant only watches, so a chat's state is never changed there.
 */

export interface AutomationEvent {
  pageId: string;
  threadId?: string | null;
  kind: "pause" | "resume" | "take_over" | "give_back" | "mode" | "deploy" | "rollback";
  detail?: string | null;
  /** Null when the assistant did it itself. */
  userId: string | null;
}

export const logEvent = (e: AutomationEvent) =>
  q("INSERT INTO automation_events (page_id, thread_id, kind, detail, user_id) VALUES ($1, $2, $3, $4, $5)", [e.pageId, e.threadId ?? null, e.kind, e.detail ?? null, e.userId]);

/**
 * The assistant takes a chat it is about to answer. `was` is who had it when that was decided: false when that changed
 * meanwhile, so a person who just stepped in keeps it. `waiting`: it was still waiting for the team (`stillWaiting`).
 */
export async function assistantTakes(threadId: string, was: string, waiting = false): Promise<boolean> {
  return !!(await one("UPDATE inbox_threads SET handler = 'assistant', handler_at = now() WHERE id = $1 AND handler = $2 AND (NOT $3::boolean OR handed_over_at = handler_at) RETURNING 1 AS ok", [threadId, was, waiting]));
}

/**
 * Whether the assistant passed this chat to the team and nobody has picked it up. It goes on answering then, and the
 * chat stays marked for the team: a handover nobody saw, or one after a hiccup, must not leave a customer with silence.
 * Taking over moves `handler_at` on, and a person's reply clears the handover. Someone who asked to stop is left alone.
 */
export const stillWaiting = (o: { handler: string; since: Date | null; handedOverAt: Date | null; reason: string | null }): boolean =>
  o.handler === "person" && !!o.since && o.handedOverAt?.getTime() === o.since.getTime() && o.reason !== ASKED_TO_STOP;

/** The assistant passes the chat to the team: it counts as waiting until a person answers. A person who has it already keeps it as it is. */
export async function handOver(threadId: string, reason: string) {
  await q("UPDATE inbox_threads SET handler = 'person', handler_at = now(), handed_over_at = now(), handover_reason = $2 WHERE id = $1 AND handler <> 'person'", [threadId, reason]);
}

/**
 * A person sent a reply, from this app (`userId`) or from Facebook (null). That settles a handover, and on a Page that
 * is On it silences the assistant in this chat. Taking the chat from the assistant this way is logged like Take over.
 */
export async function personReplied(threadId: string, userId: string | null) {
  const r = await one<{ page_id: string; was: string; is_on: boolean }>(
    `UPDATE inbox_threads t SET
       handler = CASE WHEN o.is_on THEN 'person' ELSE 'none' END, handler_at = CASE WHEN o.is_on THEN now() END, handed_over_at = NULL, handover_reason = NULL
     FROM (SELECT x.id, x.handler AS was, COALESCE(a.mode = 'on', false) AS is_on FROM inbox_threads x LEFT JOIN automation_pages a ON a.page_id = x.page_id WHERE x.id = $1) o
     WHERE t.id = o.id AND (o.is_on OR t.handler <> 'none' OR t.handed_over_at IS NOT NULL)
     RETURNING t.page_id, o.was, o.is_on`,
    [threadId],
  );
  if (r?.is_on && r.was === "assistant") await logEvent({ pageId: r.page_id, threadId, kind: "take_over", detail: userId ? "by replying" : "by replying on Facebook", userId });
}

/** False when the chat was not the assistant's to take. */
export async function takeOver(threadId: string, userId: string): Promise<boolean> {
  const r = await one<{ page_id: string }>("UPDATE inbox_threads SET handler = 'person', handler_at = now() WHERE id = $1 AND handler = 'assistant' RETURNING page_id", [threadId]);
  if (r) await logEvent({ pageId: r.page_id, threadId, kind: "take_over", userId });
  return !!r;
}

/** The assistant answers the next message again. It never answers what is already there. */
export async function giveBack(threadId: string, userId: string): Promise<boolean> {
  const r = await one<{ page_id: string }>(
    "UPDATE inbox_threads SET handler = 'none', handler_at = NULL, handed_over_at = NULL, handover_reason = NULL WHERE id = $1 AND handler = 'person' RETURNING page_id",
    [threadId],
  );
  if (r) await logEvent({ pageId: r.page_id, threadId, kind: "give_back", userId });
  return !!r;
}

/**
 * Whether a person still has the chat. They keep it until nobody wrote for `quietHours`; 0 means until it is given
 * back. `times`: when messages were written, oldest first, up to and including the one being answered.
 */
export function personInCharge(o: { handler: string; since: Date | null; times: Date[]; quietHours: number }): boolean {
  if (o.handler !== "person") return false;
  if (!o.quietHours || !o.since) return true;
  let last = o.since.getTime();
  for (const t of o.times) {
    if (t.getTime() <= last) continue;
    if (t.getTime() - last >= o.quietHours * 3_600_000) return false;
    last = t.getTime();
  }
  return true;
}

import type { User } from "../auth.js";
import { GraphError, graphPost } from "../facebook/graph.js";
import { getPageToken } from "../facebook/pages.js";
import { addSentItem, clearDraft, setItemFlags, type Thread } from "./store.js";
import { friendlyError, InboxError, isPermissionError } from "./sync.js";
import { agentWindowLeftMs, findGaps, windowLeftMs } from "./text.js";

/** Everything that reaches Facebook from the Inbox. Each call follows a person pressing a button; nothing is automatic. */

async function tokenFor(pageId: string) {
  const token = await getPageToken(pageId);
  if (!token) throw new InboxError("This Page has no token. Connect it in Settings.", 409);
  return token;
}

function facebookRefused(e: unknown, permissions: string): never {
  if (isPermissionError(e)) throw new InboxError(`Facebook refused: the Page token needs ${permissions}. Your text is kept.`, 403);
  if (e instanceof GraphError) {
    // 10 / 2018278: the message was sent outside the allowed window.
    if (e.subcode === 2018278 || e.subcode === 2018108) throw new InboxError("Couldn't send: Facebook says the reply window closed. Your text is kept.", 409);
    throw new InboxError(`Couldn't send: ${e.friendly} Your text is kept.`, 502);
  }
  throw new InboxError(`Couldn't send: ${friendlyError(e)} Your text is kept.`, 502);
}

function checkText(text: string) {
  const gaps = findGaps(text);
  if (gaps.length) throw new InboxError(`Fill in ${gaps.map((g) => `[${g}]`).join(", ")} before sending.`, 400);
}

/**
 * Sends a Messenger reply and records who sent it. Within 24 hours of the person's last message it is a normal
 * response; from 24 hours to 7 days it goes with Meta's HUMAN_AGENT tag, which is only for replies a person writes
 * and sends (as here: nothing is sent without pressing Send). Facebook refuses the tag unless the app has Meta's
 * Human Agent permission.
 */
export async function sendMessage(thread: Thread, text: string, user: User) {
  if (thread.kind !== "message") throw new InboxError("This is a comment thread. Reply publicly instead.", 400);
  checkText(text);
  const standard = windowLeftMs(thread.lastFanAt) > 0;
  if (!standard && !agentWindowLeftMs(thread.lastFanAt)) {
    throw new InboxError("Facebook only lets Pages reply within 7 days of the person's last message. Copy your reply into the Facebook app instead.", 409);
  }
  if (!thread.personId) throw new InboxError("This chat has no recipient yet. Refresh the Inbox and try again.", 409);
  const token = await tokenFor(thread.pageId);
  let r: { message_id?: string };
  try {
    r = await graphPost<{ message_id?: string }>(`${thread.pageId}/messages`, token, {
      recipient: JSON.stringify({ id: thread.personId }),
      ...(standard ? { messaging_type: "RESPONSE" } : { messaging_type: "MESSAGE_TAG", tag: "HUMAN_AGENT" }),
      message: JSON.stringify({ text }),
    });
  } catch (e) {
    if (!standard && e instanceof GraphError) {
      throw new InboxError(
        `Facebook refused the reply after 24 hours: ${e.friendly} Replies after 24 hours need Meta's Human Agent permission for this app (App Review). Your text is kept.`,
        403,
      );
    }
    facebookRefused(e, "pages_messaging");
  }
  await addSentItem(thread.id, r.message_id ?? `local:${Date.now()}`, text, user.id, thread.pageId);
  await clearDraft(thread.id);
}

/** Replies publicly under the thread's top-level comment and records who sent it. */
export async function replyToComment(thread: Thread, text: string, user: User) {
  if (thread.kind !== "comment") throw new InboxError("This is a Messenger chat. Send a message instead.", 400);
  checkText(text);
  const token = await tokenFor(thread.pageId);
  let r: { id?: string };
  try {
    r = await graphPost<{ id?: string }>(`${thread.fbId}/comments`, token, { message: text });
  } catch (e) {
    facebookRefused(e, "pages_manage_engagement");
  }
  await addSentItem(thread.id, r.id ?? `local:${Date.now()}`, text, user.id, thread.pageId);
  await clearDraft(thread.id);
}

/** Hides or unhides a comment on Facebook (visible only to its writer and their friends while hidden). */
export async function setCommentHidden(pageId: string, item: { id: string; fbId: string }, hidden: boolean) {
  const token = await tokenFor(pageId);
  try {
    await graphPost(item.fbId, token, { is_hidden: hidden });
  } catch (e) {
    if (isPermissionError(e)) throw new InboxError("Facebook refused: the Page token needs pages_manage_engagement.", 403);
    throw new InboxError(friendlyError(e), 502);
  }
  await setItemFlags(item.id, { hidden });
}

/** Likes a comment as the Page. */
export async function likeComment(pageId: string, item: { id: string; fbId: string }) {
  const token = await tokenFor(pageId);
  try {
    await graphPost(`${item.fbId}/likes`, token, {});
  } catch (e) {
    if (isPermissionError(e)) throw new InboxError("Facebook refused: the Page token needs pages_manage_engagement.", 403);
    throw new InboxError(friendlyError(e), 502);
  }
  await setItemFlags(item.id, { liked: true });
}

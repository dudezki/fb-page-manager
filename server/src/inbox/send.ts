import type { User } from "../auth.js";
import { personReplied } from "../automation/handover.js";
import { GraphError, graphPost } from "../facebook/graph.js";
import { imageMime } from "../facebook/imageModels.js";
import { getPageToken } from "../facebook/pages.js";
import { getImage, imageBytes } from "../studio/studio.js";
import type { Attachment } from "./attachments.js";
import { addSentItem, clearAssistantDraft, clearDraft, setItemFlags, type Thread } from "./store.js";
import { config } from "../config.js";
import { friendlyError, InboxError, isPermissionError } from "./sync.js";
import { agentWindowLeftMs, findGaps, windowLeftMs } from "./text.js";
import { runMark } from "./webhook.js";

/**
 * Everything that reaches Facebook from the Inbox. Each call follows a person pressing a button, except the two at the
 * end, which the assistant uses on a Page that is On (automation/run.ts).
 */

async function tokenFor(pageId: string) {
  const token = await getPageToken(pageId);
  if (!token) throw new InboxError("This Page has no token. Connect it in Settings.", 409);
  return token;
}

function facebookRefused(e: unknown, permissions: string, what: "text" | "photo" = "text"): never {
  const kept = what === "photo" ? "Your text and photo are kept." : "Your text is kept.";
  const couldnt = what === "photo" ? "Couldn't send the photo" : "Couldn't send";
  if (isPermissionError(e)) throw new InboxError(`Facebook refused: the Page token needs ${permissions}. ${kept}`, 403, e);
  if (e instanceof GraphError) {
    // 10 / 2018278: the message was sent outside the allowed window.
    if (e.subcode === 2018278 || e.subcode === 2018108) throw new InboxError(`${couldnt}: Facebook says the reply window closed. ${kept}`, 409, e);
    throw new InboxError(`${couldnt}: ${e.friendly} ${kept}`, 502, e);
  }
  throw new InboxError(`${couldnt}: ${friendlyError(e)} ${kept}`, 502, e);
}

/** One photo from the Page's Assets, ready to send. */
export interface ReplyPhoto {
  file: Blob;
  name: string;
  /** How it shows in the conversation until the next sync brings Facebook's own link. */
  attachment: Attachment;
}

/** Facebook takes attachments up to 25 MB; photos here are far smaller, so the limit posts use applies. */
const MAX_PHOTO_BYTES = 10 * 1024 ** 2;

/** Loads a library image of this Page. An image of another Page looks missing. */
export async function replyPhoto(imageId: string, pageId: string): Promise<ReplyPhoto> {
  const img = await getImage(imageId);
  if (!img || img.pageId !== pageId || (img.purpose as string) === "reference") throw new InboxError("That photo is no longer in Assets. Pick another one.", 404);
  const bytes = await imageBytes(img.id);
  if (!bytes) throw new InboxError("That photo is no longer in Assets. Pick another one.", 404);
  const mime = imageMime(bytes);
  if (mime !== "image/jpeg" && mime !== "image/png") throw new InboxError("Facebook takes JPEG or PNG photos, and this one is another format. Pick another one.", 415);
  if (bytes.length > MAX_PHOTO_BYTES) throw new InboxError("This photo is over 10 MB. Pick a smaller one.", 413);
  return {
    file: new Blob([new Uint8Array(bytes)], { type: mime }),
    name: mime === "image/png" ? "photo.png" : "photo.jpg",
    attachment: { kind: "image", url: `/api/ai-images/${img.id}/image` },
  };
}

const form = (fields: Record<string, string>, field: string, photo: ReplyPhoto) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  f.set(field, photo.file, photo.name);
  return f;
};

function checkText(text: string) {
  const gaps = findGaps(text);
  if (gaps.length) throw new InboxError(`Fill in ${gaps.map((g) => `[${g}]`).join(", ")} before sending.`, 400);
}

/**
 * What this app writes down once Facebook has the reply. A database error here must not look like a failed send: the
 * person would send it again. A reply that wasn't recorded comes back with the next sync, without its sender's name.
 */
async function record(work: () => Promise<unknown>) {
  try {
    await work();
  } catch (e) {
    console.error("[inbox] sent, but not recorded:", e instanceof Error ? e.message : e);
  }
}

/**
 * Sends a Messenger reply and records who sent it. Within 24 hours of the person's last message it is a normal
 * response; from 24 hours to 7 days it goes with Meta's HUMAN_AGENT tag, which is only for replies a person writes
 * and sends (as here: nothing is sent without pressing Send). Facebook refuses the tag unless the app has Meta's
 * Human Agent permission. Messenger has no photo with a caption, so a photo goes first as its own message, then the
 * text. Returns a warning when the photo went out and the text did not. `keepDraft`: the reply was written elsewhere, so
 * only a draft of the assistant goes, not one a person is writing.
 */
export async function sendMessage(thread: Thread, text: string, user: User, photo?: ReplyPhoto, o: { keepDraft?: boolean } = {}): Promise<{ warning: string | null }> {
  if (thread.kind !== "message") throw new InboxError("This is a comment thread. Reply publicly instead.", 400);
  checkText(text);
  const standard = windowLeftMs(thread.lastFanAt) > 0;
  if (!standard && !agentWindowLeftMs(thread.lastFanAt)) {
    throw new InboxError("Facebook only lets Pages reply within 7 days of the person's last message. Copy your reply into the Facebook app instead.", 409);
  }
  if (!thread.personId) throw new InboxError("This chat has no recipient yet. Refresh the Inbox and try again.", 409);
  if (photo && !standard) throw new InboxError("Photos can only be sent within 24 hours of the person's last message. Your text and photo are kept.", 409);
  const token = await tokenFor(thread.pageId);
  if (photo) {
    let sent: { message_id?: string };
    try {
      sent = await graphPost<{ message_id?: string }>(
        `${thread.pageId}/messages`,
        token,
        form({ recipient: JSON.stringify({ id: thread.personId }), messaging_type: "RESPONSE", message: JSON.stringify({ attachment: { type: "image", payload: {} } }) }, "filedata", photo),
      );
    } catch (e) {
      return facebookRefused(e, "pages_messaging", "photo");
    }
    await record(() => addSentItem(thread.id, sent.message_id ?? `local:${Date.now()}`, "Sent a photo", user.id, thread.pageId, [photo.attachment]));
    await record(() => personReplied(thread.id, user.id));
    if (!text) {
      await record(() => clearDraft(thread.id));
      return { warning: null };
    }
  }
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
    if (photo) return { warning: `The photo was sent, but not the text: ${friendlyError(e)} Your text is kept.` };
    facebookRefused(e, "pages_messaging");
  }
  await record(() => addSentItem(thread.id, r.message_id ?? `local:${Date.now()}`, text, user.id, thread.pageId));
  await record(() => (o.keepDraft ? clearAssistantDraft(thread.id) : clearDraft(thread.id)));
  await record(() => personReplied(thread.id, user.id));
  return { warning: null };
}

/** Replies publicly under the thread's top-level comment and records who sent it. */
export async function replyToComment(thread: Thread, text: string, user: User, photo?: ReplyPhoto) {
  if (thread.kind !== "comment") throw new InboxError("This is a Messenger chat. Send a message instead.", 400);
  checkText(text);
  const token = await tokenFor(thread.pageId);
  let r: { id?: string };
  try {
    r = await graphPost<{ id?: string }>(`${thread.fbId}/comments`, token, photo ? form(text ? { message: text } : {}, "source", photo) : { message: text });
  } catch (e) {
    facebookRefused(e, "pages_manage_engagement", photo ? "photo" : "text");
  }
  await record(() => addSentItem(thread.id, r.id ?? `local:${Date.now()}`, text, user.id, thread.pageId, photo ? [photo.attachment] : []));
  await record(() => clearDraft(thread.id));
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

// ---- Automatic replies ---------------------------------------------------------------------------

/** An automatic reply that did not go out, or may not have. */
export class AutoSendError extends Error {
  constructor(
    message: string,
    /** Facebook said no. Otherwise it was never asked, or never answered. */
    readonly refused: boolean,
  ) {
    super(message);
  }
}

/** The assistant's requests fail sooner than a person's: its whole run has to fit in one function call. */
const AUTO_TIMEOUT_MS = 20_000;

/**
 * Sends one automatic reply, as a normal response inside the 24 hours and never with a message tag. A photo goes first
 * as its own message. Nothing is tried twice: after a timeout Facebook may have delivered it, and a customer must not
 * get the same answer again. Returns the text's Facebook id.
 */
export async function sendAutomatic(thread: Thread, runId: string, text: string, photoId: string | null): Promise<string> {
  if (!config.automaticSending) throw new AutoSendError("automatic sending is locked", false);
  if (thread.kind !== "message" || !thread.personId || !text.trim() || findGaps(text).length) throw new AutoSendError("the reply can’t be sent as it is", false);
  if (!windowLeftMs(thread.lastFanAt)) throw new AutoSendError("the 24 hours to reply are over", false);
  const post = async (work: (token: string) => Promise<{ message_id?: string }>) => {
    const token = await getPageToken(thread.pageId);
    if (!token) throw new AutoSendError("this Page has no token. Connect it in Settings", false);
    try {
      return (await work(token)).message_id ?? `local:${Date.now()}`;
    } catch (e) {
      if (e instanceof GraphError) throw new AutoSendError(`Facebook refused the reply: ${e.friendly}`, true);
      throw new AutoSendError("Facebook didn’t confirm the reply, so it may not have arrived", false);
    }
  };
  const to = { recipient: JSON.stringify({ id: thread.personId }), messaging_type: "RESPONSE" };
  const metadata = runMark(runId);
  if (photoId) {
    const photo = await replyPhoto(photoId, thread.pageId).catch((e: unknown) => {
      throw new AutoSendError(e instanceof InboxError ? e.message : "its photo couldn’t be read", false);
    });
    const message = JSON.stringify({ attachment: { type: "image", payload: {} }, metadata });
    const mid = await post((token) => graphPost(`${thread.pageId}/messages`, token, form({ ...to, message }, "filedata", photo), AUTO_TIMEOUT_MS));
    await record(() => addSentItem(thread.id, mid, "Sent a photo", null, thread.pageId, [photo.attachment]));
  }
  const mid = await post((token) => graphPost(`${thread.pageId}/messages`, token, { ...to, message: JSON.stringify({ text, metadata }) }, AUTO_TIMEOUT_MS));
  await record(() => addSentItem(thread.id, mid, text, null, thread.pageId));
  return mid;
}

/** "Seen" and "typing…", shown to the customer. Meta wants each in a request of its own, without a message. */
export async function senderAction(pageId: string, personId: string, action: "mark_seen" | "typing_on" | "typing_off") {
  if (!config.automaticSending || !personId) return;
  await graphPost(`${pageId}/messages`, await tokenFor(pageId), { recipient: JSON.stringify({ id: personId }), sender_action: action }, 5_000);
}

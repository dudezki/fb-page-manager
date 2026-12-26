import { attachmentText, fromWebhookComment, fromWebhookMessage, type Attachment } from "./attachments.js";
import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Meta webhook helpers with no database or network: checking the verification handshake and the
 * X-Hub-Signature-256 header, and turning a webhook body into Inbox events.
 */

const sameText = (a: string, b: string) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

/** The challenge to echo when Meta verifies the callback URL, or null to refuse. */
export function verifyChallenge(query: Record<string, unknown>, verifyToken: string | undefined): string | null {
  if (!verifyToken) return null;
  const mode = query["hub.mode"];
  const token = query["hub.verify_token"];
  const challenge = query["hub.challenge"];
  if (mode !== "subscribe" || typeof token !== "string" || typeof challenge !== "string") return null;
  if (challenge.length > 200 || !sameText(token, verifyToken)) return null;
  return challenge;
}

/** True when the header is `sha256=` + the HMAC-SHA256 of the exact raw body with the app secret. */
export function verifySignature(raw: Buffer, header: string | string[] | undefined, appSecret: string | undefined): boolean {
  if (!appSecret || typeof header !== "string" || !header.startsWith("sha256=")) return false;
  const given = header.slice("sha256=".length).trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(given)) return false;
  const expected = createHmac("sha256", appSecret).update(raw).digest("hex");
  return timingSafeEqual(Buffer.from(given, "hex"), Buffer.from(expected, "hex"));
}

export interface MessageEvent {
  type: "message";
  pageId: string;
  /** The fan's Page-scoped id (PSID). */
  personId: string;
  fromPage: boolean;
  mid: string;
  text: string;
  attachments: Attachment[];
  at: Date;
  /** On an echo: the Meta app that sent it. Absent for customers' messages. */
  appId: string | null;
  /** On an echo of an automatic reply: the run that sent it. */
  runId: string | null;
}

/** Sent with every automatic message and returned in its echo, which is how the assistant's own messages are told from a person's. */
export const runMark = (runId: string) => `assistant:${runId}`;
const runOf = (metadata: string) => /^assistant:([0-9a-f-]{36})$/.exec(metadata)?.[1] ?? null;

export interface CommentEvent {
  type: "comment";
  pageId: string;
  verb: "add" | "edited" | "remove" | "hide" | "unhide";
  commentId: string;
  postId: string;
  /** The comment this one replies to; null for a top-level comment on the post. */
  parentId: string | null;
  fromId: string;
  fromName: string;
  text: string;
  attachments: Attachment[];
  at: Date;
}

export type InboxEvent = MessageEvent | CommentEvent;

/** What a message without text (a photo, sticker or file) shows as. */
export const ATTACHMENT_TEXT = "Sent an attachment";

const str = (v: unknown) => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "");
const obj = (v: unknown) => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const arr = (v: unknown) => (Array.isArray(v) ? v : []);
const VERBS = new Set(["add", "edited", "remove", "hide", "unhide"]);

/** Inbox events from a webhook body. Anything else (reads, deliveries, reactions, other objects) is skipped. */
export function parseWebhook(body: unknown): InboxEvent[] {
  const root = obj(body);
  if (!root || root.object !== "page") return [];
  const out: InboxEvent[] = [];
  for (const e of arr(root.entry)) {
    const entry = obj(e);
    const pageId = str(entry?.id);
    if (!entry || !pageId) continue;

    for (const m of arr(entry.messaging)) {
      const ev = obj(m);
      const message = obj(ev?.message);
      if (!ev || !message || message.is_deleted) continue;
      const sender = str(obj(ev.sender)?.id);
      const recipient = str(obj(ev.recipient)?.id);
      const mid = str(message.mid);
      if (!sender || !recipient || !mid) continue;
      const fromPage = message.is_echo === true || sender === pageId;
      const personId = fromPage ? recipient : sender;
      const ts = Number(ev.timestamp);
      const attachments = fromWebhookMessage(message);
      out.push({
        type: "message",
        pageId,
        personId,
        fromPage,
        mid,
        text: str(message.text) || attachmentText(attachments),
        attachments,
        at: Number.isFinite(ts) && ts > 0 ? new Date(ts) : new Date(),
        appId: fromPage ? str(message.app_id) || null : null,
        runId: fromPage ? runOf(str(message.metadata)) : null,
      });
    }

    for (const c of arr(entry.changes)) {
      const change = obj(c);
      const v = obj(change?.value);
      if (!change || change.field !== "feed" || !v || v.item !== "comment") continue;
      const verb = str(v.verb);
      const commentId = str(v.comment_id);
      const postId = str(v.post_id);
      if (!VERBS.has(verb) || !commentId || !postId) continue;
      const parent = str(v.parent_id);
      const from = obj(v.from);
      const ts = Number(v.created_time);
      out.push({
        type: "comment",
        pageId,
        verb: verb as CommentEvent["verb"],
        commentId,
        postId,
        parentId: parent && parent !== postId ? parent : null,
        fromId: str(from?.id),
        fromName: str(from?.name),
        text: str(v.message),
        attachments: fromWebhookComment(v),
        at: Number.isFinite(ts) && ts > 0 ? new Date(ts * 1000) : new Date(),
      });
    }
  }
  return out;
}

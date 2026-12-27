import { ApiError, request } from "../api";

/** Inbox API: Messenger chats and Page comments, drafts, notes and replies. Mirrors server/src/routes/inbox.ts. */

export type ThreadKind = "message" | "comment";

export interface InboxThread {
  id: string;
  pageId: string;
  kind: ThreadKind;
  /** Where it came from. YouTube and Instagram: a comment on the Page's channel or account, shown to the super admin only. */
  source: "facebook" | "youtube" | "instagram";
  fbId: string;
  personId: string;
  personName: string;
  /** Facebook profile picture; null shows initials. The link expires, and a sync refreshes it. */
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
  draftAt: string | null;
  /** Who answers this chat while the Page's assistant is on. */
  handler: "none" | "assistant" | "person";
  /** Set while a chat the assistant passed on waits for a person, with why. */
  handedOverAt: string | null;
  handoverReason: string | null;
  tags: string[];
}
export const SOURCE_NAMES = { facebook: "Facebook", youtube: "YouTube", instagram: "Instagram" } as const;
/** Who a thread is with. Not every source says who wrote. */
export const personOf = (t: InboxThread) => t.personName || (t.kind === "message" ? "Messenger user" : `${SOURCE_NAMES[t.source]} user`);
/** Waiting for a person: handed over, or unread and not being answered by the assistant. The server counts the same way. */
export const isWaiting = (t: InboxThread) => !!t.handedOverAt || (t.unread && t.handler !== "assistant");

/** A photo, video, voice note, sticker or file. Links are Facebook's and expire; a sync refreshes them. */
export interface InboxAttachment {
  kind: "image" | "video" | "audio" | "file" | "sticker";
  url: string;
  previewUrl?: string;
  name?: string;
  width?: number;
  height?: number;
}

export interface InboxItem {
  id: string;
  fbId: string;
  fromPage: boolean;
  senderName: string;
  text: string;
  hidden: boolean;
  liked: boolean;
  attachments: InboxAttachment[];
  sentByName: string | null;
  /** Sent by the assistant. */
  automated: boolean;
  createdAt: string;
}

/** The comment a chat was opened for by Facebook. `post` is null when the comment isn't in the Inbox. */
export interface ChatComment {
  url: string;
  post: { message: string; picture: string | null } | null;
  attachments: InboxAttachment[];
}

export interface InboxDraft {
  text: string;
  provider: string | null;
  updatedAt: string;
  updatedByName: string | null;
  /** The automatic run that wrote it, when it was not sent. */
  run: { outcome: string; reason: string | null; provider: string | null; costUsd: number | null } | null;
}

export interface YouTubeInbox {
  /** Replies go out as it. */
  channel: string;
  reconnect: boolean;
  /** The channel gave the access comments need. */
  canRead: boolean;
  syncedAt: string | null;
  error: string | null;
}
export interface InstagramInbox {
  /** The username replies go out as. */
  account: string;
  reconnect: boolean;
  /** The Page's token may read comments. */
  canRead: boolean;
  syncedAt: string | null;
  error: string | null;
}
export interface InboxList {
  kind: ThreadKind;
  threads: InboxThread[];
  counts: { message: number; comment: number; youtube: number; instagram: number };
  connected: boolean;
  /** The Page's YouTube channel, for the super admin on Comments; null without one. */
  youtube: YouTubeInbox | null;
  /** The same for its Instagram account. */
  instagram: InstagramInbox | null;
  sync: { syncedAt: string | null; error: string | null; permissionMissing: boolean; permissions: string[] };
}

export interface InsightState {
  readAt: string | null;
  newItems: number;
}

export interface SavedReply {
  id: string;
  name: string;
  text: string;
}

/** How a person chats: a level from 1 to 5 in words, with why and a real message behind it. Interest is counted, not read by the AI. */
export interface StyleBar {
  key: string;
  label: string;
  level: number;
  word: string;
  why: string;
  basedOn: number | null;
  quote: string | null;
}

/** "Chat psychology" for the person panel. `have` of `needed` messages; `reading` is null until the AI has read the chat. */
export interface ChatStyle {
  have: number;
  needed: number;
  newItems: number;
  reading: { withheld: boolean; bars: StyleBar[]; tips: string[]; care: "none" | "low" | "attached" } | null;
}

/** Notes the AI proposes after reading the chat, line by line. Nothing is saved until Keep; how they chat is saved already. */
export interface Insight {
  chatStyle: ChatStyle;
  lines: { text: string; kind: "same" | "added" | "removed" }[];
  notes: string;
  read: number;
  readThrough: string;
  provider: string;
  costUsd: number | null;
}

/** A message in English. `same`: it already was. The server stores nothing. */
export interface ItemTranslation {
  text: string;
  language: string;
  same: boolean;
  provider: string;
  costUsd: number | null;
}

export interface ThreadDetail {
  thread: InboxThread;
  items: InboxItem[];
  /** By message id: the notices Facebook puts in a chat it opened because of a comment. */
  comments: Record<string, ChatComment>;
  draft: InboxDraft | null;
  notes: string;
  /** Until when the AI has read this person's messages for the notes (null: never), and how many they sent since. */
  insight: InsightState;
  chatStyle: ChatStyle;
  /** The Page's saved replies with the person's name filled in. Empty when the Page has none. */
  savedReplies: SavedReply[];
  person: { messages: number; firstMessageAt: string | null; lastMessageAt: string | null; comments: number; hiddenComments: number };
  /** Messages only: time left in Meta's 24-hour reply window, 0 when closed. */
  replyWindowMs: number | null;
  /** Messages only: time left to reply as a human agent (up to 7 days), 0 when closed. */
  agentWindowMs: number | null;
}

export const INBOX_LIMITS = { message: 2000, comment: 8000, instagram: 2200, notes: 2000, instruction: 400, savedName: 60, savedText: 2000, savedCount: 50 } as const;

const enc = encodeURIComponent;

export interface WebhookSetup {
  callbackUrl: string;
  verifyToken: string;
  hasAppSecret: boolean;
}

export interface PageCounts {
  message: number;
  /** Facebook comments without a reply. */
  comment: number;
  /** The same on the Page's YouTube channel; 0 for anyone but the super admin. */
  youtube: number;
  /** The same on its Instagram account. */
  instagram: number;
  /** Goes up with every change to that Page's Inbox. */
  rev: number;
}

export const inboxApi = {
  /** What is waiting on every Page the person may use. `live`: the server also offers a live connection. */
  counts: (pageId?: string) => request<{ live: boolean; pages: Record<string, PageCounts> }>("GET", `/api/inbox/counts${pageId ? `?page=${enc(pageId)}` : ""}`),
  // Per-Page webhook setup (super admin): each Page may come from its own Meta app.
  webhook: (pageId: string) => request<WebhookSetup>("GET", `/api/pages/${enc(pageId)}/inbox/webhook`),
  setAppSecret: (pageId: string, appSecret: string | null) =>
    request<{ ok: true; hasAppSecret: boolean }>("PUT", `/api/pages/${enc(pageId)}/inbox/webhook`, { appSecret }),
  subscribeWebhook: (pageId: string) => request<{ ok: true }>("POST", `/api/pages/${enc(pageId)}/inbox/subscribe`, {}),
  /** `stored`: what the app already has, without waiting for Facebook. */
  list: (pageId: string, kind: ThreadKind, stored = false) => request<InboxList>("GET", `/api/pages/${enc(pageId)}/inbox?kind=${kind}${stored ? "&sync=0" : ""}`),
  refresh: (pageId: string, kind: ThreadKind) => request<InboxList>("POST", `/api/pages/${enc(pageId)}/inbox/refresh`, { kind }),
  thread: (id: string) => request<ThreadDetail>("GET", `/api/inbox/threads/${enc(id)}`),
  saveDraft: (id: string, text: string) => request<{ draft: InboxDraft | null }>("PUT", `/api/inbox/threads/${enc(id)}/draft`, { text }),
  discardDraft: (id: string) => request<{ ok: true }>("DELETE", `/api/inbox/threads/${enc(id)}/draft`),
  aiDraft: (id: string, body: { instruction?: string; current?: string }, signal?: AbortSignal) =>
    request<{ text: string; provider: string; draft: InboxDraft | null }>("POST", `/api/inbox/threads/${enc(id)}/draft`, body, signal),
  /** A person's message or comment, in English. */
  translate: (itemId: string, signal?: AbortSignal) => request<ItemTranslation>("POST", `/api/inbox/items/${enc(itemId)}/translate`, {}, signal),
  /** The draft in the person's language, saved as the draft. `draft` is null when it already was in it. */
  translateDraft: (id: string, text: string, signal?: AbortSignal) =>
    request<{ text: string; language: string; provider: string; costUsd: number | null; draft: InboxDraft | null }>("POST", `/api/inbox/threads/${enc(id)}/draft/translate`, { text }, signal),
  draftPrompt: (id: string, body: { instruction?: string; current?: string }) =>
    request<{ system: string; prompt: string; provider: string }>("POST", `/api/inbox/threads/${enc(id)}/draft/prompt`, body),
  saveNotes: (id: string, notes: string, readThrough?: string) =>
    request<{ ok: true; insight: InsightState }>("PUT", `/api/inbox/threads/${enc(id)}/notes`, { notes, readThrough }),
  readChat: (id: string, signal?: AbortSignal) => request<Insight>("POST", `/api/inbox/threads/${enc(id)}/insight`, {}, signal),
  savedReplies: (pageId: string) => request<{ replies: SavedReply[] }>("GET", `/api/pages/${enc(pageId)}/saved-replies`),
  /** Replaces the Page's whole list, in this order. */
  setSavedReplies: (pageId: string, replies: { name: string; text: string }[]) =>
    request<{ replies: SavedReply[] }>("PUT", `/api/pages/${enc(pageId)}/saved-replies`, { replies }),
  /** `warning` says so when the photo went out but the text did not. */
  send: (id: string, text: string, imageId?: string) =>
    request<ThreadDetail & { warning: string | null }>("POST", `/api/inbox/threads/${enc(id)}/send`, { text, imageId }),
  takeOver: (id: string) => request<{ thread: InboxThread }>("POST", `/api/inbox/threads/${enc(id)}/take-over`, {}),
  giveBack: (id: string) => request<{ thread: InboxThread }>("POST", `/api/inbox/threads/${enc(id)}/give-back`, {}),
  hide: (itemId: string, hidden: boolean) => request<ThreadDetail>("POST", `/api/inbox/items/${enc(itemId)}/hide`, { hidden }),
  like: (itemId: string) => request<ThreadDetail>("POST", `/api/inbox/items/${enc(itemId)}/like`, {}),
};

/** "Sent a photo" and the like stand in for a message without words. */
const STAND_IN = /^Sent (an attachment|a photo|\d+ photos|a video|a voice message|a sticker|a file|\d+ files)$/;
export const isStandIn = (i: InboxItem) => !!i.attachments.length && STAND_IN.test(i.text.trim());
/** A person's own words, not only emoji, numbers or links: worth translating. Same rule as the server. */
export const canTranslate = (i: InboxItem) => !i.fromPage && !isStandIn(i) && /\p{L}/u.test(i.text.replace(/(?:https?:\/\/|www\.)\S+/gi, " "));

/** Short bracketed gaps the AI leaves for facts it doesn't know, e.g. "[café name]". Same rule as the server. */
const GAP = /\[([^[\]\n]{1,40})\](?!\()/gu;
export const findGaps = (text: string) => [...text.matchAll(GAP)].map((m) => m[1]!.trim()).filter(Boolean);

/** Splits text into plain and gap parts, for highlighting gaps behind the textarea. */
export function gapParts(text: string): { text: string; gap: boolean }[] {
  const out: { text: string; gap: boolean }[] = [];
  let last = 0;
  for (const m of text.matchAll(GAP)) {
    if (!m[1]!.trim()) continue;
    if (m.index! > last) out.push({ text: text.slice(last, m.index), gap: false });
    out.push({ text: m[0], gap: true });
    last = m.index! + m[0].length;
  }
  if (last < text.length) out.push({ text: text.slice(last), gap: false });
  return out;
}

export { ApiError };

import { ApiError, request } from "../api";

/** Inbox API: Messenger chats and Page comments, drafts, notes and replies. Mirrors server/src/routes/inbox.ts. */

export type ThreadKind = "message" | "comment";

export interface InboxThread {
  id: string;
  pageId: string;
  kind: ThreadKind;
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
}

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
  createdAt: string;
}

export interface InboxDraft {
  text: string;
  provider: string | null;
  updatedAt: string;
  updatedByName: string | null;
}

export interface InboxList {
  kind: ThreadKind;
  threads: InboxThread[];
  counts: { message: number; comment: number };
  connected: boolean;
  sync: { syncedAt: string | null; error: string | null; permissionMissing: boolean; permissions: string[] };
}

export interface ThreadDetail {
  thread: InboxThread;
  items: InboxItem[];
  draft: InboxDraft | null;
  notes: string;
  person: { messages: number; firstMessageAt: string | null; lastMessageAt: string | null; comments: number; hiddenComments: number };
  /** Messages only: time left in Meta's 24-hour reply window, 0 when closed. */
  replyWindowMs: number | null;
  /** Messages only: time left to reply as a human agent (up to 7 days), 0 when closed. */
  agentWindowMs: number | null;
}

export const INBOX_LIMITS = { message: 2000, comment: 8000, notes: 2000, instruction: 400 } as const;

const enc = encodeURIComponent;

export interface WebhookSetup {
  callbackUrl: string;
  verifyToken: string;
  hasAppSecret: boolean;
}

export const inboxApi = {
  // Per-Page webhook setup (super admin): each Page may come from its own Meta app.
  webhook: (pageId: string) => request<WebhookSetup>("GET", `/api/pages/${enc(pageId)}/inbox/webhook`),
  setAppSecret: (pageId: string, appSecret: string | null) =>
    request<{ ok: true; hasAppSecret: boolean }>("PUT", `/api/pages/${enc(pageId)}/inbox/webhook`, { appSecret }),
  subscribeWebhook: (pageId: string) => request<{ ok: true }>("POST", `/api/pages/${enc(pageId)}/inbox/subscribe`, {}),
  list: (pageId: string, kind: ThreadKind) => request<InboxList>("GET", `/api/pages/${enc(pageId)}/inbox?kind=${kind}`),
  refresh: (pageId: string, kind: ThreadKind) => request<InboxList>("POST", `/api/pages/${enc(pageId)}/inbox/refresh`, { kind }),
  thread: (id: string) => request<ThreadDetail>("GET", `/api/inbox/threads/${enc(id)}`),
  saveDraft: (id: string, text: string) => request<{ draft: InboxDraft | null }>("PUT", `/api/inbox/threads/${enc(id)}/draft`, { text }),
  discardDraft: (id: string) => request<{ ok: true }>("DELETE", `/api/inbox/threads/${enc(id)}/draft`),
  aiDraft: (id: string, body: { instruction?: string; current?: string }, signal?: AbortSignal) =>
    request<{ text: string; provider: string; draft: InboxDraft | null }>("POST", `/api/inbox/threads/${enc(id)}/draft`, body, signal),
  draftPrompt: (id: string, body: { instruction?: string; current?: string }) =>
    request<{ system: string; prompt: string; provider: string }>("POST", `/api/inbox/threads/${enc(id)}/draft/prompt`, body),
  saveNotes: (id: string, notes: string) => request<{ ok: true }>("PUT", `/api/inbox/threads/${enc(id)}/notes`, { notes }),
  send: (id: string, text: string) => request<ThreadDetail>("POST", `/api/inbox/threads/${enc(id)}/send`, { text }),
  hide: (itemId: string, hidden: boolean) => request<ThreadDetail>("POST", `/api/inbox/items/${enc(itemId)}/hide`, { hidden }),
  like: (itemId: string) => request<ThreadDetail>("POST", `/api/inbox/items/${enc(itemId)}/like`, {}),
};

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

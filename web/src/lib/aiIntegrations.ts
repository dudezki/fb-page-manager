import { request } from "../api";
import { when } from "../format";

/** AI apps (ChatGPT, Claude) connected through the MCP endpoint: what each may do, what waits for a yes, and the log. Super admin only. */
export type Scope = "pages:read" | "pages:publish" | "pages:manage" | "messages:read" | "messages:send" | "pages:delete" | "youtube:read" | "youtube:publish" | "youtube:manage" | "youtube:delete" | "instagram:read" | "instagram:publish" | "instagram:manage" | "instagram:delete";
export type ApproveIn = "chat" | "app";
export interface Tool {
  name: string;
  title: string;
  scope: Scope;
  /** This permission is enough too. */
  or?: Scope[];
  limit?: string;
  /** The same, without our own daily cap. */
  uncapped?: string;
}
export interface Connection {
  id: string;
  clientId: string;
  clientName: string;
  pageIds: string[];
  scopes: Scope[];
  toolsOff: string[];
  approveIn: ApproveIn;
  /** Replies to messages: sent only here, or ("card") also in the chat, by the app's own question or a card. */
  repliesIn: "app" | "card";
  /** Where a list of scheduled posts to delete is approved. */
  deletesIn: "app" | "card";
  /** A card needs a passed test, the app's own question doesn't: whether the app keeps the card's code from its AI. */
  cardState: "untested" | "passed" | "failed";
  /** May send more than 10 videos a day to YouTube. */
  noDailyCap: boolean;
  connectedAt: string | null;
  lastUsedAt: string | null;
  by: string;
  mine: boolean;
}
export interface Action {
  id: string;
  connectionId: string;
  pageId: string | null;
  tool: string;
  status: "waiting" | "running" | "done" | "failed" | "unknown" | "refused" | "declined";
  summary: string;
  /** `also`: the details for YouTube and Instagram of a video that goes there too. `thumbnail_at`: which of a video's files is its thumbnail. */
  input: { /** Old beside new, while it waits. */ changes?: { label: string; before: string; after: string }[]; /** Which file is the picture that is there now. */ before_at?: number; /** Why there is no old picture. */ no_before?: string; message?: string; also?: string; youtube?: object; instagram?: object; /** Whether comments go on or off, or one is hidden. */ on?: boolean; hidden?: boolean; thumbnail_at?: number; reply?: string; title?: string; scheduled_for?: string; media?: string[]; chat_id?: string; person?: string };
  result: { permalink?: string | null } | null;
  error: string | null;
  createdAt: string;
  /** The list of videos it was asked for in, answered as one. */
  groupId?: string | null;
}
/** Several videos an AI app asked for at once (Figma 109): one list, one yes. */
export interface VideoRow {
  id: string;
  title: string;
  page: string;
  kind: string;
  words: string;
  detail: string;
  when: string | null;
  state: "waiting" | "running" | "done" | "failed" | "unknown" | "cant";
  reason: string | null;
  mark: { text: string; tone: "warn" | "bad" | "plain" } | null;
  thumb: boolean;
  url: string | null;
}
export interface VideoList {
  id: string;
  app: string;
  createdAt: string;
  phase: "asking" | "posting" | "stopped" | "settled" | "declined" | "replaced";
  scheduling: boolean;
  /** It holds scheduled posts to delete, not videos to post. */
  deleting: boolean;
  places: string;
  title: string;
  lead: { strong?: string; text?: string; at?: string; tone?: "ok" | "warn" | "bad" } | null;
  ai: string;
  waiting: number;
  running: number;
  done: number;
  failed: number;
  stoppable: boolean;
  rows: VideoRow[];
  show: number;
  fold: string;
}
/** The chat a waiting reply belongs to. */
export interface WaitingChat {
  threadId: string;
  person: string;
  messages: { fromPage: boolean; text: string; at: string; attached?: string[] }[];
  /** The newest message shown; sent along with the yes, so a newer one is read first. */
  seen: string | null;
  /** Null once Facebook's 24 hours are over. */
  replyUntil: string | null;
  since: "wrote" | "answered" | null;
  /** The Page's own assistant is answering this chat. */
  assistant: boolean;
}
export type LoggedAction = Action & { app: string; pageName: string | null; chat?: WaitingChat | null; going?: boolean };
export interface Overview {
  endpoint: string;
  connections: Connection[];
  pages: { id: string; name: string }[];
  waiting: LoggedAction[];
  /** What can be given here: YouTube and Instagram only where they are switched on. */
  scopes: { id: Scope }[];
  tools: Tool[];
}
export type ConnectionPatch = Partial<Pick<Connection, "pageIds" | "scopes" | "toolsOff" | "approveIn" | "repliesIn" | "deletesIn" | "noDailyCap">>;
export interface PageTest {
  id: string;
  name: string;
  token: { status: string; detail?: string; expires_at?: string };
  permissions: { known: boolean; detail?: string; permissions?: { permission: string; granted: boolean; needed_for: string }[] } | null;
}
/** What an AI app sends along when it asks to be connected; passed on to the server as it came. */
export type ConnectRequest = Record<string, string>;
export interface ConnectInfo {
  app: { name: string; host: string };
  scopes: { id: Scope; asked: boolean }[];
  pages: { id: string; name: string }[];
}

const at = (id: string) => `/api/ai-connections/${encodeURIComponent(id)}`;
const act = (id: string) => `/api/ai-actions/${encodeURIComponent(id)}`;
export const aiIntegrationsApi = {
  overview: () => request<Overview>("GET", "/api/ai-connections"),
  update: (id: string, patch: ConnectionPatch) => request<Omit<Connection, "by" | "mine">>("PATCH", at(id), patch),
  revoke: (id: string) => request<{ ok: true }>("DELETE", at(id)),
  test: (id: string) => request<{ pages: PageTest[] }>("POST", `${at(id)}/test`),
  activity: (before?: string) => request<{ actions: LoggedAction[]; next: string | null }>("GET", `/api/ai-actions${before ? `?before=${encodeURIComponent(before)}` : ""}`),
  one: (id: string) => request<LoggedAction>("GET", act(id)),
  approve: (id: string, seen?: string | null) => request<Action>("POST", `${act(id)}/approve`, seen ? { seen } : {}),
  /** Puts a reply in the chat's reply box and drops the request. */
  edit: (id: string) => request<{ threadId: string }>("POST", `${act(id)}/edit`),
  decline: (id: string) => request<{ ok: true }>("POST", `${act(id)}/decline`),
  picture: (id: string, n: number) => `${act(id)}/media/${n}`,
  list: (id: string) => request<VideoList>("GET", `/api/ai-groups/${id}`),
  answerList: (id: string, answer: "approve" | "decline" | "stop" | "retry", leaveOut: string[] = []) => request<VideoList>("POST", `/api/ai-groups/${id}/${answer}`, answer === "approve" ? { leaveOut } : {}),
  thumbnail: (id: string, row: string) => `/api/ai-groups/${id}/thumbnail/${row}`,
  connectInfo: (r: ConnectRequest) => request<ConnectInfo>("POST", "/api/ai-connections/request", r),
  connect: (body: { request: ConnectRequest; pageIds: string[]; scopes: Scope[]; approveIn: ApproveIn; noDailyCap: boolean }) => request<{ redirectTo: string }>("POST", "/api/ai-connections/approve", body),
  deny: (r: ConnectRequest) => request<{ redirectTo: string }>("POST", "/api/ai-connections/deny", { request: r }),
};

export const SCOPE_NAMES: Record<Scope, string> = { "pages:read": "Read", "pages:publish": "Publish", "pages:manage": "Manage", "messages:read": "Read messages", "messages:send": "Reply to messages", "pages:delete": "Delete", "youtube:read": "Read YouTube", "youtube:publish": "Publish to YouTube", "youtube:manage": "Manage YouTube", "youtube:delete": "Delete from YouTube", "instagram:read": "Read Instagram", "instagram:publish": "Publish to Instagram", "instagram:manage": "Manage Instagram", "instagram:delete": "Delete from Instagram" };

/** A row of its own under "Publish to YouTube". */
export const NO_DAILY_CAP = { title: "No daily limit on YouTube uploads", about: "Otherwise 10 a day. YouTube’s own limits still apply." };

/** Whose logo to show (ModelLogo), from the address the app is known by. */
export function maker(address: string): string {
  if (/(^|[./])(chatgpt|openai)\.com/.test(address)) return "openai";
  if (/(^|[./])(claude\.ai|claude\.com|anthropic\.com)/.test(address)) return "anthropic";
  return address.replace(/^https:\/\//, "");
}

/** The company that receives what the app reads. */
export function company(address: string): string {
  const m = maker(address);
  return m === "openai" ? "OpenAI" : m === "anthropic" ? "Anthropic" : `the maker of ${m.split("/")[0]}`;
}

/** Turning a permission on or off. Answering messages needs reading them, and changing YouTube or Instagram needs reading it, so those move together. */
const NEEDS: Partial<Record<Scope, Scope>> = { "messages:send": "messages:read", "youtube:publish": "youtube:read", "youtube:manage": "youtube:read", "youtube:delete": "youtube:read", "instagram:publish": "instagram:read", "instagram:manage": "instagram:read", "instagram:delete": "instagram:read" };
export function withScope(scopes: Scope[], s: Scope, on: boolean): Scope[] {
  const also = on ? [NEEDS[s]].filter((x) => !!x) as Scope[] : (Object.keys(NEEDS) as Scope[]).filter((x) => NEEDS[x] === s);
  const rest = scopes.filter((x) => x !== s && !also.includes(x));
  return on ? [...rest, ...also, s] : rest;
}

/** "Ana", or "this person" when Facebook hides the name. */
export const firstName = (person: string) => (person === "Messenger user" ? "this person" : person.split(/\s+/)[0]!);

/** "4:10 PM today" */
export function clockDay(iso: string): string {
  const d = new Date(iso);
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((day(d) - day(new Date())) / 86_400_000);
  const name = days === 0 ? "today" : days === 1 ? "tomorrow" : days === -1 ? "yesterday" : `on ${d.toLocaleDateString(undefined, { month: "short", day: "numeric" })}`;
  return `${d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })} ${name}`;
}

const pictures = (n: number) => (n === 1 ? "1 photo" : `${n} photos`);

/** What a yes does, in a few words: the line on top, and the buttons. */
export function askOf(a: LoggedAction): { title: string; yes: string; no: string; danger?: boolean } {
  const page = a.pageName ?? "your Page";
  const at = a.input.scheduled_for;
  const send = (what: string) => ({ title: `${at ? "Schedule" : "Post"} ${what} on ${[page, a.input.youtube && "YouTube", a.input.instagram && "Instagram"].filter(Boolean).join(", ").replace(/, ([^,]+)$/, a.input.youtube || a.input.instagram ? " and $1" : ", $1")}${at ? ` for ${when(at)}` : ""}`, yes: at ? "Schedule" : "Post now", no: "Decline" });
  switch (a.tool) {
    case "create_text_post":
      return send("a text post");
    case "publish_photo":
    case "schedule_post":
      return send(a.input.media?.length ? pictures(a.input.media.length) : "a text post");
    case "publish_video":
      return send(`the video “${a.input.title ?? ""}”`);
    case "publish_reel":
      return send(`the Reel “${a.input.title ?? ""}”`);
    case "update_post":
      return { title: `Change a post on ${page}`, yes: "Change post", no: "Decline" };
    case "delete_post":
      return { title: `Delete a post from ${page}`, yes: "Delete post", no: "Keep it", danger: true };
    case "update_video_thumbnail":
      return { title: `Change a video thumbnail on ${page}`, yes: "Change thumbnail", no: "Decline" };
    case "reply_to_comment":
      return { title: `Reply to a comment on ${page}`, yes: "Send reply", no: "Decline" };
    case "send_message":
      return { title: `Reply to ${a.input.person ?? "a message"} on ${page}`, yes: "Send reply", no: "Decline" };
    case "youtube_publish_video":
      return { title: `${at ? "Schedule" : "Post"} a video on the YouTube channel of ${page}${at ? ` for ${when(at)}` : ""}`, yes: at ? "Schedule" : "Post to YouTube", no: "Decline" };
    case "youtube_retry_upload":
      return { title: `Try a YouTube upload of ${page} again`, yes: "Try again", no: "Decline" };
    case "youtube_cancel_upload":
      return { title: `Stop a YouTube upload of ${page}`, yes: "Stop upload", no: "Keep it", danger: true };
    case "youtube_update_video":
      return { title: `Change a YouTube video of ${page}`, yes: "Change video", no: "Decline" };
    case "youtube_set_thumbnail":
      return { title: `Change a YouTube thumbnail of ${page}`, yes: "Change thumbnail", no: "Decline" };
    case "youtube_reply_to_comment":
      return { title: `Reply to a YouTube comment as the channel of ${page}`, yes: "Send reply", no: "Decline" };
    case "youtube_update_channel":
      return { title: `Change the YouTube channel of ${page}`, yes: "Change channel", no: "Decline" };
    case "youtube_set_banner":
      return { title: `Change the YouTube banner of ${page}`, yes: "Change banner", no: "Decline" };
    case "update_page_picture":
      return { title: `Change the picture of ${page}`, yes: "Change picture", no: "Decline" };
    case "update_page_cover":
      return { title: `Change the cover of ${page}`, yes: "Change cover", no: "Decline" };
    case "update_page_details":
      return { title: `Change the details of ${page}`, yes: "Change details", no: "Decline" };
    case "youtube_delete_video":
      return { title: `Delete a video from the YouTube channel of ${page}`, yes: "Delete video", no: "Keep it", danger: true };
    case "instagram_publish_reel":
      return { title: `${at ? "Schedule" : "Post"} a Reel on the Instagram account of ${page}${at ? ` for ${when(at)}` : ""}`, yes: at ? "Schedule" : "Post to Instagram", no: "Decline" };
    case "instagram_publish_upload":
      return { title: `${at ? "Schedule" : "Post"} a Reel only on the Instagram account of ${page}${at ? ` for ${when(at)}` : ""}`, yes: at ? "Schedule" : "Post to Instagram", no: "Decline" };
    case "instagram_publish_photo": {
      const n = a.input.media?.length ?? 1;
      return { title: `Post ${n === 1 ? "a photo" : `${n} photos`} only on the Instagram account of ${page}`, yes: "Post to Instagram", no: "Decline" };
    }
    case "instagram_change_scheduled":
      return { title: `Change a scheduled Reel of ${page} on Instagram`, yes: "Change Reel", no: "Decline" };
    case "instagram_retry_post":
      return { title: `Try an Instagram post of ${page} again`, yes: "Try again", no: "Decline" };
    case "instagram_cancel_post":
      return { title: `Stop an Instagram post of ${page}`, yes: "Stop post", no: "Keep it", danger: true };
    case "instagram_reply_to_comment":
      return { title: `Reply to an Instagram comment as the account of ${page}`, yes: "Send reply", no: "Decline" };
    case "instagram_hide_comment":
      return { title: `${a.input.hidden ? "Hide" : "Show"} an Instagram comment of ${page}`, yes: a.input.hidden ? "Hide comment" : "Show comment", no: "Decline" };
    case "instagram_set_comments":
      return { title: `Turn comments ${a.input.on ? "on" : "off"} for an Instagram post of ${page}`, yes: a.input.on ? "Turn on" : "Turn off", no: "Decline" };
    case "instagram_update_settings":
      return { title: `Change the Instagram settings of ${page}`, yes: "Change settings", no: "Decline" };
    case "instagram_delete_post":
      return { title: `Delete a post from the Instagram account of ${page}`, yes: "Delete post", no: "Keep it", danger: true };
    default:
      return { title: a.summary, yes: "Approve", no: "Decline" };
  }
}

/** The words it is about. A new post shows its own text; for the others the summary also says what is there now. */
export function wordsOf(a: LoggedAction, whole = false): string {
  const own = a.input.message;
  // Shown as a table of old and new; the line on top only says which.
  if (a.input.changes) return whole ? (own ?? "") : a.input.changes.map((c) => c.label).join(", ");
  if (comparesPictures(a) && a.status === "waiting") return a.input.no_before ?? (whole ? "" : "The old and the new picture");
  // For YouTube and Instagram the server wrote out what a yes does; its first line says which video.
  if (own && platformOf(a) !== "Facebook" && !whole) return a.input.reply ? `“${a.input.reply.replace(/\s+/g, " ")}”` : own.split("\n")[0]!;
  if (own && a.tool !== "update_post" && a.tool !== "reply_to_comment") return whole ? [own, a.input.also].filter(Boolean).join("\n\n") : `“${own.replace(/\s+/g, " ")}”`;
  // An edit or reply is judged by its full new text, which the summary cuts short.
  if (own && whole) {
    const at = a.summary.lastIndexOf(`“${own.slice(0, 20)}`); // the new text may hold quotes of its own
    return `${a.summary.slice(0, at < 0 ? undefined : at).trim()}\n\n${own}`;
  }
  return a.summary.slice(Math.max(0, a.summary.indexOf("“")));
}

export const onYouTube = (a: Action) => a.tool.startsWith("youtube_");
export const onInstagram = (a: Action) => a.tool.startsWith("instagram_");
export const platformOf = (a: Action) => (onYouTube(a) ? "YouTube" : onInstagram(a) ? "Instagram" : "Facebook");
export const deletes = (a: Action) => ["delete_post", "youtube_delete_video", "instagram_delete_post"].includes(a.tool);

/** Swaps a picture that is there now: both are shown, the old one first. */
export const comparesPictures = (a: Action) => ["update_page_picture", "update_page_cover", "youtube_set_banner"].includes(a.tool);

/** Which of the request's files are pictures to show. A video itself can't be shown, its thumbnail can. */
export function picturesOf(a: Action): number[] {
  if (comparesPictures(a)) {
    const all = (a.input.media ?? []).map((_m, i) => i);
    return a.input.before_at === undefined ? all : [a.input.before_at, ...all.filter((i) => i !== a.input.before_at)];
  }
  if (a.input.thumbnail_at !== undefined) return [a.input.thumbnail_at];
  return ["publish_photo", "schedule_post", "update_video_thumbnail", "youtube_set_thumbnail", "instagram_publish_reel", "instagram_publish_upload", "instagram_publish_photo"].includes(a.tool) ? (a.input.media ?? []).map((_m, i) => i) : [];
}

/** Where to look when nobody knows whether it went through. */
export const lookAt = (a: Action) => (onYouTube(a) ? { label: "Look at the channel", url: "https://studio.youtube.com/" } : onInstagram(a) ? { label: "Look on Instagram", url: "https://www.instagram.com/" } : { label: "Look at the Page", url: `https://www.facebook.com/${encodeURIComponent(a.pageId ?? "")}` });

/** Only an address on Facebook, YouTube or Instagram itself is worth a link. */
export function resultLink(a: Action): string | null {
  const p = a.result?.permalink;
  if (!p) return null;
  const url = p.startsWith("/") ? `https://www.facebook.com${p}` : p;
  return URL.canParse(url) && { YouTube: /^https:\/\/www\.youtube\.com\//, Instagram: /^https:\/\/(www\.)?instagram\.com\//, Facebook: /^https:\/\/([a-z0-9-]+\.)*facebook\.com\// }[platformOf(a)].test(url) ? url : null;
}

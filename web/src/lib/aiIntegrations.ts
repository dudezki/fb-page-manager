import { request } from "../api";
import { when } from "../format";

/** AI apps (ChatGPT, Claude) connected through the MCP endpoint: what each may do, what waits for a yes, and the log. Super admin only. */
export type Scope = "pages:read" | "pages:publish" | "pages:manage" | "messages:read" | "messages:send" | "pages:delete";
export type ApproveIn = "chat" | "app";
export interface Tool {
  name: string;
  title: string;
  scope: Scope;
  limit?: string;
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
  /** A card needs a passed test, the app's own question doesn't: whether the app keeps the card's code from its AI. */
  cardState: "untested" | "passed" | "failed";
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
  input: { message?: string; title?: string; scheduled_for?: string; media?: string[]; chat_id?: string; person?: string };
  result: { permalink?: string | null } | null;
  error: string | null;
  createdAt: string;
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
export type LoggedAction = Action & { app: string; pageName: string | null; chat?: WaitingChat | null };
export interface Overview {
  endpoint: string;
  connections: Connection[];
  pages: { id: string; name: string }[];
  waiting: LoggedAction[];
  tools: Tool[];
}
export type ConnectionPatch = Partial<Pick<Connection, "pageIds" | "scopes" | "toolsOff" | "approveIn" | "repliesIn">>;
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
  connectInfo: (r: ConnectRequest) => request<ConnectInfo>("POST", "/api/ai-connections/request", r),
  connect: (body: { request: ConnectRequest; pageIds: string[]; scopes: Scope[]; approveIn: ApproveIn }) => request<{ redirectTo: string }>("POST", "/api/ai-connections/approve", body),
  deny: (r: ConnectRequest) => request<{ redirectTo: string }>("POST", "/api/ai-connections/deny", { request: r }),
};

export const SCOPE_NAMES: Record<Scope, string> = { "pages:read": "Read", "pages:publish": "Publish", "pages:manage": "Manage", "messages:read": "Read messages", "messages:send": "Reply to messages", "pages:delete": "Delete" };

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

/** Turning a permission on or off. Answering messages needs reading them, so those two move together. */
export function withScope(scopes: Scope[], s: Scope, on: boolean): Scope[] {
  const also: Scope[] = on && s === "messages:send" ? ["messages:read"] : !on && s === "messages:read" ? ["messages:send"] : [];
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
  const send = (what: string) => ({ title: `${at ? "Schedule" : "Post"} ${what} on ${page}${at ? ` for ${when(at)}` : ""}`, yes: at ? "Schedule" : "Post now", no: "Decline" });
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
    default:
      return { title: a.summary, yes: "Approve", no: "Decline" };
  }
}

/** The words it is about. A new post shows its own text; for the others the summary also says what is there now. */
export function wordsOf(a: LoggedAction, whole = false): string {
  const own = a.input.message;
  if (own && a.tool !== "update_post" && a.tool !== "reply_to_comment") return whole ? own : `“${own.replace(/\s+/g, " ")}”`;
  // An edit or reply is judged by its full new text, which the summary cuts short.
  if (own && whole) {
    const at = a.summary.lastIndexOf(`“${own.slice(0, 20)}`); // the new text may hold quotes of its own
    return `${a.summary.slice(0, at < 0 ? undefined : at).trim()}\n\n${own}`;
  }
  return a.summary.slice(Math.max(0, a.summary.indexOf("“")));
}

/** Only an address on Facebook itself is worth a link. */
export function facebookLink(a: Action): string | null {
  const p = a.result?.permalink;
  if (!p) return null;
  const url = p.startsWith("/") ? `https://www.facebook.com${p}` : p;
  return URL.canParse(url) && /^https:\/\/([a-z0-9-]+\.)*facebook\.com\//.test(url) ? url : null;
}

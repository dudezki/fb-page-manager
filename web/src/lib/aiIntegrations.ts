import { request } from "../api";
import { when } from "../format";

/** AI apps (ChatGPT, Claude) connected through the MCP endpoint: what each may do, what waits for a yes, and the log. Super admin only. */
export type Scope = "pages:read" | "pages:publish" | "pages:manage" | "pages:delete";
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
  input: { message?: string; title?: string; scheduled_for?: string; media?: string[] };
  result: { permalink?: string | null } | null;
  error: string | null;
  createdAt: string;
}
export type LoggedAction = Action & { app: string; pageName: string | null };
export interface Overview {
  endpoint: string;
  connections: Connection[];
  pages: { id: string; name: string }[];
  waiting: LoggedAction[];
  tools: Tool[];
}
export type ConnectionPatch = Partial<Pick<Connection, "pageIds" | "scopes" | "toolsOff" | "approveIn">>;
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
  approve: (id: string) => request<Action>("POST", `${act(id)}/approve`),
  decline: (id: string) => request<{ ok: true }>("POST", `${act(id)}/decline`),
  picture: (id: string, n: number) => `${act(id)}/media/${n}`,
  connectInfo: (r: ConnectRequest) => request<ConnectInfo>("POST", "/api/ai-connections/request", r),
  connect: (body: { request: ConnectRequest; pageIds: string[]; scopes: Scope[]; approveIn: ApproveIn }) => request<{ redirectTo: string }>("POST", "/api/ai-connections/approve", body),
  deny: (r: ConnectRequest) => request<{ redirectTo: string }>("POST", "/api/ai-connections/deny", { request: r }),
};

export const SCOPE_NAMES: Record<Scope, string> = { "pages:read": "Read", "pages:publish": "Publish", "pages:manage": "Manage", "pages:delete": "Delete" };

/** Whose logo to show (ModelLogo), from the address the app is known by. */
export function maker(address: string): string {
  if (/(^|[./])(chatgpt|openai)\.com/.test(address)) return "openai";
  if (/(^|[./])(claude\.ai|claude\.com|anthropic\.com)/.test(address)) return "anthropic";
  return address.replace(/^https:\/\//, "");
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
    default:
      return { title: a.summary, yes: "Approve", no: "Decline" };
  }
}

/** The words it is about. A new post shows its own text; for the others the summary also says what is there now. */
export function wordsOf(a: LoggedAction, whole = false): string {
  const own = a.input.message;
  if (own && a.tool !== "update_post" && a.tool !== "reply_to_comment") return whole ? own : `“${own.replace(/\s+/g, " ")}”`;
  // An edit or reply is judged by its full new text, which the summary cuts short.
  if (own && whole) return `${a.summary.slice(0, a.summary.lastIndexOf("“"))}\n\n${own}`;
  return a.summary.slice(Math.max(0, a.summary.indexOf("“")));
}

/** Only an address on Facebook itself is worth a link. */
export function facebookLink(a: Action): string | null {
  const p = a.result?.permalink;
  if (!p) return null;
  const url = p.startsWith("/") ? `https://www.facebook.com${p}` : p;
  return URL.canParse(url) && /^https:\/\/([a-z0-9-]+\.)*facebook\.com\//.test(url) ? url : null;
}

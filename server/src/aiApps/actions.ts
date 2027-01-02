import { createHash } from "node:crypto";
import { one, q, tx } from "../db.js";
import { currentWorkspace } from "../workspace.js";
import { deletes, onInstagram, onYouTube, toolInfo, TOOLS, type ToolName } from "./catalog.js";
import type { Connection } from "./connections.js";

/**
 * Everything an AI app asked for, kept as one list: it is the activity log, the queue of what waits for a yes, and the
 * guard against posting twice. A change to Facebook is first written down as "waiting". Only one caller can move it to
 * "running", and from there it never goes back, so repeating a request or losing an answer can't publish again.
 */

export type ActionStatus = "waiting" | "running" | "done" | "failed" | "unknown" | "refused" | "declined";

export interface Change {
  label: string;
  /** Empty when there is nothing. */
  before: string;
  after: string;
}
export interface ActionInput {
  page_id: string;
  /** Ids in ai_media. */
  media?: string[];
  /** Old beside new, for the person to compare. Kept only while the request waits. */
  changes?: Change[];
  /** Which of `media` is the picture that is there now. It is only shown, never sent anywhere. */
  before_at?: number;
  /** Why there is no old picture to compare with. */
  no_before?: string;
  [key: string]: unknown;
}

export interface Action {
  id: string;
  connectionId: string;
  pageId: string | null;
  tool: ToolName;
  status: ActionStatus;
  summary: string;
  input: ActionInput;
  result: Record<string, unknown> | null;
  error: string | null;
  durationMs: number | null;
  createdAt: string;
  expiresAt: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  /** The list it was prepared in, when it came with others (groups.ts), and its place there. */
  groupId: string | null;
  groupAt: number | null;
}

export const COLS = "a.id, a.connection_id, a.page_id, a.tool, a.status, a.summary, a.input, a.result, a.error, a.duration_ms, a.created_at, a.expires_at, a.started_at, a.finished_at, a.group_id, a.group_at";
const iso = (d: unknown) => (d instanceof Date ? d.toISOString() : null);
/**
 * A private message is only kept while it waits: the log says who was answered, never what was said. The same goes for
 * what YouTube and Instagram told us (titles, comments), which `message`, `also` and `changes` hold: YouTube doesn't let apps keep it for long.
 */
const wordless = ({ message, also: _a, changes: _c, ...input }: ActionInput, tool: ToolName): ActionInput => (forgets(tool) ? input : { ...input, ...(message === undefined ? {} : { message }) });
const forgets = (tool: ToolName) => tool === "send_message" || onYouTube(tool) || onInstagram(tool);
export const fromRow = (r: Record<string, unknown>): Action => {
  const expired = r.status === "waiting" && (r.expires_at as Date) < new Date();
  return {
    id: r.id as string,
    connectionId: r.connection_id as string,
    pageId: (r.page_id as string | null) ?? null,
    tool: r.tool as ToolName,
    status: expired ? "declined" : (r.status as ActionStatus),
    summary: r.summary as string,
    input: r.input && (expired || !["waiting", "running"].includes(r.status as string)) && (r.tool as string) in TOOLS ? wordless(r.input as ActionInput, r.tool as ToolName) : (r.input as ActionInput),
    result: (r.result as Record<string, unknown> | null) ?? null,
    error: expired ? "Nobody approved it in time." : ((r.error as string | null) ?? null),
    durationMs: (r.duration_ms as number | null) ?? null,
    createdAt: iso(r.created_at)!,
    expiresAt: iso(r.expires_at),
    startedAt: iso(r.started_at),
    finishedAt: iso(r.finished_at),
    groupId: (r.group_id as string | null) ?? null,
    groupAt: (r.group_at as number | null) ?? null,
  };
};

/**
 * Never on the AI app's word that the person said yes: deleting, because it can't be undone, and messages, because
 * strangers write the chats and could talk an AI app into sending something. Deleting is a button in Page Manager;
 * a message also has one on the card, if the person allowed that (card.ts).
 */
export const approvedInApp = (c: Pick<Connection, "approveIn">, tool: ToolName) => c.approveIn === "app" || deletes(tool) || tool === "send_message";

const sorted = (v: unknown): unknown =>
  Array.isArray(v) ? v.map(sorted) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => [k, sorted(x)])) : v;
/** The same request gives the same hash. A name is only for show, and so is the comment shown above a YouTube or Instagram reply. Files count by content: the app sends a new link each time. */
export const hashOf = (tool: ToolName, input: ActionInput, files: string[]) => createHash("sha256").update(JSON.stringify(sorted({ tool, ...input, person: undefined, ...(["youtube_reply_to_comment", "instagram_reply_to_comment"].includes(tool) ? { message: undefined } : {}), media: files }))).digest("hex");

/** Tools where doing the same thing twice puts something on the Page twice. Videos for YouTube and Instagram guard themselves: a video goes there once, unless it was stopped or failed. */
const repeats = (tool: ToolName) => toolInfo(tool).scope === "pages:publish" || ["reply_to_comment", "send_message", "youtube_reply_to_comment", "instagram_reply_to_comment", "instagram_publish_photo"].includes(tool);

/** Writes a request down to wait for a yes. The same request again gives back the one already there. */
export async function propose(c: Connection, tool: ToolName, input: ActionInput, summary: string, o: { files?: string[]; allowDuplicate?: boolean } = {}): Promise<{ action: Action; existing: boolean }> {
  const hash = hashOf(tool, input, o.files ?? []);
  if (repeats(tool) && !o.allowDuplicate) {
    const before = await one<Record<string, unknown>>(
      `SELECT ${COLS} FROM ai_actions a WHERE a.workspace_id = $1 AND a.input_hash = $2 AND a.status IN ('done','running','unknown') AND a.started_at > now() - interval '24 hours' ORDER BY a.created_at DESC LIMIT 1`,
      [c.workspaceId, hash],
    );
    if (before) return { action: fromRow(before), existing: true };
  }
  await q("UPDATE ai_actions SET status = 'declined', error = 'Nobody approved it in time.', finished_at = now() WHERE connection_id = $1 AND input_hash = $2 AND status = 'waiting' AND expires_at < now() + interval '5 minutes'", [c.id, hash]);
  const made = await one<Record<string, unknown>>(
    `INSERT INTO ai_actions AS a (workspace_id, connection_id, user_id, page_id, tool, status, summary, input, input_hash, again, expires_at)
     SELECT $1, c.id, $3, $4, $5, 'waiting', $6, $7, $8, $9, now() + interval '23 hours' FROM ai_connections c WHERE c.id = $2 AND c.revoked_at IS NULL
     ON CONFLICT (connection_id, input_hash) WHERE status = 'waiting' DO NOTHING RETURNING ${COLS}`,
    [c.workspaceId, c.id, c.userId, input.page_id, tool, summary.slice(0, 500), JSON.stringify(input), hash, !!o.allowDuplicate],
  );
  if (made) return { action: fromRow(made), existing: false };
  const there = await one<Record<string, unknown>>(`UPDATE ai_actions a SET again = a.again OR $3 WHERE a.connection_id = $1 AND a.input_hash = $2 AND a.status = 'waiting' RETURNING ${COLS}`, [c.id, hash, !!o.allowDuplicate]);
  if (!there) throw new Error("The request was settled at this very moment. Try again.");
  return { action: fromRow(there), existing: true };
}

/** An action of the open workspace; with a connection, only one of its own. */
export async function getAction(id: string, connectionId?: string): Promise<Action | null> {
  const r = await one<Record<string, unknown>>(`SELECT ${COLS} FROM ai_actions a WHERE a.id = $1 AND a.workspace_id = $2 AND ($3::uuid IS NULL OR a.connection_id = $3)`, [id, currentWorkspace(), connectionId ?? null]);
  return r ? fromRow(r) : null;
}

/**
 * Takes a waiting action to run it. Null when someone else did, it has run out, access was taken away, or the same post
 * went out meanwhile, for example from another AI app; that last one is then marked as refused.
 */
export async function claim(id: string, approvedBy: string): Promise<Action | null> {
  const workspace = currentWorkspace();
  return tx(async (c) => {
    const w = (await c.query<{ input_hash: string; again: boolean; tool: ToolName }>("SELECT input_hash, again, tool FROM ai_actions WHERE id = $1 AND workspace_id = $2 AND status = 'waiting'", [id, workspace])).rows[0];
    if (!w) return null;
    // Equal requests are taken one after the other, so the second sees the first.
    await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`ai-post:${workspace}:${w.input_hash}`]);
    if (repeats(w.tool) && !w.again) {
      const same = await c.query("SELECT 1 FROM ai_actions WHERE workspace_id = $1 AND input_hash = $2 AND id <> $3 AND status IN ('done','running','unknown') AND started_at > now() - interval '24 hours' LIMIT 1", [workspace, w.input_hash, id]);
      if (same.rows.length) {
        await c.query("UPDATE ai_actions SET status = 'refused', error = 'The same thing already went out, or may have, in the last 24 hours. Nothing new was sent.', finished_at = now() WHERE id = $1 AND status = 'waiting'", [id]);
        return null;
      }
    }
    const r = await c.query<Record<string, unknown>>(
      `UPDATE ai_actions a SET status = 'running', started_at = now(), approved_by = $3 FROM ai_connections k
       WHERE a.id = $1 AND a.workspace_id = $2 AND a.status = 'waiting' AND a.expires_at > now() AND k.id = a.connection_id AND k.revoked_at IS NULL
         AND (a.tool <> 'send_message' OR ('messages:send' = ANY(k.scopes) AND NOT 'send_message' = ANY(k.tools_off) AND a.page_id = ANY(k.page_ids))) RETURNING ${COLS}`,
      [id, workspace, approvedBy],
    );
    return r.rows[0] ? fromRow(r.rows[0]) : null;
  });
}

export async function finish(id: string, status: "done" | "failed" | "unknown", o: { result?: Record<string, unknown>; error?: string }) {
  await q(
    `UPDATE ai_actions SET status = $2, result = COALESCE($3, result), error = $4, finished_at = now(), duration_ms = LEAST(2147483647, extract(epoch FROM now() - started_at) * 1000)::int WHERE id = $1 AND status = 'running'`,
    [id, status, o.result ? JSON.stringify(o.result) : null, o.error ?? null],
  );
}

/** Notes something about a running action, such as the movie it is sending. */
export const note = (id: string, result: Record<string, unknown>) => q("UPDATE ai_actions SET result = $2 WHERE id = $1 AND status = 'running'", [id, JSON.stringify(result)]);

export async function decline(id: string, by: string, why = "Declined in Page Manager."): Promise<boolean> {
  return (await q("UPDATE ai_actions SET status = 'declined', approved_by = $3, error = $4, finished_at = now() WHERE id = $1 AND workspace_id = $2 AND status = 'waiting' RETURNING id", [id, currentWorkspace(), by, why])).length > 0;
}

/** One reply waits per chat: a newer one from the same app takes the place of the last. */
export const replaceReplies = (connectionId: string, chatId: string, keep: string) =>
  q("UPDATE ai_actions SET status = 'declined', error = 'A newer reply took its place.', finished_at = now() WHERE connection_id = $1 AND tool = 'send_message' AND input->>'chat_id' = $2 AND id <> $3 AND status = 'waiting'", [connectionId, chatId, keep]);

/** Questions and cards already on a screen can't send a reply any more. */
export const voidReplyCodes = (connectionId: string) => q("UPDATE ai_actions SET card_code = NULL WHERE connection_id = $1 AND tool = 'send_message' AND status = 'waiting'", [connectionId]);

/** Replies this connection may no longer send stop waiting. */
export const dropReplies = (connectionId: string) =>
  q(
    `UPDATE ai_actions a SET status = 'declined', error = 'Messages were turned off for this app.', finished_at = now() FROM ai_connections k
     WHERE a.connection_id = $1 AND k.id = a.connection_id AND a.tool = 'send_message' AND a.status = 'waiting'
       AND NOT ('messages:send' = ANY(k.scopes) AND NOT 'send_message' = ANY(k.tools_off) AND a.page_id = ANY(k.page_ids))`,
    [connectionId],
  );

/** One line in the log for a call that changed nothing: a read, or one that was refused. */
export async function logCall(c: Connection, tool: string, pageId: string | null, status: "done" | "failed" | "refused", ms: number, error?: string, summary = "") {
  await q("INSERT INTO ai_actions (workspace_id, connection_id, user_id, page_id, tool, status, error, duration_ms, summary, finished_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, now())", [
    c.workspaceId, c.id, c.userId, pageId, tool, status, error?.slice(0, 500) ?? null, Math.round(ms), summary.slice(0, 500),
  ]);
}

/** The open workspace's log, newest first. `before` is the time of the last one shown. */
export async function listActions(o: { id?: string; waiting?: boolean; before?: string; limit?: number }) {
  const rows = await q<Record<string, unknown>>(
    `SELECT ${COLS}, c.client_name, p.name AS page_name, (SELECT g.approved_at IS NOT NULL FROM ai_groups g WHERE g.id = a.group_id) AS going FROM ai_actions a JOIN ai_connections c ON c.id = a.connection_id LEFT JOIN pages p ON p.id = a.page_id AND p.workspace_id = a.workspace_id
     WHERE a.workspace_id = $1 AND ($2::timestamptz IS NULL OR a.created_at < $2) AND (NOT $3 OR (a.status = 'waiting' AND a.expires_at > now())) AND ($5::uuid IS NULL OR a.id = $5)
     ORDER BY a.created_at DESC LIMIT $4`,
    [currentWorkspace(), o.before ?? null, o.waiting ?? false, o.limit ?? 50, o.id ?? null],
  );
  return rows.map((r) => ({ ...fromRow(r), app: r.client_name as string, pageName: (r.page_name as string | null) ?? null, /** Its list has a yes and is going out. */ going: r.going === true }));
}

/** Running for so long that its function is gone. Facebook may or may not have it, so it is never tried again. */
export async function settleLost() {
  await q("UPDATE ai_actions SET status = 'unknown', error = CASE WHEN tool LIKE 'youtube\\_%' THEN 'It stopped before YouTube answered. Check the channel before trying again.' WHEN tool LIKE 'instagram\\_%' THEN 'It stopped before Instagram answered. Check the account before trying again.' ELSE 'It stopped before Facebook answered. Check the Page before trying again.' END, finished_at = now() WHERE status = 'running' AND started_at < now() - interval '10 minutes' AND NOT COALESCE(result, '{}') ? 'upload_id'");
}

/** Removes the text of messages, and what YouTube and Instagram told us, from requests that no longer wait. `fromRow` hides it until this has run. */
export const forgetMessages = () =>
  q("UPDATE ai_actions SET input = CASE WHEN tool = 'send_message' OR tool ~ '^(youtube|instagram)_' THEN input - 'message' - 'also' - 'changes' ELSE input - 'also' - 'changes' END WHERE (input ?| '{also,changes}' OR ((tool = 'send_message' OR tool ~ '^(youtube|instagram)_') AND input ? 'message')) AND (status NOT IN ('waiting','running') OR (status = 'waiting' AND expires_at < now()))");

export async function cleanActions() {
  await q("DELETE FROM ai_actions WHERE created_at < now() - interval '90 days'");
  await q("DELETE FROM ai_groups WHERE created_at < now() - interval '90 days'");
}

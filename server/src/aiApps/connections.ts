import { createHash } from "node:crypto";
import { getUser, type User } from "../auth.js";
import { config } from "../config.js";
import { one, q, tx } from "../db.js";
import { randomToken, sha256 } from "../security.js";
import { sameSecret } from "../sameSecret.js";
import { currentWorkspace, inWorkspace } from "../workspace.js";
import { SCOPES, type Scope, type ToolName } from "./catalog.js";
import { aiClient, type AiClient } from "./clients.js";

/**
 * Sign-in for AI apps: OAuth 2.1 with PKCE, on top of the app's own accounts. The person signs in here as usual, picks the
 * Pages and permissions, and the AI app gets a token of its own. That token only opens the MCP endpoint, says nothing
 * about Facebook, and is looked up on every call, so taking access away works at once.
 */

export const mcpUrl = () => `${config.appUrl}/api/mcp`;

export class OAuthProblem extends Error {
  constructor(
    readonly code: "invalid_request" | "invalid_client" | "invalid_grant" | "invalid_target" | "unsupported_grant_type" | "unsupported_response_type" | "access_denied",
    message: string,
  ) {
    super(message);
  }
}

const CODE_MINUTES = 5;
const ACCESS_MINUTES = 60;
const REFRESH_DAYS = 60;
/** A refresh whose answer got lost may be repeated this long. Later, a used token means someone else has a copy. */
const REPEAT_SECONDS = 30;

export interface Connection {
  id: string;
  workspaceId: string;
  userId: string;
  clientId: string;
  clientName: string;
  pageIds: string[];
  scopes: Scope[];
  toolsOff: ToolName[];
  /** Where publishing is approved: in the chat, or only here in the app. Deleting is always approved here. */
  approveIn: "chat" | "app";
  /** Where replies to messages are sent: only here, or ("card") also in the chat, by the app's own question or the button on a card. Never by a yes in words. */
  repliesIn: "app" | "card";
  /** Where a list of scheduled posts to delete is approved: only here, or ("card") also with the button on a card in the chat, once the card passed its test. A post that is up is always deleted here. */
  deletesIn: "app" | "card";
  /** Whether the app kept the test card's code from its AI (card.ts). Replies on a card need "passed"; the app's own question doesn't. */
  cardState: "untested" | "passed" | "failed";
  /** May send more than the workspace's daily share to YouTube (youtube/quota.ts). */
  noDailyCap: boolean;
  createdAt: string;
  connectedAt: string | null;
  lastUsedAt: string | null;
}

const COLS = "c.id, c.workspace_id, c.user_id, c.client_id, c.client_name, c.page_ids, c.scopes, c.tools_off, c.approve_in, c.replies_in, c.deletes_in, c.card_state, c.no_daily_cap, c.created_at, c.connected_at, c.last_used_at";
const iso = (d: unknown) => (d instanceof Date ? d.toISOString() : null);
const fromRow = (r: Record<string, unknown>): Connection => ({
  id: r.id as string,
  workspaceId: r.workspace_id as string,
  userId: r.user_id as string,
  clientId: r.client_id as string,
  clientName: r.client_name as string,
  pageIds: r.page_ids as string[],
  scopes: r.scopes as Scope[],
  toolsOff: r.tools_off as ToolName[],
  approveIn: r.approve_in as "chat" | "app",
  repliesIn: r.replies_in as "app" | "card",
  deletesIn: r.deletes_in as "app" | "card",
  cardState: r.card_state as Connection["cardState"],
  noDailyCap: r.no_daily_cap as boolean,
  createdAt: iso(r.created_at)!,
  connectedAt: iso(r.connected_at),
  lastUsedAt: iso(r.last_used_at),
});

// ---- Asking to connect ---------------------------------------------------------------------------

export interface AuthorizeRequest {
  response_type: string;
  client_id: string;
  redirect_uri: string;
  code_challenge: string;
  code_challenge_method: string;
  resource?: string;
  scope?: string;
  state?: string;
}

const sameResource = (r: string | undefined) => !r || r.replace(/\/$/, "") === mcpUrl();

/** Checks a request to connect. Until this passes, nothing may be sent to the address it wants to return to. */
export async function checkRequest(r: AuthorizeRequest, find: (id: string) => Promise<AiClient | null> = aiClient): Promise<AiClient> {
  const client = await find(r.client_id);
  if (!client) throw new OAuthProblem("invalid_client", `${URL.canParse(r.client_id) ? new URL(r.client_id).hostname || "This" : "This"} isn’t an AI app Page Manager knows, or it couldn’t be checked just now.`);
  if (!client.redirectUris.includes(r.redirect_uri)) throw new OAuthProblem("invalid_request", `${client.name} asked to return to an address it hasn't registered.`);
  if (r.response_type !== "code") throw new OAuthProblem("unsupported_response_type", "Only the authorization code flow is supported.");
  if (r.code_challenge_method !== "S256" || !/^[A-Za-z0-9_-]{43}$/.test(r.code_challenge)) throw new OAuthProblem("invalid_request", "A PKCE S256 code challenge is needed.");
  if (!sameResource(r.resource)) throw new OAuthProblem("invalid_target", "This request is for a different server.");
  return client;
}

export function returnTo(r: Pick<AuthorizeRequest, "redirect_uri" | "state">, answer: Record<string, string>) {
  const url = new URL(r.redirect_uri);
  for (const [k, v] of Object.entries(answer)) url.searchParams.set(k, v);
  if (r.state !== undefined) url.searchParams.set("state", r.state);
  url.searchParams.set("iss", config.appUrl); // RFC 9207: tells the app which server answered
  return url.href;
}

export interface Grant {
  pageIds: string[];
  scopes: Scope[];
  approveIn: "chat" | "app";
  noDailyCap: boolean;
}

/** Keeps only what this person can hand out. Reading comes with every permission, and answering messages or changing YouTube or Instagram needs reading it. */
const NEEDS: Partial<Record<Scope, Scope>> = { "messages:send": "messages:read", "youtube:publish": "youtube:read", "youtube:manage": "youtube:read", "youtube:delete": "youtube:read", "instagram:publish": "instagram:read", "instagram:manage": "instagram:read", "instagram:delete": "instagram:read" };
function allowed(user: User, g: Grant): Grant {
  const scopes = SCOPES.filter((s) => s === "pages:read" || (g.scopes.includes(s) && (!NEEDS[s] || g.scopes.includes(NEEDS[s]))));
  return { pageIds: user.pageIds.filter((id) => g.pageIds.includes(id)), scopes, approveIn: g.approveIn, noDailyCap: g.noDailyCap && scopes.includes("youtube:publish") };
}

/** The person said yes. Returns the address to go back to, with a code that works once. */
export async function approveRequest(user: User, client: AiClient, r: AuthorizeRequest, grant: Grant): Promise<string> {
  const g = allowed(user, grant);
  if (!g.pageIds.length) throw new OAuthProblem("invalid_request", "Choose at least one Page.");
  const code = randomToken();
  await tx(async (c) => {
    const made = await c.query<{ id: string }>(
      "INSERT INTO ai_connections (workspace_id, user_id, client_id, client_name, page_ids, scopes, approve_in, no_daily_cap) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id",
      [user.workspaceId, user.id, client.id, client.name, g.pageIds, g.scopes, g.approveIn, g.noDailyCap],
    );
    await c.query("INSERT INTO ai_auth_codes (code_hash, connection_id, redirect_uri, code_challenge, expires_at) VALUES ($1, $2, $3, $4, now() + make_interval(mins => $5))", [
      sha256(code),
      made.rows[0]!.id,
      r.redirect_uri,
      r.code_challenge,
      CODE_MINUTES,
    ]);
  });
  return returnTo(r, { code });
}

// ---- Tokens --------------------------------------------------------------------------------------

type Query = { query: <T extends object>(text: string, params: unknown[]) => Promise<{ rows: T[]; rowCount: number | null }> };

async function issue(c: Query, connectionId: string, scopes: string[]) {
  const access = `pma_${randomToken()}`;
  const refresh = `pmr_${randomToken()}`;
  await c.query(
    "INSERT INTO ai_tokens (token_hash, connection_id, kind, expires_at) VALUES ($1, $3, 'access', now() + make_interval(mins => $4)), ($2, $3, 'refresh', now() + make_interval(days => $5))",
    [sha256(access), sha256(refresh), connectionId, ACCESS_MINUTES, REFRESH_DAYS],
  );
  return { access_token: access, token_type: "Bearer", expires_in: ACCESS_MINUTES * 60, refresh_token: refresh, scope: scopes.join(" ") };
}

const END = `WITH gone AS (UPDATE ai_connections SET revoked_at = COALESCE(revoked_at, now()) WHERE id = ANY($1::uuid[]) RETURNING id),
  codes AS (DELETE FROM ai_auth_codes WHERE connection_id IN (SELECT id FROM gone)),
  waiting AS (UPDATE ai_actions SET status = 'declined', error = 'Access was taken away.', finished_at = now() WHERE status = 'waiting' AND connection_id IN (SELECT id FROM gone))
  DELETE FROM ai_tokens WHERE connection_id IN (SELECT id FROM gone)`;
const end = (c: Query, ids: string[]) => c.query(END, [ids]);
const db: Query = { query: async (text, params) => ({ rows: await q(text, params), rowCount: null }) };

export async function exchangeCode(o: { code: string; clientId: string; redirectUri: string; verifier: string; resource?: string }) {
  if (!sameResource(o.resource)) throw new OAuthProblem("invalid_target", "This request is for a different server.");
  const bad = new OAuthProblem("invalid_grant", "This code is wrong, was already used, or has expired.");
  const found = await one<{ connection_id: string; redirect_uri: string; code_challenge: string; used_at: Date | null; client_id: string }>(
    "SELECT a.connection_id, a.redirect_uri, a.code_challenge, a.used_at, c.client_id FROM ai_auth_codes a JOIN ai_connections c ON c.id = a.connection_id WHERE a.code_hash = $1",
    [sha256(o.code)],
  );
  if (!found) throw bad;
  if (found.used_at) {
    await end(db, [found.connection_id]); // used twice: one of the two isn't the app
    throw bad;
  }
  return tx(async (c) => {
    // Spent on the first try whatever comes of it, so a stolen code can't be tried again with another verifier.
    const spent = await c.query<{ connection_id: string }>("UPDATE ai_auth_codes SET used_at = now() WHERE code_hash = $1 AND used_at IS NULL AND expires_at > now() RETURNING connection_id", [sha256(o.code)]);
    const matches = found.client_id === o.clientId && found.redirect_uri === o.redirectUri && sameSecret(createHash("sha256").update(o.verifier).digest("base64url"), found.code_challenge);
    if (!spent.rows.length || !matches) return null;
    const on = await c.query<{ workspace_id: string; user_id: string; scopes: string[] }>(
      "UPDATE ai_connections SET connected_at = now(), last_used_at = now() WHERE id = $1 AND revoked_at IS NULL RETURNING workspace_id, user_id, scopes",
      [found.connection_id],
    );
    if (!on.rows[0]) return null;
    // Connecting again replaces this person's earlier connection of the same app.
    const earlier = await c.query<{ id: string }>("SELECT id FROM ai_connections WHERE workspace_id = $1 AND user_id = $2 AND client_id = $3 AND id <> $4 AND revoked_at IS NULL AND connected_at IS NOT NULL", [
      on.rows[0].workspace_id,
      on.rows[0].user_id,
      o.clientId,
      found.connection_id,
    ]);
    if (earlier.rows.length) await end(c as unknown as Query, earlier.rows.map((r) => r.id));
    return issue(c as unknown as Query, found.connection_id, on.rows[0].scopes);
  }).then((tokens) => {
    if (!tokens) throw bad;
    return tokens;
  });
}

export async function refreshTokens(o: { token: string; clientId: string; resource?: string }) {
  if (!sameResource(o.resource)) throw new OAuthProblem("invalid_target", "This request is for a different server.");
  const bad = new OAuthProblem("invalid_grant", "This connection has ended. Connect again.");
  const r = await one<{ connection_id: string; client_id: string; scopes: string[]; copied: boolean }>(
    `SELECT t.connection_id, c.client_id, c.scopes, COALESCE(t.used_at < now() - make_interval(secs => $2), false) AS copied
     FROM ai_tokens t JOIN ai_connections c ON c.id = t.connection_id
     WHERE t.token_hash = $1 AND t.kind = 'refresh' AND t.expires_at > now() AND c.revoked_at IS NULL`,
    [sha256(o.token), REPEAT_SECONDS],
  );
  if (!r || r.client_id !== o.clientId) throw bad;
  if (r.copied) {
    await end(db, [r.connection_id]);
    throw bad;
  }
  return tx(async (c) => {
    await c.query("UPDATE ai_tokens SET used_at = COALESCE(used_at, now()) WHERE token_hash = $1", [sha256(o.token)]);
    return issue(c as unknown as Query, r.connection_id, r.scopes);
  });
}

/** The app itself signs out (RFC 7009). Says nothing about whether the token existed. */
export async function revokeToken(token: string) {
  const r = await one<{ connection_id: string }>("SELECT connection_id FROM ai_tokens WHERE token_hash = $1", [sha256(token)]);
  if (r) await end(db, [r.connection_id]);
}

export interface Caller {
  connection: Connection;
  user: User;
  /** The Pages it may use right now: those chosen for it that the person can still use. */
  pageIds: string[];
  expiresAt: number;
}

/**
 * Who is calling, or null. Asked on every call: the person must still be an active super admin of the workspace, because
 * publishing is theirs alone (role table in DEPLOY.md).
 */
export async function callerOf(token: string): Promise<Caller | null> {
  if (!token.startsWith("pma_") || token.length > 100) return null;
  const r = await one<Record<string, unknown>>(
    `UPDATE ai_connections c SET last_used_at = now() FROM ai_tokens t, workspaces w
     WHERE t.token_hash = $1 AND t.kind = 'access' AND t.expires_at > now() AND c.id = t.connection_id AND c.revoked_at IS NULL AND w.id = c.workspace_id AND w.suspended_at IS NULL
     RETURNING ${COLS}, t.expires_at`,
    [sha256(token)],
  );
  if (!r) return null;
  const connection = fromRow(r);
  const user = await personOf(connection);
  if (!user) return null;
  return { connection, user, pageIds: user.pageIds.filter((id) => connection.pageIds.includes(id)), expiresAt: Math.floor((r.expires_at as Date).getTime() / 1000) };
}

async function personOf(c: Connection): Promise<User | null> {
  const user = await inWorkspace(c.workspaceId, () => getUser(c.userId));
  return user && user.status === "active" && user.role === "owner" ? user : null;
}

// ---- Settings ------------------------------------------------------------------------------------

/** The connections of the open workspace that are in use. */
export async function listConnections(): Promise<(Connection & { by: string })[]> {
  const rows = await q<Record<string, unknown>>(
    `SELECT ${COLS}, COALESCE(NULLIF(u.name, ''), u.email) AS by_name FROM ai_connections c JOIN users u ON u.id = c.user_id
     WHERE c.workspace_id = $1 AND c.revoked_at IS NULL AND c.connected_at IS NOT NULL ORDER BY c.connected_at DESC`,
    [currentWorkspace()],
  );
  return rows.map((r) => ({ ...fromRow(r), by: r.by_name as string }));
}

export async function getConnection(id: string): Promise<Connection | null> {
  const r = await one<Record<string, unknown>>(`SELECT ${COLS} FROM ai_connections c WHERE c.id = $1 AND c.workspace_id = $2 AND c.revoked_at IS NULL AND c.connected_at IS NOT NULL`, [id, currentWorkspace()]);
  return r ? fromRow(r) : null;
}

/** Whether what this app sends to YouTube now may go past the daily share. */
export const capLifted = async (id: string) => !!(await one("SELECT 1 FROM ai_connections WHERE id = $1 AND workspace_id = $2 AND no_daily_cap AND revoked_at IS NULL", [id, currentWorkspace()]));

/** Changes apply to the app's next call. */
export async function updateConnection(user: User, c: Connection, patch: Partial<Grant> & { toolsOff?: ToolName[]; repliesIn?: Connection["repliesIn"]; deletesIn?: Connection["deletesIn"] }): Promise<Connection> {
  const next = allowed(user, { pageIds: patch.pageIds ?? c.pageIds, scopes: patch.scopes ?? c.scopes, approveIn: patch.approveIn ?? c.approveIn, noDailyCap: patch.noDailyCap ?? c.noDailyCap });
  // It goes with the permission to publish there: given again later, the cap is back.
  const noDailyCap = patch.noDailyCap !== undefined || (patch.scopes && !next.noDailyCap) ? next.noDailyCap : null;
  if (!next.pageIds.length) throw new OAuthProblem("invalid_request", "Choose at least one Page, or revoke access.");
  // Only what was sent is written: two changes at the same moment must not undo each other.
  const r = await one<Record<string, unknown>>(
    `UPDATE ai_connections c SET page_ids = COALESCE($2, c.page_ids), scopes = COALESCE($3, c.scopes), tools_off = COALESCE($4, c.tools_off), approve_in = COALESCE($5, c.approve_in),
       replies_in = COALESCE($7, c.replies_in), no_daily_cap = COALESCE($8, c.no_daily_cap), deletes_in = COALESCE($9, c.deletes_in)
     WHERE c.id = $1 AND c.workspace_id = $6 AND c.revoked_at IS NULL RETURNING ${COLS}`,
    [c.id, patch.pageIds ? next.pageIds : null, patch.scopes ? next.scopes : null, patch.toolsOff ?? null, patch.approveIn ?? null, currentWorkspace(), patch.repliesIn ?? null, noDailyCap, patch.deletesIn ?? null],
  );
  if (!r) throw new OAuthProblem("invalid_request", "This connection has ended.");
  // Turned back on later, a question from before must not count.
  if (patch.repliesIn === "app") await q("UPDATE ai_actions SET card_code = NULL WHERE connection_id = $1 AND tool = 'send_message' AND status = 'waiting'", [c.id]);
  // Switched off: a card already on a screen can't delete any more.
  if (patch.deletesIn === "app") await q("UPDATE ai_groups g SET card_code = NULL WHERE g.connection_id = $1 AND g.approved_at IS NULL AND EXISTS (SELECT 1 FROM ai_actions a WHERE a.group_id = g.id AND a.tool = 'delete_post')", [c.id]);
  return fromRow(r);
}

export const revokeConnection = (c: Connection) => end(db, [c.id]);

/** Drops what has run out: codes, tokens, and requests to connect that were never finished. */
export async function cleanConnections() {
  await q("DELETE FROM ai_tokens WHERE expires_at < now() OR (used_at IS NOT NULL AND used_at < now() - interval '7 days')");
  await q("DELETE FROM ai_connections WHERE connected_at IS NULL AND created_at < now() - interval '1 day'");
  await q("DELETE FROM ai_auth_codes WHERE expires_at < now() - interval '1 day'");
}

import type { FastifyReply, FastifyRequest } from "fastify";
import { config } from "./config.js";
import { one, q, tx } from "./db.js";
import { linkEmail, sendMail } from "./mail.js";
import { FIRST_WORKSPACE } from "./migrations/workspaces.js";
import { hashPassword, randomToken, sha256, verifyPassword } from "./security.js";
import { currentWorkspace, inWorkspace, pageInWorkspace } from "./workspace.js";

export type Role = "owner" | "contributor";

export interface User {
  id: string;
  email: string;
  name: string;
  role: Role;
  status: "invited" | "active" | "disabled";
  uploadsPerDay: number;
  aiPerDay: number;
  createdAt: string;
  lastLoginAt: string | null;
  /** Every Page this person may use in the open workspace: all of them for its owner, the assigned ones for a contributor. */
  pageIds: string[];
  /** The workspace that is open. Role, status and limits are this person's in it. */
  workspaceId: string;
  /** Runs the platform: answers access requests and edits the built-in wardrobe. Not a workspace role. */
  isPlatformAdmin: boolean;
}

interface UserRow {
  id: string;
  email: string;
  name: string;
  role: Role;
  status: User["status"];
  uploads_per_day: number;
  ai_per_day: number;
  created_at: Date;
  last_login_at: Date | null;
  page_ids: string[];
  workspace_id: string;
  is_platform_admin: boolean;
}

const fromRow = (r: UserRow): User => ({
  id: r.id,
  email: r.email,
  name: r.name,
  role: r.role,
  status: r.status,
  uploadsPerDay: r.uploads_per_day,
  aiPerDay: r.ai_per_day,
  createdAt: r.created_at.toISOString(),
  lastLoginAt: r.last_login_at?.toISOString() ?? null,
  pageIds: r.page_ids,
  workspaceId: r.workspace_id,
  isPlatformAdmin: r.is_platform_admin,
});

const IN_WORKSPACES = "FROM workspace_members m JOIN workspaces w ON w.id = m.workspace_id";
const CAN_OPEN = "m.status = 'active' AND w.suspended_at IS NULL";
/** One row per person and workspace. Until someone accepts, a workspace is told nothing about the account they may already have. */
const MEMBERS = `SELECT u.id, u.email,
    CASE WHEN m.accepted_at IS NULL AND EXISTS (SELECT 1 FROM workspace_members o WHERE o.user_id = u.id AND o.workspace_id <> m.workspace_id) THEN '' ELSE u.name END AS name,
    m.role, m.status, m.uploads_per_day, m.ai_per_day, m.created_at, CASE WHEN m.accepted_at IS NOT NULL THEN u.last_login_at END AS last_login_at, m.workspace_id, u.is_platform_admin,
    ARRAY(SELECT p.id FROM pages p WHERE p.workspace_id = m.workspace_id
          AND (m.role = 'owner' OR EXISTS (SELECT 1 FROM user_pages up WHERE up.page_id = p.id AND up.user_id = u.id)) ORDER BY p.id) AS page_ids
  ${IN_WORKSPACES} JOIN users u ON u.id = m.user_id`;

export class AuthError extends Error {
  constructor(
    message: string,
    readonly status = 401,
  ) {
    super(message);
  }
}

export const COOKIE = config.isVercel ? "__Host-pm_session" : "pm_session";
const SESSION_DAYS = 14;
const LINK_HOURS = { invite: 72, reset: 2 } as const;

// ---- Users -------------------------------------------------------------------

/** Everyone in the open workspace. */
export async function listUsers(): Promise<User[]> {
  return (await q<UserRow>(`${MEMBERS} WHERE m.workspace_id = $1 ORDER BY m.role DESC, m.created_at`, [currentWorkspace()])).map(fromRow);
}

/** A person in the open workspace. Null for anyone else, also when they have an account. */
export async function getUser(id: string): Promise<User | null> {
  const r = await one<UserRow>(`${MEMBERS} WHERE m.workspace_id = $1 AND u.id = $2`, [currentWorkspace(), id]);
  return r ? fromRow(r) : null;
}

/** Only Pages of the open workspace can be assigned, and assignments elsewhere stay as they are. */
async function setUserPages(c: { query: (t: string, p: unknown[]) => Promise<unknown> }, userId: string, pageIds: string[]) {
  const workspace = currentWorkspace();
  await c.query(`DELETE FROM user_pages WHERE user_id = $1 AND ${pageInWorkspace("$2")}`, [userId, workspace]);
  if (pageIds.length) {
    await c.query("INSERT INTO user_pages (user_id, page_id) SELECT $1, p.id FROM pages p WHERE p.id = ANY($2::text[]) AND p.workspace_id = $3", [userId, pageIds, workspace]);
  }
}

export async function updateUser(
  id: string,
  patch: { name?: string; status?: "active" | "disabled"; uploadsPerDay?: number; aiPerDay?: number; pageIds?: string[] },
) {
  const workspace = currentWorkspace();
  const user = await getUser(id);
  if (!user) throw new AuthError("User not found.", 404);
  if (user.role === "owner" && patch.status === "disabled") throw new AuthError("The super admin can't be disabled.", 400);
  if (patch.status === "active" && user.status === "invited") throw new AuthError("This person hasn't set a password yet.", 400);
  // Someone disabled before they accepted goes back to invited: only they can say yes to a workspace.
  await q(
    `UPDATE workspace_members SET status = CASE WHEN $3 = 'active' AND accepted_at IS NULL THEN 'invited' ELSE COALESCE($3, status) END, uploads_per_day = COALESCE($4, uploads_per_day), ai_per_day = COALESCE($5, ai_per_day)
     WHERE workspace_id = $1 AND user_id = $2`,
    [workspace, id, patch.status ?? null, patch.uploadsPerDay ?? null, patch.aiPerDay ?? null],
  );
  // The name is the person's everywhere, so it can't be changed here once they also belong somewhere else.
  if (patch.name !== undefined)
    await q("UPDATE users SET name = $2 WHERE id = $1 AND NOT EXISTS (SELECT 1 FROM workspace_members WHERE user_id = $1 AND workspace_id <> $3 AND accepted_at IS NOT NULL)", [id, patch.name, workspace]);
  if (patch.pageIds && user.role === "contributor") await tx((c) => setUserPages(c, id, patch.pageIds!));
  if (patch.status === "disabled") await q("DELETE FROM sessions WHERE user_id = $1 AND workspace_id = $2", [id, workspace]);
  return (await getUser(id))!;
}

/** Creates a one-time link and emails it. Returns nothing secret. */
async function issueLink(
  user: { id: string; email: string; name: string },
  purpose: "invite" | "reset",
  workspaceId: string,
  inviter?: string,
  opts: { keepOld?: boolean } = {},
) {
  const token = randomToken();
  const hours = LINK_HOURS[purpose];
  await tx(async (c) => {
    // Old links stop working when the super admin sends a new one. A reset anyone can ask for (keepOld) leaves
    // them alone, so a stranger can't cancel the link a person is about to use; setPassword retires the rest.
    if (!opts.keepOld) await c.query("UPDATE invites SET used_at = now() WHERE user_id = $1 AND workspace_id = $2 AND used_at IS NULL", [user.id, workspaceId]);
    await c.query("INSERT INTO invites (token_hash, user_id, purpose, expires_at, workspace_id) VALUES ($1, $2, $3, now() + make_interval(hours => $4), $5)", [
      sha256(token),
      user.id,
      purpose,
      hours,
      workspaceId,
    ]);
  });
  // The token sits in the URL fragment, so it never reaches server logs or Referer headers.
  const link = `${config.appUrl}/set-password#t=${token}`;
  await sendMail(linkEmail(purpose, { to: user.email, name: user.name, inviter, link, hours }));
}

/** Invites someone into the open workspace. Someone with an account elsewhere joins with the same one. */
export async function inviteUser(
  input: { email: string; name: string; role: Role; uploadsPerDay?: number; aiPerDay?: number; pageIds?: string[] },
  inviter: User | null,
) {
  const workspace = currentWorkspace();
  const email = input.email.trim().toLowerCase();
  const existing = await one<{ id: string; status: string | null }>(
    "SELECT u.id, m.status FROM users u LEFT JOIN workspace_members m ON m.user_id = u.id AND m.workspace_id = $2 WHERE u.email = $1",
    [email, workspace],
  );
  if (existing?.status && existing.status !== "invited") throw new AuthError("This person already has an account.", 409);
  const newUser = !existing;
  const newMember = !existing?.status;
  const id = await tx(async (c) => {
    // The role and limits on `users` are only copies of the first workspace's (see migrations/workspaceIsolation.ts).
    const userId =
      existing?.id ??
      (await c.query<{ id: string }>("INSERT INTO users (email, name, role, invited_by) VALUES ($1, $2, 'contributor', $3) RETURNING id", [email, input.name.trim(), inviter?.id ?? null])).rows[0]!.id;
    await c.query(
      `INSERT INTO workspace_members (workspace_id, user_id, role, status, uploads_per_day, ai_per_day) VALUES ($1, $2, $3, 'invited', $4, $5)
       ON CONFLICT (workspace_id, user_id) DO NOTHING`,
      [workspace, userId, input.role, input.uploadsPerDay ?? 10, input.aiPerDay ?? 40],
    );
    if (input.pageIds && input.role === "contributor") await setUserPages(c, userId, input.pageIds);
    return userId;
  });
  try {
    await issueLink({ id, email, name: input.name.trim() }, "invite", workspace, inviter?.name || inviter?.email);
  } catch (e) {
    // No half-invited accounts when email fails.
    if (newMember) {
      await tx((c) => setUserPages(c, id, []));
      await q("DELETE FROM workspace_members WHERE workspace_id = $1 AND user_id = $2", [workspace, id]);
      if (newUser) await q("DELETE FROM users WHERE id = $1 AND NOT EXISTS (SELECT 1 FROM workspace_members WHERE user_id = $1)", [id]);
    }
    throw e;
  }
  // An invite from whoever answers access requests settles theirs, if they made one.
  if (inviter?.isPlatformAdmin) await q("DELETE FROM access_requests WHERE email = $1", [email]);
  return (await getUser(id))!;
}

export async function resendInvite(id: string, inviter: User) {
  const user = await getUser(id);
  if (!user) throw new AuthError("User not found.", 404);
  if (user.status === "disabled") throw new AuthError("Enable this person first.", 400);
  await issueLink(user, user.status === "invited" ? "invite" : "reset", user.workspaceId, inviter.name || inviter.email);
}

/** Sends a reset link if the account exists. Always looks the same from outside. */
export async function requestReset(email: string, ip: string) {
  await throttle(`reset:${ip}`, 5, 60);
  const e = email.trim().toLowerCase();
  // At most 3 reset emails an hour per address, whoever asks. Applied silently (and to unknown addresses too),
  // so the reply still never shows whether an account exists.
  if (!(await allow(`reset-email:${e}`, 3, 60))) return;
  const user = await one<UserRow>(`${MEMBERS} WHERE u.email = $1 AND ${CAN_OPEN} ORDER BY m.accepted_at NULLS LAST, m.created_at LIMIT 1`, [e]);
  if (user) await issueLink(fromRow(user), "reset", user.workspace_id, undefined, { keepOld: true });
}

export async function linkInfo(token: string) {
  const r = await one<{ email: string; name: string; purpose: string }>(
    `SELECT u.email, u.name, i.purpose FROM invites i JOIN users u ON u.id = i.user_id JOIN workspace_members m ON m.user_id = i.user_id AND m.workspace_id = i.workspace_id
     WHERE i.token_hash = $1 AND i.used_at IS NULL AND i.expires_at > now() AND m.status <> 'disabled'`,
    [sha256(token)],
  );
  if (!r) throw new AuthError("This link has expired or was already used. Ask for a new one.", 410);
  return r;
}

/** Returns who it was and the workspace the link was for, to sign them in there. */
export async function setPassword(token: string, password: string, name?: string): Promise<{ userId: string; workspaceId: string }> {
  const hash = await hashPassword(password);
  return tx(async (c) => {
    const r = await c.query<{ user_id: string; workspace_id: string }>(
      `UPDATE invites SET used_at = now() WHERE token_hash = $1 AND used_at IS NULL AND expires_at > now() RETURNING user_id, workspace_id`,
      [sha256(token)],
    );
    const link = r.rows[0];
    if (!link) throw new AuthError("This link has expired or was already used. Ask for a new one.", 410);
    const userId = link.user_id;
    const m = await c.query("UPDATE workspace_members SET status = 'active', accepted_at = COALESCE(accepted_at, now()) WHERE workspace_id = $1 AND user_id = $2 AND status <> 'disabled'", [link.workspace_id, userId]);
    if (!m.rowCount) throw new AuthError("This account is disabled.", 403);
    await c.query("UPDATE users SET password_hash = $2, name = CASE WHEN $3::text <> '' THEN $3 ELSE name END WHERE id = $1", [userId, hash, name?.trim() ?? ""]);
    await c.query("UPDATE invites SET used_at = now() WHERE user_id = $1 AND used_at IS NULL AND (workspace_id = $2 OR purpose = 'reset')", [userId, link.workspace_id]); // other links that could set it are retired; an invite to another workspace stays
    await c.query("DELETE FROM sessions WHERE user_id = $1", [userId]); // sign out everywhere after a reset
    return { userId, workspaceId: link.workspace_id };
  });
}

// ---- Sessions ----------------------------------------------------------------

/** Counts one attempt under `key`. False when `max` attempts were already made in the last `minutes`. */
/** `count`: how many to take at once; all of them or none. */
export async function allow(key: string, max: number, minutes: number, count = 1): Promise<boolean> {
  return tx(async (c) => {
    // One at a time per key, or attempts made at the same moment would all count before any is written down.
    await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`allow:${key}`]);
    const r = await c.query<{ n: string }>("SELECT count(*) AS n FROM login_attempts WHERE key = $1 AND at > now() - make_interval(mins => $2)", [key, minutes]);
    if (Number(r.rows[0]?.n ?? 0) + count > max) return false;
    await c.query("INSERT INTO login_attempts (key) SELECT $1 FROM generate_series(1, $2::int)", [key, count]);
    return true;
  });
}

/** Minutes until `count` more fit under a limit that allow() just refused. */
export async function minutesUntilAllowed(key: string, max: number, minutes: number, count = 1): Promise<number> {
  // The oldest ones leave the window first: once `count` of them have, there is room.
  const r = await one<{ wait: number | null }>(
    `SELECT ceil(extract(epoch FROM at + make_interval(mins => $2) - now()) / 60)::int AS wait FROM login_attempts
     WHERE key = $1 AND at > now() - make_interval(mins => $2) ORDER BY at DESC OFFSET greatest($3::int - $4::int, 0) LIMIT 1`,
    [key, minutes, max, count],
  );
  return Math.max(1, r?.wait ?? 1);
}

/** Like allow(), but refuses with 429. Keys are kept for a day (see runScheduledWork), so windows can be up to 24 hours. */
export async function throttle(key: string, max: number, minutes: number, message = "Too many attempts. Wait a few minutes and try again.") {
  if (!(await allow(key, max, minutes))) throw new AuthError(message, 429);
}

export async function login(email: string, password: string, ip: string) {
  const e = email.trim().toLowerCase();
  await throttle(`ip:${ip}`, 20, 15);
  // Guessing one account is limited per address, so a stranger failing on purpose locks out only themself,
  // not the account's owner. The account-wide cap is a backstop against guessing from many addresses.
  await throttle(`pair:${e}|${ip}`, 8, 15);
  await throttle(`email:${e}`, 100, 60);
  const r = await one<{ id: string; password_hash: string | null }>("SELECT id, password_hash FROM users WHERE email = $1", [e]);
  const ok = await verifyPassword(password, r?.password_hash ?? null);
  if (!r || !ok) throw new AuthError("Email or password is incorrect.");
  const workspace = await one<{ id: string }>(`SELECT m.workspace_id AS id ${IN_WORKSPACES} WHERE m.user_id = $1 AND ${CAN_OPEN} ORDER BY m.accepted_at NULLS LAST, m.created_at LIMIT 1`, [r.id]);
  if (!workspace) {
    const pending = await one("SELECT 1 FROM workspace_members WHERE user_id = $1 AND status = 'invited'", [r.id]);
    throw new AuthError(pending ? "Finish setting your password from the invite email." : "This account is disabled.", 403);
  }
  await q("DELETE FROM login_attempts WHERE key = ANY($1::text[])", [[`email:${e}`, `pair:${e}|${ip}`]]);
  return createSession(r.id, workspace.id);
}

/** Signs a person in to one workspace. It has to be one of theirs: sessionUser checks that on every request. */
export async function createSession(userId: string, workspaceId: string) {
  const id = randomToken();
  await q("INSERT INTO sessions (id_hash, user_id, workspace_id, expires_at) VALUES ($1, $2, $3, now() + make_interval(days => $4))", [sha256(id), userId, workspaceId, SESSION_DAYS]);
  await q("UPDATE users SET last_login_at = now() WHERE id = $1", [userId]);
  return id;
}

export function setSessionCookie(reply: FastifyReply, id: string) {
  const parts = [`${COOKIE}=${id}`, "Path=/", "HttpOnly", "SameSite=Lax", `Max-Age=${SESSION_DAYS * 86400}`];
  if (config.isVercel) parts.push("Secure");
  reply.header("set-cookie", parts.join("; "));
}

export function clearSessionCookie(reply: FastifyReply) {
  reply.header("set-cookie", `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${config.isVercel ? "; Secure" : ""}`);
}

function readCookie(req: { headers: { cookie?: string } }): string | null {
  const header = req.headers.cookie ?? "";
  for (const part of header.split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === COOKIE) return v.join("=") || null;
  }
  return null;
}

/** Takes anything with a cookie header: a Fastify request, or the plain one that opens a WebSocket. */
export async function sessionUser(req: { headers: { cookie?: string } }): Promise<User | null> {
  const id = readCookie(req);
  if (!id || id.length > 100) return null;
  const r = await one<UserRow>(
    `${MEMBERS} JOIN sessions s ON s.user_id = m.user_id AND s.workspace_id = m.workspace_id WHERE s.id_hash = $1 AND s.expires_at > now() AND ${CAN_OPEN}`,
    [sha256(id)],
  );
  return r ? fromRow(r) : null;
}

export async function logout(req: FastifyRequest) {
  const id = readCookie(req);
  if (id) await q("DELETE FROM sessions WHERE id_hash = $1", [sha256(id)]);
}

// ---- Permissions and limits --------------------------------------------------

declare module "fastify" {
  interface FastifyRequest {
    user: User | null;
  }
}

export function requireUser(req: FastifyRequest): User {
  if (!req.user) throw new AuthError("Sign in to continue.");
  return req.user;
}

export function requireOwner(req: FastifyRequest): User {
  const u = requireUser(req);
  if (u.role !== "owner") throw new AuthError("Only the super admin can do this.", 403);
  return u;
}

/** For what belongs to the platform rather than to a workspace. */
export function requirePlatformAdmin(req: FastifyRequest): User {
  const u = requireOwner(req);
  if (!u.isPlatformAdmin) throw new AuthError("Only the platform's admin can do this.", 403);
  return u;
}

/** No exception for owners: their list already holds every Page of their workspace, and no Page of another. */
export const canUsePage = (user: User, pageId: string | null | undefined) => !!pageId && user.pageIds.includes(pageId);

export function requirePage(user: User, pageId: string) {
  if (canUsePage(user, pageId)) return;
  if (user.role === "owner") throw new AuthError("Page not found.", 404);
  throw new AuthError("You don't have access to this Page.", 403);
}

/** Records one use of a limited feature, or refuses if today's limit is reached. The owner has no limits. */
export async function consume(user: User, kind: "upload" | "ai") {
  if (user.role === "owner") return;
  const limit = kind === "upload" ? user.uploadsPerDay : user.aiPerDay;
  const r = await one<{ n: string }>("SELECT count(*) AS n FROM usage_events WHERE user_id = $1 AND workspace_id = $3 AND kind = $2 AND at > now() - interval '24 hours'", [user.id, kind, user.workspaceId]);
  if (Number(r?.n ?? 0) >= limit) {
    throw new AuthError(
      kind === "upload" ? `You've reached your limit of ${limit} uploads in 24 hours.` : `You've reached your limit of ${limit} AI generations in 24 hours.`,
      429,
    );
  }
  await q("INSERT INTO usage_events (user_id, kind, workspace_id) VALUES ($1, $2, $3)", [user.id, kind, user.workspaceId]);
}

export async function usageToday(userId: string) {
  const rows = await q<{ kind: string; n: string }>(
    "SELECT kind, count(*) AS n FROM usage_events WHERE user_id = $1 AND workspace_id = $2 AND at > now() - interval '24 hours' GROUP BY kind",
    [userId, currentWorkspace()],
  );
  return { uploads: Number(rows.find((r) => r.kind === "upload")?.n ?? 0), ai: Number(rows.find((r) => r.kind === "ai")?.n ?? 0) };
}

/** Creates the platform's admin, who owns the first workspace, from OWNER_EMAIL if missing and emails the invite. */
export async function inviteOwner() {
  const existing = await one<{ status: string }>("SELECT status FROM workspace_members WHERE workspace_id = $1 AND role = 'owner'", [FIRST_WORKSPACE]);
  if (existing && existing.status === "active") return { sent: false, reason: "The super admin already has a password." };
  if (!config.ownerEmail) return { sent: false, reason: "Set OWNER_EMAIL to the super admin's address first." };
  const owner = await inWorkspace(FIRST_WORKSPACE, () => inviteUser({ email: config.ownerEmail!, name: "", role: "owner" }, null));
  await q("UPDATE users SET is_platform_admin = true WHERE id = $1", [owner.id]);
  return { sent: true, reason: `Invite sent to ${config.ownerEmail}.` };
}

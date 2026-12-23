import type { FastifyReply, FastifyRequest } from "fastify";
import { config } from "./config.js";
import { one, q, tx } from "./db.js";
import { linkEmail, sendMail } from "./mail.js";
import { hashPassword, randomToken, sha256, verifyPassword } from "./security.js";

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
  /** Pages a contributor may work on. Empty for the owner, who can use every Page. */
  pageIds: string[];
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
  page_ids: string[] | null;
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
  pageIds: r.page_ids ?? [],
});

const USER_COLS =
  "id, email, name, role, status, uploads_per_day, ai_per_day, created_at, last_login_at, ARRAY(SELECT page_id FROM user_pages up WHERE up.user_id = users.id ORDER BY page_id) AS page_ids";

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

export async function listUsers(): Promise<User[]> {
  return (await q<UserRow>(`SELECT ${USER_COLS} FROM users ORDER BY role DESC, created_at`)).map(fromRow);
}

export async function getUser(id: string): Promise<User | null> {
  const r = await one<UserRow>(`SELECT ${USER_COLS} FROM users WHERE id = $1`, [id]);
  return r ? fromRow(r) : null;
}

async function setUserPages(c: { query: (t: string, p: unknown[]) => Promise<unknown> }, userId: string, pageIds: string[]) {
  await c.query("DELETE FROM user_pages WHERE user_id = $1", [userId]);
  if (pageIds.length) {
    await c.query("INSERT INTO user_pages (user_id, page_id) SELECT $1, p.id FROM pages p WHERE p.id = ANY($2::text[])", [userId, pageIds]);
  }
}

export async function updateUser(
  id: string,
  patch: { name?: string; status?: "active" | "disabled"; uploadsPerDay?: number; aiPerDay?: number; pageIds?: string[] },
) {
  const user = await getUser(id);
  if (!user) throw new AuthError("User not found.", 404);
  if (user.role === "owner" && patch.status === "disabled") throw new AuthError("The super admin can't be disabled.", 400);
  if (patch.status === "active" && user.status === "invited") throw new AuthError("This person hasn't set a password yet.", 400);
  await q(
    `UPDATE users SET name = COALESCE($2, name), status = COALESCE($3, status),
       uploads_per_day = COALESCE($4, uploads_per_day), ai_per_day = COALESCE($5, ai_per_day) WHERE id = $1`,
    [id, patch.name ?? null, patch.status ?? null, patch.uploadsPerDay ?? null, patch.aiPerDay ?? null],
  );
  if (patch.pageIds && user.role === "contributor") await tx((c) => setUserPages(c, id, patch.pageIds!));
  if (patch.status === "disabled") await q("DELETE FROM sessions WHERE user_id = $1", [id]);
  return (await getUser(id))!;
}

/** Creates a one-time link and emails it. Returns nothing secret. */
async function issueLink(
  user: { id: string; email: string; name: string },
  purpose: "invite" | "reset",
  inviter?: string,
  opts: { keepOld?: boolean } = {},
) {
  const token = randomToken();
  const hours = LINK_HOURS[purpose];
  await tx(async (c) => {
    // Old links stop working when the super admin sends a new one. A reset anyone can ask for (keepOld) leaves
    // them alone, so a stranger can't cancel the link a person is about to use; setPassword retires the rest.
    if (!opts.keepOld) await c.query("UPDATE invites SET used_at = now() WHERE user_id = $1 AND used_at IS NULL", [user.id]);
    await c.query("INSERT INTO invites (token_hash, user_id, purpose, expires_at) VALUES ($1, $2, $3, now() + make_interval(hours => $4))", [
      sha256(token),
      user.id,
      purpose,
      hours,
    ]);
  });
  // The token sits in the URL fragment, so it never reaches server logs or Referer headers.
  const link = `${config.appUrl}/set-password#t=${token}`;
  await sendMail(linkEmail(purpose, { to: user.email, name: user.name, inviter, link, hours }));
}

export async function inviteUser(
  input: { email: string; name: string; role: Role; uploadsPerDay?: number; aiPerDay?: number; pageIds?: string[] },
  inviter: User | null,
) {
  const email = input.email.trim().toLowerCase();
  const existing = await one<{ id: string; status: string }>("SELECT id, status FROM users WHERE email = $1", [email]);
  if (existing && existing.status !== "invited") throw new AuthError("This person already has an account.", 409);
  let id = existing?.id;
  const created = !id;
  if (!id) {
    const row = await one<{ id: string }>(
      `INSERT INTO users (email, name, role, uploads_per_day, ai_per_day, invited_by) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
      [email, input.name.trim(), input.role, input.uploadsPerDay ?? 10, input.aiPerDay ?? 40, inviter?.id ?? null],
    );
    id = row!.id;
  }
  if (input.pageIds && input.role === "contributor") await tx((c) => setUserPages(c, id!, input.pageIds!));
  try {
    await issueLink({ id, email, name: input.name.trim() }, "invite", inviter?.name || inviter?.email);
  } catch (e) {
    if (created) await q("DELETE FROM users WHERE id = $1", [id]); // no half-invited accounts when email fails
    throw e;
  }
  await q("DELETE FROM access_requests WHERE email = $1", [email]); // an invite answers their request, if they made one
  return (await getUser(id))!;
}

export async function resendInvite(id: string, inviter: User) {
  const user = await getUser(id);
  if (!user) throw new AuthError("User not found.", 404);
  if (user.status === "disabled") throw new AuthError("Enable this person first.", 400);
  await issueLink(user, user.status === "invited" ? "invite" : "reset", inviter.name || inviter.email);
}

/** Sends a reset link if the account exists. Always looks the same from outside. */
export async function requestReset(email: string, ip: string) {
  await throttle(`reset:${ip}`, 5, 60);
  const e = email.trim().toLowerCase();
  // At most 3 reset emails an hour per address, whoever asks. Applied silently (and to unknown addresses too),
  // so the reply still never shows whether an account exists.
  if (!(await allow(`reset-email:${e}`, 3, 60))) return;
  const user = await one<UserRow>(`SELECT ${USER_COLS} FROM users WHERE email = $1`, [e]);
  if (user && user.status === "active") await issueLink(fromRow(user), "reset", undefined, { keepOld: true });
}

export async function linkInfo(token: string) {
  const r = await one<{ email: string; name: string; purpose: string }>(
    `SELECT u.email, u.name, i.purpose FROM invites i JOIN users u ON u.id = i.user_id
     WHERE i.token_hash = $1 AND i.used_at IS NULL AND i.expires_at > now() AND u.status <> 'disabled'`,
    [sha256(token)],
  );
  if (!r) throw new AuthError("This link has expired or was already used. Ask for a new one.", 410);
  return r;
}

export async function setPassword(token: string, password: string, name?: string) {
  const hash = await hashPassword(password);
  return tx(async (c) => {
    const r = await c.query<{ user_id: string }>(
      `UPDATE invites SET used_at = now() WHERE token_hash = $1 AND used_at IS NULL AND expires_at > now() RETURNING user_id`,
      [sha256(token)],
    );
    const userId = r.rows[0]?.user_id;
    if (!userId) throw new AuthError("This link has expired or was already used. Ask for a new one.", 410);
    const u = await c.query(
      `UPDATE users SET password_hash = $2, status = 'active', name = CASE WHEN $3::text <> '' THEN $3 ELSE name END
       WHERE id = $1 AND status <> 'disabled' RETURNING id`,
      [userId, hash, name?.trim() ?? ""],
    );
    if (!u.rowCount) throw new AuthError("This account is disabled.", 403);
    await c.query("UPDATE invites SET used_at = now() WHERE user_id = $1 AND used_at IS NULL", [userId]); // any other pending link is retired
    await c.query("DELETE FROM sessions WHERE user_id = $1", [userId]); // sign out everywhere after a reset
    return userId;
  });
}

// ---- Sessions ----------------------------------------------------------------

/** Counts one attempt under `key`. False when `max` attempts were already made in the last `minutes`. */
export async function allow(key: string, max: number, minutes: number): Promise<boolean> {
  const r = await one<{ n: string }>("SELECT count(*) AS n FROM login_attempts WHERE key = $1 AND at > now() - make_interval(mins => $2)", [key, minutes]);
  if (Number(r?.n ?? 0) >= max) return false;
  await q("INSERT INTO login_attempts (key) VALUES ($1)", [key]);
  return true;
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
  const r = await one<UserRow & { password_hash: string | null }>(`SELECT ${USER_COLS}, password_hash FROM users WHERE email = $1`, [e]);
  const ok = await verifyPassword(password, r?.password_hash ?? null);
  if (!r || !ok) throw new AuthError("Email or password is incorrect.");
  if (r.status !== "active") throw new AuthError(r.status === "disabled" ? "This account is disabled." : "Finish setting your password from the invite email.", 403);
  await q("DELETE FROM login_attempts WHERE key = ANY($1::text[])", [[`email:${e}`, `pair:${e}|${ip}`]]);
  return createSession(r.id);
}

export async function createSession(userId: string) {
  const id = randomToken();
  await q("INSERT INTO sessions (id_hash, user_id, expires_at) VALUES ($1, $2, now() + make_interval(days => $3))", [sha256(id), userId, SESSION_DAYS]);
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
    `SELECT ${USER_COLS} FROM users WHERE status = 'active' AND id = (SELECT user_id FROM sessions WHERE id_hash = $1 AND expires_at > now())`,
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

export const canUsePage = (user: User, pageId: string | null | undefined) => user.role === "owner" || (!!pageId && user.pageIds.includes(pageId));

export function requirePage(user: User, pageId: string) {
  if (!canUsePage(user, pageId)) throw new AuthError("You don't have access to this Page.", 403);
}

/** Records one use of a limited feature, or refuses if today's limit is reached. The owner has no limits. */
export async function consume(user: User, kind: "upload" | "ai") {
  if (user.role === "owner") return;
  const limit = kind === "upload" ? user.uploadsPerDay : user.aiPerDay;
  const r = await one<{ n: string }>("SELECT count(*) AS n FROM usage_events WHERE user_id = $1 AND kind = $2 AND at > now() - interval '24 hours'", [user.id, kind]);
  if (Number(r?.n ?? 0) >= limit) {
    throw new AuthError(
      kind === "upload" ? `You've reached your limit of ${limit} uploads in 24 hours.` : `You've reached your limit of ${limit} AI generations in 24 hours.`,
      429,
    );
  }
  await q("INSERT INTO usage_events (user_id, kind) VALUES ($1, $2)", [user.id, kind]);
}

export async function usageToday(userId: string) {
  const rows = await q<{ kind: string; n: string }>(
    "SELECT kind, count(*) AS n FROM usage_events WHERE user_id = $1 AND at > now() - interval '24 hours' GROUP BY kind",
    [userId],
  );
  return { uploads: Number(rows.find((r) => r.kind === "upload")?.n ?? 0), ai: Number(rows.find((r) => r.kind === "ai")?.n ?? 0) };
}

/** Creates the super admin from OWNER_EMAIL if missing and emails the invite. */
export async function inviteOwner() {
  const existing = await one<{ id: string; status: string }>("SELECT id, status FROM users WHERE role = 'owner'");
  if (existing && existing.status === "active") return { sent: false, reason: "The super admin already has a password." };
  if (!config.ownerEmail) return { sent: false, reason: "Set OWNER_EMAIL to the super admin's address first." };
  await inviteUser({ email: config.ownerEmail, name: "", role: "owner" }, null);
  await q("UPDATE users SET is_platform_admin = true WHERE role = 'owner'");
  return { sent: true, reason: `Invite sent to ${config.ownerEmail}.` };
}

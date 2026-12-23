import { allow, AuthError, throttle } from "./auth.js";
import { config } from "./config.js";
import { one, q } from "./db.js";
import { accessRequestEmail, sendMail } from "./mail.js";

export interface AccessRequest {
  id: string;
  email: string;
  name: string;
  /** The Pages they say they run, in their own words. */
  pages: string;
  createdAt: string;
}

const PER_VISITOR_HOUR = 5;
/** All visitors together, so a flood from many addresses can't fill the list. */
const PER_DAY = 100;
const EMAILS_PER_DAY = 20;

/**
 * Keeps a request for the super admin to answer. The reply is the same whether the address is new, already asked or
 * already has an account, so the page never shows who is here. Returns true when it is a new request.
 */
export async function requestAccess(input: { email: string; name: string; pages: string }, ip: string): Promise<boolean> {
  await throttle(`access:${ip}`, PER_VISITOR_HOUR, 60);
  await throttle("access-all", PER_DAY, 1440, "Too many requests today. Try again tomorrow.");
  const email = input.email.trim().toLowerCase();
  const row = await one(
    `INSERT INTO access_requests (email, name, pages) SELECT $1, $2, $3
     WHERE NOT EXISTS (SELECT 1 FROM users WHERE email = $1) ON CONFLICT (email) DO NOTHING RETURNING id`,
    [email, input.name, input.pages],
  );
  return !!row;
}

/** Tells the super admin about a new request. Capped per day: the request is on the People page either way. */
export async function announceRequest(input: { email: string; name: string; pages: string }) {
  const owner = await one<{ email: string }>("SELECT email FROM users WHERE role = 'owner' AND status = 'active'");
  if (!owner || !(await allow("access-email", EMAILS_PER_DAY, 1440))) return;
  await sendMail(accessRequestEmail({ to: owner.email, ...input, link: `${config.appUrl}/users` }));
}

export async function listAccessRequests(): Promise<AccessRequest[]> {
  const rows = await q<Omit<AccessRequest, "createdAt"> & { created_at: Date }>("SELECT id, email, name, pages, created_at FROM access_requests ORDER BY created_at DESC");
  return rows.map(({ created_at, ...r }) => ({ ...r, createdAt: created_at.toISOString() }));
}

export async function declineRequest(id: string) {
  if (!(await one("DELETE FROM access_requests WHERE id = $1 RETURNING id", [id]))) throw new AuthError("This request was already answered.", 404);
}

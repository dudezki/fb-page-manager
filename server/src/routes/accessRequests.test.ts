import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { FastifyInstance } from "fastify";

/**
 * Who may ask for access and who may answer. The parts that store something need TEST_DATABASE_URL: a throwaway local
 * Postgres. Never point it at a real database: the test writes to it. No email is set up here, so none is sent.
 */
const TEST_DB = process.env.TEST_DATABASE_URL;
if (TEST_DB && !/@?(localhost|127\.0\.0\.1)[:/]/.test(TEST_DB)) throw new Error("TEST_DATABASE_URL must be on this computer.");
process.env.VERCEL ??= "1"; // don't load .env
process.env.DATABASE_URL = TEST_DB ?? "postgres://nobody@127.0.0.1:1/none";
process.env.TOKEN_ENCRYPTION_KEY = Buffer.alloc(32, 1).toString("base64");
delete process.env.GMAIL_USER;

let app: FastifyInstance;
let cookie = "";
const call = async (method: "GET" | "POST" | "DELETE", url: string, payload?: object, from = "10.0.0.1") => {
  const r = await app.inject({ method, url, headers: { cookie, "x-forwarded-for": from }, ...(payload ? { payload } : {}) });
  return { status: r.statusCode, body: r.json() };
};
const ask = (body: object, from?: string) => call("POST", "/api/auth/request-access", body, from);

before(async () => {
  app = await (await import("../app.js")).buildApp();
});
after(async () => {
  await app.close();
  await (await import("../db.js")).pool.end();
});

test("a request needs a name and a real address, and nothing extra", async () => {
  for (const body of [{ email: "a@example.com" }, { email: "a@example.com", name: "  " }, { email: "nope", name: "Ana" }, { email: "a@example.com", name: "Ana", role: "owner" }]) {
    assert.equal((await ask(body)).status, 400, JSON.stringify(body));
  }
});

test("the email escapes what a stranger typed", async () => {
  const { accessRequestEmail } = await import("../mail.js");
  const m = accessRequestEmail({ to: "o@example.com", name: "<img src=x>", email: "a@example.com", pages: "A & B", link: "https://example.com/users" });
  assert.ok(m.html.includes("&lt;img src=x&gt;") && m.html.includes("A &amp; B"));
  assert.ok(!m.subject.includes("img"));
});

test("asking, listing, declining and inviting", { skip: !TEST_DB && "needs TEST_DATABASE_URL" }, async () => {
  const { q } = await import("../db.js");
  const { createSession, COOKIE } = await import("../auth.js");
  await q("DELETE FROM access_requests");
  await q("DELETE FROM login_attempts");
  await q("DELETE FROM users WHERE email LIKE '%@access.test'");
  const { FIRST_WORKSPACE } = await import("../migrations/workspaces.js");
  const join = (id: string, role: string) =>
    q("INSERT INTO workspace_members (workspace_id, user_id, role, status, uploads_per_day, ai_per_day) VALUES ($1, $2, $3, 'active', 10, 40) ON CONFLICT DO NOTHING", [FIRST_WORKSPACE, id, role]);
  const person = async (role: string, email: string) => {
    const { id } = (await q<{ id: string }>("INSERT INTO users (email, name, role, status) VALUES ($1, 'T', $2, 'active') RETURNING id", [email, role]))[0]!;
    await join(id, role);
    return id;
  };
  const owner = (await q<{ id: string }>("SELECT id FROM users WHERE role = 'owner'"))[0]?.id ?? (await person("owner", "owner@access.test"));
  await join(owner, "owner");
  await q("UPDATE users SET is_platform_admin = true WHERE id = $1", [owner]);
  const contributor = await person("contributor", "helper@access.test");
  const as = async (id: string | null) => (cookie = id ? `${COOKIE}=${await createSession(id, FIRST_WORKSPACE)}` : "");

  // New, repeated and already a member: all get the same answer, and only the first is kept.
  await as(null);
  const first = await ask({ email: "Ana@Access.test", name: " Ana Cruz ", pages: "Brew & Bean" });
  const again = await ask({ email: "ana@access.test", name: "Someone else" });
  const member = await ask({ email: "helper@access.test", name: "Helper" });
  assert.deepEqual([first, again, member], Array(3).fill({ status: 200, body: { ok: true } }));

  // Only the super admin sees and answers them.
  assert.equal((await call("GET", "/api/access-requests")).status, 401);
  await as(contributor);
  assert.equal((await call("GET", "/api/access-requests")).status, 403);
  await as(owner);
  const list = (await call("GET", "/api/access-requests")).body;
  assert.equal(list.length, 1);
  assert.deepEqual([list[0].email, list[0].name, list[0].pages], ["ana@access.test", "Ana Cruz", "Brew & Bean"]);
  await as(contributor);
  assert.equal((await call("DELETE", `/api/access-requests/${list[0].id}`)).status, 403);

  // A failed invite (no email set up) keeps the request; declining removes it, once.
  await as(owner);
  assert.equal((await call("POST", "/api/users", { email: "ana@access.test", name: "Ana Cruz", pageIds: [] })).status, 503);
  assert.equal((await call("GET", "/api/access-requests")).body.length, 1);
  assert.equal((await call("DELETE", `/api/access-requests/${list[0].id}`)).status, 200);
  assert.equal((await call("DELETE", `/api/access-requests/${list[0].id}`)).status, 404);

  // One visitor can ask five times an hour; others are not affected.
  await as(null);
  const tries = [];
  for (let i = 0; i < 6; i++) tries.push((await ask({ email: `n${i}@access.test`, name: "N" }, "10.0.0.9")).status);
  assert.deepEqual(tries, [200, 200, 200, 200, 200, 429]);
  assert.equal((await ask({ email: "other@access.test", name: "O" }, "10.0.0.10")).status, 200);
});

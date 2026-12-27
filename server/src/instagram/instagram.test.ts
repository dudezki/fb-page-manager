import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import type { FastifyInstance } from "fastify";
import pg from "pg";
import { dropTestDatabase } from "../testDatabase.js";

/**
 * A Page's Instagram account, against a stand-in Facebook. Nothing leaves this computer: any other address fails the
 * test. Needs TEST_DATABASE_URL (a throwaway local Postgres).
 */
const TEST_DB = process.env.TEST_DATABASE_URL;
if (TEST_DB && !/@?(localhost|127\.0\.0\.1)[:/]/.test(TEST_DB)) throw new Error("TEST_DATABASE_URL must be on this computer.");
const NAME = `instagram_test_${process.pid}`;
const own = new URL(TEST_DB ?? "postgres://nobody@127.0.0.1:1/none");
own.pathname = `/${NAME}`;
Object.assign(process.env, {
  VERCEL: "",
  DATABASE_URL: own.href,
  TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString("base64"),
  CRON_SECRET: "cron",
  AI_GATEWAY_API_KEY: "test",
  APP_URL: "https://app.test",
  INSTAGRAM_SYNC: "on",
  INSTAGRAM_WORKSPACES: "not-an-id",
  PRIVACY_URL: "https://policies.test/privacy",
  TERMS_URL: "https://policies.test/terms",
});
const skip = !TEST_DB && "needs TEST_DATABASE_URL";
const db = await import("../db.js");
const { q, one } = db;
const { config } = await import("../config.js");
const { FIRST_WORKSPACE } = await import("../migrations/workspaces.js");
const { accountUpkeep, KEEP_LOST_DAYS } = await import("./account.js");

const OTHER_WORKSPACE = "bbbbbbbb-0000-4000-8000-000000000001";
const [OWNER, HELPER, STRANGER] = [1, 2, 3].map((n) => `aaaaaaaa-0000-4000-8000-00000000000${n}`) as [string, string, string];
const [PAGE, PAGE2, THEIRS] = ["7100000001", "7100000002", "7200000001"];

// ---- The stand-in Facebook ----
type Fake = { id: string; username: string; name?: string; followers?: number };
let facebook: {
  /** The account linked to each Page. */
  linked: Record<string, Fake | undefined>;
  /** What reading the Page answers instead: Facebook's error code. */
  error: number | null; down: boolean;
  /** Today's count; null when the token can't post. */
  quota: { used: number; total: number } | null;
  asked: string[];
  scopes: string[];
};
const realFetch = globalThis.fetch;
const refuse = (code: number, message: string) => Response.json({ error: { message, code } }, { status: 400 });

async function standIn(input: unknown, init?: RequestInit): Promise<Response> {
  const url = new URL(String(input));
  assert.equal(url.hostname, "graph.facebook.com", `nothing but Facebook is asked: ${url.href}`);
  const headers = new Headers(init?.headers);
  assert.equal(headers.get("authorization"), "Bearer page-token", "the Page's own token, in the header");
  assert.ok(!url.search.includes("page-token"), "the token is never in the address");
  if (url.pathname.endsWith("/debug_token")) return Response.json({ data: { scopes: facebook.scopes } });
  assert.equal(init?.method ?? "GET", "GET", "this stage only reads");
  facebook.asked.push(url.pathname + url.search);
  if (facebook.down) throw new Error("network");
  const path = url.pathname.replace(/^\/v\d+\.\d+\//, "");
  if (path.endsWith("/content_publishing_limit")) return facebook.quota ? Response.json({ data: [{ quota_usage: facebook.quota.used, config: { quota_total: facebook.quota.total } }] }) : refuse(10, "(#10) Application does not have permission for this action");
  if (facebook.error === 190) return refuse(190, "Error validating access token");
  if (facebook.error === 10) return refuse(10, "(#10) To use Instagram Graph API, your use of this endpoint must be reviewed");
  if (facebook.error) return refuse(facebook.error, "Something else");
  assert.match(url.searchParams.get("fields") ?? "", /^instagram_business_account\{/);
  const a = facebook.linked[path];
  return Response.json({ id: path, ...(a ? { instagram_business_account: { id: a.id, username: a.username, name: a.name, profile_picture_url: `https://cdn.test/${a.id}.jpg`, followers_count: a.followers } } : {}) });
}

let app: FastifyInstance;
const cookies: Record<string, string> = {};
async function call(who: string | null, method: string, url: string, body?: object) {
  const r = await app.inject({ method: method as "GET", url, headers: who === "cron" ? { authorization: "Bearer cron" } : who ? { cookie: cookies[who]! } : {}, ...(body ? { payload: body } : {}) });
  return { status: r.statusCode, body: r.headers["content-type"]?.toString().includes("json") ? r.json() : null, text: r.body };
}
const check = (page = PAGE, who = "owner") => call(who, "POST", `/api/pages/${page}/instagram/check`);
const connect = (accountId: string, page = PAGE, who = "owner") => call(who, "POST", `/api/pages/${page}/instagram/connect`, { accountId });
const stored = () => q<{ page_id: string; ig_id: string; username: string; followers: number | null; lost_reason: string | null }>("SELECT page_id, ig_id, username, followers, lost_reason FROM instagram_accounts ORDER BY page_id");

before(async () => {
  if (!TEST_DB) return;
  const admin = new pg.Client({ connectionString: TEST_DB });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${NAME}`);
  await admin.end();
  await db.ready();
  const { encryptSecret } = await import("../security.js");
  const { createSession, COOKIE } = await import("../auth.js");
  await q("INSERT INTO workspaces (id, name) VALUES ($1, 'Other')", [OTHER_WORKSPACE]);
  for (const [id, name, role, w] of [[OWNER, "owner", "owner", FIRST_WORKSPACE], [HELPER, "helper", "contributor", FIRST_WORKSPACE], [STRANGER, "stranger", "owner", OTHER_WORKSPACE]] as const) {
    await q("INSERT INTO users (id, email, name, role) VALUES ($1, $2, $3, 'contributor')", [id, `${name}@instagram.test`, name]);
    await q("INSERT INTO workspace_members (workspace_id, user_id, role, status, uploads_per_day, ai_per_day, accepted_at) VALUES ($1, $2, $3, 'active', 9, 9, now())", [w, id, role]);
    cookies[name] = `${COOKIE}=${await createSession(id, w)}`;
  }
  for (const [p, w] of [[PAGE, FIRST_WORKSPACE], [PAGE2, FIRST_WORKSPACE], [THEIRS, OTHER_WORKSPACE]] as const) await q("INSERT INTO pages (id, name, token_enc, workspace_id) VALUES ($1, 'Page', $2, $3)", [p, encryptSecret("page-token"), w]);
  await q("INSERT INTO user_pages (user_id, page_id) VALUES ($1, $2)", [HELPER, PAGE]);
  globalThis.fetch = standIn as typeof fetch;
  const { buildApp } = await import("../app.js");
  app = await buildApp();
  await app.ready();
});
beforeEach(async () => {
  facebook = { linked: { [PAGE]: { id: "17841400000000001", username: "skye.valencia", name: "Skye Valencia", followers: 12400 } }, error: null, down: false, quota: { used: 3, total: 100 }, asked: [], scopes: ["instagram_basic"] };
  Object.assign(config.instagram, { on: true, workspaces: [FIRST_WORKSPACE, OTHER_WORKSPACE] });
  if (TEST_DB) {
    for (const t of ["instagram_accounts", "login_attempts"]) await q(`DELETE FROM ${t}`);
    const { encryptSecret } = await import("../security.js");
    await q("UPDATE pages SET token_enc = $1", [encryptSecret("page-token")]);
  }
});
after(async () => {
  globalThis.fetch = realFetch;
  await app?.close();
  await db.pool.end();
  if (!TEST_DB) return;
  const admin = new pg.Client({ connectionString: TEST_DB });
  await admin.connect();
  await dropTestDatabase(admin, NAME);
  await admin.end();
});

test("a mistyped INSTAGRAM_WORKSPACES opens it to nobody", { skip }, async () => {
  const { instagramOpen } = await import("./access.js");
  const { inWorkspace } = await import("../workspace.js");
  Object.assign(config.instagram, { workspaces: [] });
  assert.equal(await inWorkspace(FIRST_WORKSPACE, async () => instagramOpen()), false);
  assert.equal((await check()).status, 503);
  assert.equal((await connect("17841400000000001")).status, 503);
  assert.equal(facebook.asked.length, 0, "Facebook is not asked while it is off");
  assert.equal((await call("owner", "GET", `/api/pages/${PAGE}/instagram`)).body.on, false);
});

test("looking up shows the account and stores nothing; the yes links it", { skip }, async () => {
  const seen = await check();
  assert.equal(seen.status, 200, seen.text);
  assert.deepEqual(seen.body.found, { outcome: "found", account: { id: "17841400000000001", username: "skye.valencia", name: "Skye Valencia", pictureUrl: "https://cdn.test/17841400000000001.jpg", followers: 12400, posts: { used: 3, limit: 100 } } });
  assert.equal(seen.body.account, null);
  assert.deepEqual(await stored(), [], "nothing is linked before the yes");

  const linked = await connect("17841400000000001");
  assert.equal(linked.status, 200, linked.text);
  assert.equal(linked.body.account.username, "skye.valencia");
  assert.equal(linked.body.account.connectedBy, "owner");
  assert.equal(linked.body.account.needsReconnect, false);
  assert.deepEqual(linked.body.account.posts, { used: 3, limit: 100 });
  assert.deepEqual(linked.body.policies, { privacy: "https://policies.test/privacy", terms: "https://policies.test/terms" });

  const pages = (await call("owner", "GET", "/api/pages")).body as { id: string; instagram: unknown }[];
  assert.deepEqual(pages.find((p) => p.id === PAGE)!.instagram, { id: "17841400000000001", username: "skye.valencia", followers: 12400, needsReconnect: false, aiGenerated: null, autoSync: false });
  assert.equal(pages.find((p) => p.id === PAGE2)!.instagram, null);
  assert.equal((await call("owner", "GET", "/api/me")).body.app.instagram, true);
});

test("Settings names the permissions that managing posts still needs", { skip }, async () => {
  assert.deepEqual((await check()).body.missing, ["instagram_manage_insights", "instagram_manage_comments", "instagram_manage_contents"]);
  facebook.scopes = ["instagram_manage_insights", "instagram_manage_comments", "instagram_manage_contents"];
  assert.deepEqual((await check()).body.missing, []);
});

test("an id that isn't this Page's account links nothing", { skip }, async () => {
  assert.equal((await connect("17841400000000999")).status, 409);
  assert.equal((await connect("not-a-number")).status, 400);
  facebook.linked[PAGE] = undefined;
  assert.equal((await connect("17841400000000001")).status, 409);
  assert.deepEqual(await stored(), []);
});

test("one account, one Page", { skip }, async () => {
  await connect("17841400000000001");
  facebook.linked[PAGE2] = facebook.linked[PAGE];
  const second = await connect("17841400000000001", PAGE2);
  assert.equal(second.status, 409);
  assert.match(second.body.error, /another Page/);
  assert.equal((await stored()).length, 1);
});

test("each way Facebook can answer has its own outcome", { skip }, async () => {
  facebook.linked[PAGE] = undefined;
  assert.equal((await check()).body.found.outcome, "none");
  facebook.error = 10;
  assert.equal((await check()).body.found.outcome, "permission");
  facebook.error = 190;
  assert.equal((await check()).body.found.outcome, "token");
  facebook.error = 2;
  assert.equal((await check()).body.found.outcome, "failed");
  facebook.error = null;
  facebook.down = true;
  assert.equal((await check()).body.found.outcome, "failed");
  facebook.down = false;
  await q("UPDATE pages SET token_enc = NULL WHERE id = $1", [PAGE]);
  facebook.asked = [];
  assert.equal((await check()).body.found.outcome, "token");
  assert.equal(facebook.asked.length, 0, "no token, so nothing to ask with");
});

test("a token that can read but not post still links, without a count", { skip }, async () => {
  facebook.quota = null;
  assert.equal((await check()).body.found.account.posts, null);
  assert.equal((await connect("17841400000000001")).body.account.posts, null);
});

test("only the workspace's super admin, and only its own Pages", { skip }, async () => {
  await connect("17841400000000001");
  for (const [method, path, body] of [["GET", "", undefined], ["POST", "/check", undefined], ["POST", "/connect", { accountId: "17841400000000001" }], ["DELETE", "", undefined]] as const) {
    assert.equal((await call("helper", method, `/api/pages/${PAGE}/instagram${path}`, body)).status, 403, `${method} ${path} as contributor`);
    assert.equal((await call("stranger", method, `/api/pages/${PAGE}/instagram${path}`, body)).status, 404, `${method} ${path} from another workspace`);
    assert.equal((await call(null, method, `/api/pages/${PAGE}/instagram${path}`, body)).status, 401);
  }
  assert.equal((await stored()).length, 1, "none of them removed it");
  const helperPages = (await call("helper", "GET", "/api/pages")).body as { instagram: unknown }[];
  assert.ok(helperPages.length && helperPages.every((p) => p.instagram === null), "contributors aren't sent the account");
});

test("checking a linked account refreshes it, or says why it is out of reach", { skip }, async () => {
  await connect("17841400000000001");
  facebook.linked[PAGE] = { id: "17841400000000001", username: "skye.v", followers: 13000 };
  const fresh = await check();
  assert.equal(fresh.body.account.username, "skye.v");
  assert.equal(fresh.body.account.followers, 13000);

  facebook.down = true;
  assert.equal((await check()).body.account.needsReconnect, false, "Facebook being down loses nothing");
  facebook.down = false;

  facebook.error = 190;
  const lost = await check();
  assert.equal(lost.body.account.needsReconnect, true);
  assert.match(lost.body.account.lostReason, /refused/);
  assert.equal((await call("owner", "GET", "/api/pages")).body.find((p: { id: string }) => p.id === PAGE).instagram.needsReconnect, true);

  facebook.error = null;
  assert.equal((await check()).body.account.needsReconnect, false, "it comes back by itself once Facebook answers");

  facebook.linked[PAGE] = { id: "17841400000000777", username: "someone.else" };
  const swapped = await check();
  assert.equal(swapped.body.account.username, "skye.v", "another account never takes its place silently");
  assert.equal(swapped.body.account.needsReconnect, true);

  await q("UPDATE instagram_accounts SET lost_at = NULL, lost_reason = NULL");
  await q("UPDATE pages SET token_enc = NULL WHERE id = $1", [PAGE]);
  assert.equal((await call("owner", "GET", `/api/pages/${PAGE}/instagram`)).body.account.needsReconnect, true, "a Page without a token can't reach Instagram");
});

test("disconnect deletes what is stored, also while Instagram is off", { skip }, async () => {
  await connect("17841400000000001");
  Object.assign(config.instagram, { on: false });
  facebook.asked = [];
  const r = await call("owner", "DELETE", `/api/pages/${PAGE}/instagram`);
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.account, null);
  assert.deepEqual(await stored(), []);
  assert.equal(facebook.asked.length, 0, "nothing is changed or asked at Facebook");
});

test("the daily round refreshes old rows and drops accounts that stayed out of reach", { skip }, async () => {
  await connect("17841400000000001");
  facebook.linked[PAGE2] = { id: "17841400000000002", username: "second" };
  await connect("17841400000000002", PAGE2);
  assert.deepEqual(await accountUpkeep(), { checked: 0, dropped: 0 }, "just checked: nothing is due");

  await q("UPDATE instagram_accounts SET tried_at = now() - interval '21 hours'");
  facebook.linked[PAGE] = { id: "17841400000000001", username: "skye.valencia", followers: 20000 };
  facebook.linked[PAGE2] = undefined;
  assert.deepEqual(await accountUpkeep(), { checked: 2, dropped: 0 });
  const rows = await stored();
  assert.equal(rows[0]!.followers, 20000);
  assert.match(rows[1]!.lost_reason ?? "", /no longer has this Instagram account/);

  await q(`UPDATE instagram_accounts SET lost_at = now() - interval '${KEEP_LOST_DAYS + 1} days' WHERE page_id = $1`, [PAGE2]);
  await q("UPDATE instagram_accounts SET tried_at = now() - interval '21 hours'");
  Object.assign(config.instagram, { on: false });
  facebook.asked = [];
  assert.deepEqual(await accountUpkeep(), { checked: 0, dropped: 1 }, "off: nothing is read, and the old row still goes");
  assert.equal(facebook.asked.length, 0);
  assert.equal((await one<{ n: string }>("SELECT count(*) AS n FROM instagram_accounts"))!.n, "1");
});

test("removing a Page removes its account", { skip }, async () => {
  facebook.linked[PAGE2] = { id: "17841400000000002", username: "second" };
  await connect("17841400000000002", PAGE2);
  await q("DELETE FROM instagram_accounts WHERE page_id = $1", [PAGE]);
  const { encryptSecret } = await import("../security.js");
  await q("INSERT INTO pages (id, name, token_enc, workspace_id) VALUES ('7100000009', 'Gone', $1, $2)", [encryptSecret("page-token"), FIRST_WORKSPACE]);
  facebook.linked["7100000009"] = { id: "17841400000000009", username: "gone" };
  await connect("17841400000000009", "7100000009");
  await q("DELETE FROM pages WHERE id = '7100000009'");
  assert.deepEqual((await stored()).map((r) => r.username), ["second"]);
});

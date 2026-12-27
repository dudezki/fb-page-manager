import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import type { FastifyInstance } from "fastify";
import pg from "pg";
import { dropTestDatabase } from "../testDatabase.js";

/**
 * The posts on a Page's Instagram account: listing, numbers, comments on or off, deleting. Against a stand-in Instagram. Nothing leaves this computer: any other address fails the
 * test. Needs TEST_DATABASE_URL (a throwaway local Postgres).
 */
const TEST_DB = process.env.TEST_DATABASE_URL;
if (TEST_DB && !/@?(localhost|127\.0\.0\.1)[:/]/.test(TEST_DB)) throw new Error("TEST_DATABASE_URL must be on this computer.");
const NAME = `instagram_library_test_${process.pid}`;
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
  INSTAGRAM_WORKSPACES: "all",
  PRIVACY_URL: "https://policies.test/privacy",
  TERMS_URL: "https://policies.test/terms",
});
const skip = !TEST_DB && "needs TEST_DATABASE_URL";
const db = await import("../db.js");
const { q, one } = db;
const { config } = await import("../config.js");
const { FIRST_WORKSPACE } = await import("../migrations/workspaces.js");

const OTHER_WORKSPACE = "bbbbbbbb-0000-4000-8000-000000000001";
const [OWNER, HELPER, STRANGER] = [1, 2, 3].map((n) => `aaaaaaaa-0000-4000-8000-00000000000${n}`) as [string, string, string];
const [PAGE, THEIRS] = ["7100000001", "7200000001"];
const IG = "17841400000000001";

// ---- The stand-in Instagram ----
const ALL = ["instagram_manage_insights", "instagram_manage_comments", "instagram_manage_contents"];
const media = (id: string, more: object = {}) => ({ id, caption: `Caption ${id}`, media_type: "VIDEO", media_product_type: "REELS", media_url: `https://scontent.cdninstagram.com/${id}.mp4`, thumbnail_url: `https://scontent.cdninstagram.com/${id}.jpg`, permalink: `https://www.instagram.com/reel/${id}/`, timestamp: "2026-12-26T08:00:00+0000", like_count: 12, comments_count: 3, is_comment_enabled: true, owner: { id: IG }, ...more });
type Media = ReturnType<typeof media>;
let insta: { posts: Media[]; scopes: string[] | null; next: boolean; error: { code: number; subcode?: number; message?: string } | null; writeError: { code: number; subcode?: number; message?: string } | null; loseAnswer: boolean; noInsights: string[]; insightsRefused: boolean; asked: string[]; writes: string[] };
const realFetch = globalThis.fetch;
const refuse = (e: { code: number; subcode?: number; message?: string }) => Response.json({ error: { message: e.message ?? "no", code: e.code, error_subcode: e.subcode } }, { status: 400 });

async function standIn(input: unknown, init?: RequestInit): Promise<Response> {
  const url = new URL(String(input));
  assert.equal(url.hostname, "graph.facebook.com", `nothing but Facebook is asked: ${url.href}`);
  assert.equal(new Headers(init?.headers).get("authorization"), "Bearer page-token", "the Page's own token, in the header");
  assert.ok(!url.search.includes("page-token"), "the token is never in the address");
  const method = init?.method ?? "GET";
  const path = url.pathname.replace(/^\/v\d+\.\d+\//, "");
  if (path === "debug_token") return insta.scopes ? Response.json({ data: { scopes: insta.scopes } }) : refuse({ code: 100 });
  insta.asked.push(path + url.search);
  if (method === "GET" && insta.error) return refuse(insta.error);
  if (path === IG) return Response.json({ id: IG, followers_count: 12400, media_count: 48 });
  if (path === `${IG}/media`) return Response.json({ data: insta.posts, paging: { cursors: { after: "CURSOR" }, ...(insta.next ? { next: "https://graph.facebook.com/next" } : {}) } });
  const [id, edge] = path.split("/");
  const m = insta.posts.find((p) => p.id === id);
  if (!m) return refuse({ code: 100, subcode: 33 });
  if (edge === "insights") {
    if (insta.insightsRefused) return refuse({ code: 10, message: "(#10) Application does not have permission for this action" });
    if (insta.noInsights.includes(id!)) return refuse({ code: 100, subcode: 2108006 });
    const n: Record<string, number> = { views: 18200, reach: 14900, saved: 97, ig_reels_avg_watch_time: 17400 };
    return Response.json({ data: url.searchParams.get("metric")!.split(",").map((name) => ({ name, period: "lifetime", values: [{ value: n[name] }] })) });
  }
  if (method === "GET") return Response.json(m);
  if (insta.writeError) return refuse(insta.writeError);
  insta.writes.push(`${method} ${id} ${init?.body instanceof URLSearchParams ? init.body.toString() : ""}`.trim());
  if (insta.loseAnswer) throw new Error("network");
  return Response.json({ success: true });
}

let app: FastifyInstance;
const cookies: Record<string, string> = {};
async function call(who: string | null, method: string, url: string, body?: object) {
  const r = await app.inject({ method: method as "GET", url, headers: who === "cron" ? { authorization: "Bearer cron" } : who ? { cookie: cookies[who]! } : {}, ...(body ? { payload: body } : {}) });
  return { status: r.statusCode, body: r.headers["content-type"]?.toString().includes("json") ? r.json() : null, text: r.body };
}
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
    await q("INSERT INTO users (id, email, name, role) VALUES ($1, $2, $3, 'contributor')", [id, `${name}@library.test`, name]);
    await q("INSERT INTO workspace_members (workspace_id, user_id, role, status, uploads_per_day, ai_per_day, accepted_at) VALUES ($1, $2, $3, 'active', 9, 9, now())", [w, id, role]);
    cookies[name] = `${COOKIE}=${await createSession(id, w)}`;
  }
  for (const [p, w] of [[PAGE, FIRST_WORKSPACE], [THEIRS, OTHER_WORKSPACE]] as const) await q("INSERT INTO pages (id, name, token_enc, workspace_id) VALUES ($1, 'Page', $2, $3)", [p, encryptSecret("page-token"), w]);
  await q("INSERT INTO user_pages (user_id, page_id) VALUES ($1, $2)", [HELPER, PAGE]);
  globalThis.fetch = standIn as typeof fetch;
  const { buildApp } = await import("../app.js");
  app = await buildApp();
  await app.ready();
});
const POSTS = `/api/pages/${PAGE}/instagram/posts`;
const list = (more = "", who = "owner") => call(who, "GET", POSTS + more);
beforeEach(async () => {
  insta = { posts: [media("1801"), media("1802", { media_type: "IMAGE", media_product_type: "FEED", media_url: "https://scontent.cdninstagram.com/p.jpg", thumbnail_url: undefined })], scopes: ALL, next: false, error: null, writeError: null, loseAnswer: false, noInsights: [], insightsRefused: false, asked: [], writes: [] };
  Object.assign(config.instagram, { on: true, workspaces: "all" });
  if (!TEST_DB) return;
  for (const t of ["instagram_posts", "instagram_accounts", "batches"]) await q(`DELETE FROM ${t}`);
  await q("INSERT INTO instagram_accounts (workspace_id, page_id, ig_id, username) VALUES ($1, $2, $3, 'skye.valencia')", [FIRST_WORKSPACE, PAGE, IG]);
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

/** A movie of this Page whose Reel is `mediaId`. */
async function sent(mediaId: string) {
  await q("INSERT INTO batches (id, title, page_id, workspace_id, format, status, fb_video_id, duration_sec) VALUES ('movie', 'A title', $1, $2, 'reel', 'published', '900', 41)", [PAGE, FIRST_WORKSPACE]);
  await q("INSERT INTO instagram_posts (workspace_id, account_ref, batch_id, caption, ai_generated, status, media_id, keep_until) SELECT $1, id, 'movie', '', true, 'done', $2, now() FROM instagram_accounts", [FIRST_WORKSPACE, mediaId]);
}

test("the list has every post with Instagram's numbers, and stores none of it", { skip }, async () => {
  await sent("1801");
  insta.next = true;
  insta.posts.push(media("1803", { media_type: "CAROUSEL_ALBUM", media_product_type: "FEED", media_url: "https://scontent.cdninstagram.com/c.jpg", thumbnail_url: undefined, is_comment_enabled: false, children: { data: [{ media_type: "VIDEO", media_url: "https://x.test/v.mp4", thumbnail_url: "https://scontent.cdninstagram.com/c1.jpg" }, { media_type: "IMAGE" }] } } as object));
  const { status, body } = await list();
  assert.equal(status, 200);
  assert.deepEqual(body.account, { username: "skye.valencia", followers: 12400, posts: 48 });
  assert.deepEqual([body.reconnect, body.next, body.rights], [false, "CURSOR", { numbers: true, comments: true, remove: true }]);
  assert.deepEqual(body.posts[0], { id: "1801", kind: "reel", caption: "Caption 1801", items: 1, createdAt: "2026-12-26T08:00:00.000Z", thumbnail: "https://scontent.cdninstagram.com/1801.jpg", playable: true, url: "https://www.instagram.com/reel/1801/", views: 18200, likes: 12, comments: 3, commentsOn: true, durationSec: 41, facebook: { videoId: "900", batchId: "movie" } });
  assert.partialDeepStrictEqual(body.posts[1], { kind: "photo", thumbnail: "https://scontent.cdninstagram.com/p.jpg", playable: false, facebook: null, durationSec: null });
  assert.partialDeepStrictEqual(body.posts[2], { kind: "photo", items: 2, thumbnail: "https://scontent.cdninstagram.com/c1.jpg", commentsOn: false });
  await list("?cursor=CURSOR");
  assert.ok(insta.asked.some((a) => a.includes("after=CURSOR")));
});

test("what Instagram leaves out is a gap, not a failure", { skip }, async () => {
  insta.noInsights = ["1801"];
  Object.assign(insta.posts[0]!, { media_url: undefined, like_count: undefined, caption: undefined });
  const { body } = await list();
  assert.partialDeepStrictEqual(body.posts[0], { views: null, likes: null, caption: "", playable: false });
  assert.equal(body.posts[1].views, 18200, "one post without numbers doesn't take the others'");
  assert.equal((await list("/1801/play")).status, 404);
  assert.equal((await list("/1802/play")).status, 404, "a photo has nothing to play");
});

test("without the insights permission the list still works, and no numbers are asked for", { skip }, async () => {
  insta.scopes = [];
  const { body } = await list();
  assert.deepEqual([body.rights, body.posts.length, body.posts[0].views], [{ numbers: false, comments: false, remove: false }, 2, null]);
  assert.ok(!insta.asked.some((a) => a.includes("insights")));
  insta.scopes = null; // Facebook won't say: tried, and the refusal tells
  insta.insightsRefused = true;
  assert.deepEqual((await list()).body.rights, { numbers: false, comments: true, remove: true });
  assert.partialDeepStrictEqual((await list("/1801")).body, { likes: 12, views: null, rights: { numbers: false, comments: true, remove: true } });
});

test("a post has its own numbers, read when it is opened", { skip }, async () => {
  assert.partialDeepStrictEqual((await list("/1801")).body, { id: "1801", views: 18200, reached: 14900, saves: 97, averageWatchSec: 17, likes: 12, comments: 3 });
  assert.partialDeepStrictEqual((await list("/1802")).body, { averageWatchSec: null, reached: 14900 });
  assert.ok(!insta.asked.some((a) => a.startsWith("1802/insights") && a.includes("watch")), "a photo has no watch time to ask for");
  assert.deepEqual((await list("/1801/play")).body, { url: "https://scontent.cdninstagram.com/1801.mp4" });
});

test("comments on and off, and deleting, reach Instagram once and leave Facebook alone", { skip }, async () => {
  await sent("1801");
  assert.deepEqual((await call("owner", "PUT", `${POSTS}/1801/comments`, { on: false })).body, { commentsOn: false });
  assert.deepEqual((await call("owner", "DELETE", `${POSTS}/1801`)).body, { ok: true });
  assert.deepEqual(insta.writes, ["POST 1801 comment_enabled=false", "DELETE 1801"]);
  assert.equal(await one("SELECT 1 FROM instagram_posts"), null, "the video no longer says it is on Instagram");
  assert.partialDeepStrictEqual(await one("SELECT status, fb_video_id FROM batches"), { status: "published", fb_video_id: "900" });
});

test("a refusal says why and changes nothing here", { skip }, async () => {
  await sent("1801");
  const remove = async () => { const r = await call("owner", "DELETE", `${POSTS}/1801`); return [r.status, r.body.error] as const; };
  insta.writeError = { code: 10 };
  assert.match((await remove())[1], /instagram_manage_contents/);
  assert.match((await call("owner", "PUT", `${POSTS}/1801/comments`, { on: false })).body.error, /instagram_manage_comments/);
  insta.writeError = { code: 100, subcode: 2207073 };
  assert.match((await remove())[1], /Delete it in Instagram/);
  insta.writeError = null;
  insta.loseAnswer = true;
  assert.match((await remove())[1], /may have been done/);
  assert.ok(await one("SELECT 1 FROM instagram_posts"));
});

test("another account's post is never read or changed", { skip }, async () => {
  insta.posts.push(media("1900", { owner: { id: "17841400000000999" } }), media("1901", { owner: undefined, username: "someone.else" }));
  for (const id of ["1900", "1901", "1999"]) {
    assert.equal((await list(`/${id}`)).status, 404);
    assert.equal((await call("owner", "PUT", `${POSTS}/${id}/comments`, { on: false })).status, 404);
    assert.equal((await call("owner", "DELETE", `${POSTS}/${id}`)).status, 404);
  }
  assert.deepEqual(insta.writes, []);
});

test("only the super admin of the Page's workspace", { skip }, async () => {
  for (const [who, status] of [["helper", 403], ["stranger", 404], [null, 401]] as const) {
    assert.equal((await call(who, "GET", POSTS)).status, status);
    assert.equal((await call(who, "PUT", `${POSTS}/1801/comments`, { on: false })).status, status);
    assert.equal((await call(who, "DELETE", `${POSTS}/1801`)).status, status);
  }
  assert.deepEqual([insta.asked, insta.writes], [[], []]);
});

test("a lost token asks for a reconnect; a limit or an outage is only an error; off shows nothing", { skip }, async () => {
  insta.error = { code: 190 };
  assert.partialDeepStrictEqual((await list()).body, { reconnect: true, posts: [], account: { username: "skye.valencia" } });
  insta.error = { code: 4 };
  assert.equal((await list()).status, 503);
  insta.error = { code: 1 };
  assert.equal((await list()).status, 502);
  insta.asked = [];
  await q("UPDATE instagram_accounts SET lost_at = now()");
  assert.equal((await list()).body.reconnect, true);
  Object.assign(config.instagram, { workspaces: [] });
  assert.equal((await list()).body.account, null);
  assert.equal((await call("owner", "DELETE", `${POSTS}/1801`)).status, 409);
  assert.deepEqual(insta.asked, [], "nothing is asked of Instagram");
});

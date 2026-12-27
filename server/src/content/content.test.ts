import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import pg from "pg";
import { dropTestDatabase } from "../testDatabase.js";

/**
 * One list for Facebook, YouTube and Instagram: storing what a platform lists, tying copies together, marking what is
 * gone, and what a disconnect removes. Against a stand-in Facebook. Nothing leaves this computer: any other address
 * fails the test. Needs TEST_DATABASE_URL (a throwaway local Postgres).
 */
const TEST_DB = process.env.TEST_DATABASE_URL;
if (TEST_DB && !/@?(localhost|127\.0\.0\.1)[:/]/.test(TEST_DB)) throw new Error("TEST_DATABASE_URL must be on this computer.");
const NAME = `content_items_test_${process.pid}`;
const own = new URL(TEST_DB ?? "postgres://nobody@127.0.0.1:1/none");
own.pathname = `/${NAME}`;
Object.assign(process.env, {
  VERCEL: "",
  DATABASE_URL: own.href,
  TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString("base64"),
  CRON_SECRET: "cron",
  AI_GATEWAY_API_KEY: "test",
  APP_URL: "https://app.test",
  CONTENT_SYNC: "on",
});
const skip = !TEST_DB && "needs TEST_DATABASE_URL";
const db = await import("../db.js");
const { q, one } = db;
const { config } = await import("../config.js");
const { encryptSecret } = await import("../security.js");
const { FIRST_WORKSPACE } = await import("../migrations/workspaces.js");
const { inWorkspace } = await import("../workspace.js");
const { storeRead } = await import("./items.js");
const { runContentSync, syncContent } = await import("./sync.js");
const { buildApp } = await import("../app.js");
type SeenCopy = import("./items.js").SeenCopy;
type Platform = import("./items.js").Platform;

const OTHER_WORKSPACE = "bbbbbbbb-0000-4000-8000-000000000001";
const [PAGE, THEIRS] = ["7100000001", "7200000001"];
let channel = "";
let account = "";

// ---- The stand-in Facebook ----
let facebook: { reels: object[]; videos: object[]; moreReels: boolean; asked: string[] };
const realFetch = globalThis.fetch;
async function standIn(input: unknown, init?: RequestInit): Promise<Response> {
  const url = new URL(String(input));
  assert.equal(url.hostname, "graph.facebook.com", `nothing but Facebook is asked: ${url.href}`);
  assert.equal(new Headers(init?.headers).get("authorization"), "Bearer page-token", "the Page's own token, in the header");
  const path = url.pathname.replace(/^\/v\d+\.\d+\//, "");
  facebook.asked.push(path);
  if (path === `${PAGE}/video_reels`) return Response.json({ data: facebook.reels, paging: { cursors: { after: "MORE" }, ...(facebook.moreReels ? { next: "https://graph.facebook.com/next" } : {}) } });
  if (path === `${PAGE}/videos`) return Response.json({ data: facebook.videos });
  return Response.json({ error: { message: "no", code: 100 } }, { status: 400 });
}

const seen = (externalId: string, more: Partial<SeenCopy> = {}): SeenCopy => ({ externalId, kind: "reel", title: `Title ${externalId}`, permalink: null, thumbnail: null, durationSec: 41, publishedAt: "2026-12-26T08:00:00.000Z", views: 10, likes: 2, comments: 1, batchId: null, fbVideoId: null, ...more });
const store = (platform: Platform, copies: SeenCopy[], complete = true, page = PAGE, ws = FIRST_WORKSPACE) =>
  inWorkspace(ws, () => storeRead(page, { platform, ref: platform === "youtube" ? channel : platform === "instagram" ? account : null, copies, complete }));
const itemOf = async (platform: Platform, id: string) => (await one<{ item_id: string }>("SELECT item_id FROM content_copies WHERE platform = $1 AND external_id = $2", [platform, id]))?.item_id ?? null;
const count = async (table: string) => Number((await one<{ n: string }>(`SELECT count(*) AS n FROM ${table}`))!.n);

before(async () => {
  if (skip) return;
  const admin = new pg.Client({ connectionString: TEST_DB });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${NAME}`);
  await admin.end();
  await db.ready();
  await q("INSERT INTO workspaces (id, name) VALUES ($1, 'Other')", [OTHER_WORKSPACE]);
  for (const [p, w] of [[PAGE, FIRST_WORKSPACE], [THEIRS, OTHER_WORKSPACE]] as const) await q("INSERT INTO pages (id, name, token_enc, workspace_id) VALUES ($1, 'Page', $2, $3)", [p, encryptSecret("page-token"), w]);
  await q("INSERT INTO batches (id, title, page_id, workspace_id, format, status, fb_video_id) VALUES ('movie', 'A title', $1, $2, 'reel', 'published', '900')", [PAGE, FIRST_WORKSPACE]);
  await q("INSERT INTO batches (id, title, page_id, workspace_id, format, status, fb_video_id) VALUES ('theirs', 'Not ours', $1, $2, 'reel', 'published', '950')", [THEIRS, OTHER_WORKSPACE]);
  globalThis.fetch = standIn as typeof fetch;
});
after(async () => {
  if (skip) return;
  globalThis.fetch = realFetch;
  await db.pool.end();
  const admin = new pg.Client({ connectionString: TEST_DB });
  await admin.connect();
  await dropTestDatabase(admin, NAME);
  await admin.end();
});
beforeEach(async () => {
  if (skip) return;
  config.contentSync = true;
  facebook = { reels: [], videos: [], moreReels: false, asked: [] };
  await q("DELETE FROM content_items");
  await q("DELETE FROM content_sync");
  await q("DELETE FROM youtube_channels");
  await q("DELETE FROM instagram_accounts");
  channel = (await one<{ id: string }>("INSERT INTO youtube_channels (workspace_id, page_id, channel_id, title) VALUES ($1, $2, 'UC1', 'Channel') RETURNING id", [FIRST_WORKSPACE, PAGE]))!.id;
  account = (await one<{ id: string }>("INSERT INTO instagram_accounts (workspace_id, page_id, ig_id, username) VALUES ($1, $2, '1784', 'skye') RETURNING id", [FIRST_WORKSPACE, PAGE]))!.id;
});

test("a video on all three platforms is one item, tied to its movie", { skip }, async () => {
  assert.deepEqual(await store("facebook", [seen("900", { fbVideoId: "900" })]), { seen: 1, added: 1, gone: 0 });
  await store("youtube", [seen("yt1", { kind: "short", fbVideoId: "900", batchId: "movie" })]);
  await store("instagram", [seen("ig1", { batchId: "movie" })]);
  const item = await itemOf("facebook", "900");
  assert.ok(item);
  assert.equal(await itemOf("youtube", "yt1"), item);
  assert.equal(await itemOf("instagram", "ig1"), item);
  assert.equal(await count("content_items"), 1);
  assert.deepEqual(await one("SELECT batch_id, fb_video_id, kind FROM content_items"), { batch_id: "movie", fb_video_id: "900", kind: "video" });
});

test("the order the platforms are read in makes no difference", { skip }, async () => {
  await store("instagram", [seen("ig1", { fbVideoId: "901" })]); // sent from a Facebook video that has no movie here
  await store("youtube", [seen("yt1", { fbVideoId: "901" })]);
  await store("facebook", [seen("901", { fbVideoId: "901" })]);
  assert.equal(await count("content_items"), 1);
  assert.equal(await count("content_copies"), 3);
});

test("the same title is not a link: unlinked copies stay apart", { skip }, async () => {
  await store("facebook", [seen("902", { fbVideoId: "902", title: "Same" })]);
  await store("youtube", [seen("yt2", { title: "Same" })]);
  assert.notEqual(await itemOf("youtube", "yt2"), await itemOf("facebook", "902"));
  assert.equal(await count("content_items"), 2);
});

test("a copy that is linked later joins the other item, and its own is removed", { skip }, async () => {
  await store("facebook", [seen("903", { fbVideoId: "903" })]);
  await store("youtube", [seen("yt3")]);
  assert.equal(await count("content_items"), 2);
  await store("youtube", [seen("yt3", { fbVideoId: "903" })]);
  assert.equal(await itemOf("youtube", "yt3"), await itemOf("facebook", "903"));
  assert.equal(await count("content_items"), 1);
});

test("a copy is marked gone only when the whole list was read, and comes back when seen again", { skip }, async () => {
  await store("youtube", [seen("a"), seen("b")]);
  assert.equal((await store("youtube", [seen("a")], false)).gone, 0, "a list cut short says nothing about the rest");
  assert.equal((await store("youtube", [seen("a")])).gone, 1);
  assert.ok((await one<{ gone_at: Date | null }>("SELECT gone_at FROM content_copies WHERE external_id = 'b'"))!.gone_at);
  assert.equal((await store("youtube", [seen("a"), seen("b")])).gone, 0);
  assert.equal((await one<{ gone_at: Date | null }>("SELECT gone_at FROM content_copies WHERE external_id = 'b'"))!.gone_at, null);
});

test("a number the platform leaves out keeps the one stored before", { skip }, async () => {
  await store("instagram", [seen("ig5", { views: 120 })]);
  await store("instagram", [seen("ig5", { views: null, likes: 9 })]);
  assert.deepEqual(await one("SELECT views::int, likes::int FROM content_copies WHERE external_id = 'ig5'"), { views: 120, likes: 9 });
});

test("the same id twice in one read is stored once", { skip }, async () => {
  assert.deepEqual(await store("facebook", [seen("904", { fbVideoId: "904" }), seen("904", { fbVideoId: "904", kind: "video" })]), { seen: 1, added: 1, gone: 0 });
  assert.equal((await one<{ kind: string }>("SELECT kind FROM content_copies WHERE external_id = '904'"))!.kind, "reel");
});

test("another workspace's movie is never tied in", { skip }, async () => {
  await store("youtube", [seen("yt6", { batchId: "theirs" })]);
  assert.equal((await one<{ batch_id: string | null }>("SELECT batch_id FROM content_items"))!.batch_id, null);
});

test("disconnecting a channel or an account removes what was stored about its videos and posts", { skip }, async () => {
  await store("facebook", [seen("900", { fbVideoId: "900" })]);
  await store("youtube", [seen("yt1", { fbVideoId: "900" }), seen("only-youtube")]);
  await store("instagram", [seen("ig1", { fbVideoId: "900" })]);
  await q("DELETE FROM youtube_channels WHERE id = $1", [channel]);
  await q("DELETE FROM instagram_accounts WHERE id = $1", [account]);
  assert.deepEqual((await q<{ platform: string }>("SELECT platform FROM content_copies")).map((r) => r.platform), ["facebook"]);
  // The item that only YouTube had goes with the next read.
  await store("facebook", [seen("900", { fbVideoId: "900" })]);
  assert.equal(await count("content_items"), 1);
});

test("a Page's sync reads Facebook's Reels and videos once each, and leaves platforms that aren't open alone", { skip }, async () => {
  const video = (id: string) => ({ id, title: `Video ${id}`, created_time: "2026-12-26T08:00:00+0000", length: 52, permalink_url: `/reel/${id}/` });
  facebook.reels = [video("900"), video("905")];
  facebook.videos = [video("905"), video("906")]; // 905 is in both lists
  await q("INSERT INTO posts (id, page_id, format, published_at, views, synced_at) VALUES ('900', $1, 'reel', now(), 611, now())", [PAGE]);
  const r = await inWorkspace(FIRST_WORKSPACE, () => syncContent(PAGE));
  assert.deepEqual(r.facebook, { seen: 3, added: 3, gone: 0, complete: true });
  assert.deepEqual(r.youtube, { skipped: true }, "YouTube is off in this test");
  assert.deepEqual(r.instagram, { skipped: true });
  assert.deepEqual(await one("SELECT kind, views::int, permalink, duration_sec::int FROM content_copies WHERE external_id = '900'"), { kind: "reel", views: 611, permalink: "https://www.facebook.com/reel/900/", duration_sec: 52 });
  assert.equal((await one<{ batch_id: string }>("SELECT i.batch_id FROM content_items i JOIN content_copies c ON c.item_id = i.id WHERE c.external_id = '900'"))!.batch_id, "movie");
  await q("DELETE FROM posts WHERE id = '900'");
});

test("a list longer than one round reads is stored as far as read, with nothing marked gone", { skip }, async () => {
  await store("facebook", [seen("old", { fbVideoId: "old" })]);
  facebook.reels = [{ id: "900" }];
  facebook.moreReels = true;
  const r = await inWorkspace(FIRST_WORKSPACE, () => syncContent(PAGE));
  assert.deepEqual(r.facebook, { seen: 1, added: 1, gone: 0, complete: false });
  assert.equal((await one<{ gone_at: Date | null }>("SELECT gone_at FROM content_copies WHERE external_id = 'old'"))!.gone_at, null);
});

test("the scheduled round does nothing while the switch is off, and takes each Page once an hour", { skip }, async () => {
  config.contentSync = false;
  assert.deepEqual(await runContentSync(), { on: false, pages: 0, failed: 0 });
  assert.equal(facebook.asked.length, 0);
  config.contentSync = true;
  const first = await runContentSync();
  assert.equal(first.pages, 2, "both workspaces' Pages");
  assert.equal(first.failed, 1, "the other Page has no stand-in videos, which is a failed read, not a crash");
  assert.deepEqual(await runContentSync(), { on: true, pages: 0, failed: 0 });
  assert.equal(await count("content_sync"), 2);
});

test("the scheduled address needs the job's secret", { skip }, async () => {
  const app = await buildApp();
  try {
    assert.equal((await app.inject({ method: "GET", url: "/api/cron/content" })).statusCode, 401);
    assert.equal((await app.inject({ method: "GET", url: "/api/cron/content", headers: { authorization: "Bearer wrong" } })).statusCode, 401);
    config.contentSync = false;
    const ok = await app.inject({ method: "GET", url: "/api/cron/content", headers: { authorization: "Bearer cron" } });
    assert.equal(ok.statusCode, 200);
    assert.deepEqual(ok.json(), { on: false, pages: 0, failed: 0 });
  } finally {
    await app.close();
  }
});

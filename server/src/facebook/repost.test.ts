import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import type { FastifyInstance } from "fastify";
import pg from "pg";
import { dropTestDatabase } from "../testDatabase.js";

/**
 * "Repost": a video on the Page becomes a new movie with the same file. Against a stand-in Facebook and stand-in
 * storage; nothing leaves this computer, and any other address fails the test. Needs TEST_DATABASE_URL.
 */
const TEST_DB = process.env.TEST_DATABASE_URL;
if (TEST_DB && !/@?(localhost|127\.0\.0\.1)[:/]/.test(TEST_DB)) throw new Error("TEST_DATABASE_URL must be on this computer.");
const NAME = `repost_test_${process.pid}`;
const own = new URL(TEST_DB ?? "postgres://nobody@127.0.0.1:1/none");
own.pathname = `/${NAME}`;
Object.assign(process.env, {
  VERCEL: "",
  DATABASE_URL: own.href,
  TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString("base64"),
  CRON_SECRET: "cron",
  APP_URL: "https://app.test",
  R2_ENDPOINT: "http://storage.test",
  R2_ACCESS_KEY_ID: "k",
  R2_SECRET_ACCESS_KEY: "s",
  R2_BUCKET: "b",
});
const skip = !TEST_DB && "needs TEST_DATABASE_URL";
const db = await import("../db.js");
const { q, one } = db;
const { FIRST_WORKSPACE } = await import("../migrations/workspaces.js");

const OTHER_WORKSPACE = "bbbbbbbb-0000-4000-8000-000000000001";
const [OWNER, HELPER, STRANGER] = [1, 2, 3].map((n) => `aaaaaaaa-0000-4000-8000-00000000000${n}`) as [string, string, string];
const [PAGE, THEIRS] = ["7100000001", "7200000001"];
const VIDEO = "9100000001";
const NO_FILE = "9100000002"; // Facebook gives no file for this one
const FILE = Buffer.from("facebook's copy of the video, as bytes");
const ORIGINAL = Buffer.from("the original the person uploaded");
const COVER = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 0xff, 0xd9]);

let fb: { length: number; from: string; preferred: boolean; writes: string[] };
let stored: Map<string, { bytes: Buffer; type: string }>;
let storageDown = false;
const realFetch = globalThis.fetch;

async function standIn(input: unknown, init?: RequestInit): Promise<Response> {
  const req = input instanceof Request ? input : null;
  const url = new URL(req ? req.url : String(input));
  const method = req?.method ?? init?.method ?? "GET";
  const headers = req?.headers ?? new Headers(init?.headers);
  if (url.hostname === "storage.test") {
    const key = decodeURIComponent(url.pathname.replace(/^\/b\//, ""));
    if (method === "PUT") {
      if (storageDown) return new Response("<Error><Code>AccessDenied</Code></Error>", { status: 403 }); // not a 5xx: the storage client would try those again for a while
      stored.set(key, { bytes: Buffer.from(req ? await req.arrayBuffer() : await new Response(init!.body).arrayBuffer()), type: headers.get("content-type") ?? "" });
      return new Response("", { status: 200 });
    }
    if (method === "DELETE") return stored.delete(key), new Response(null, { status: 204 });
    const f = stored.get(key);
    if (!f) return new Response("", { status: 404 });
    if (method === "HEAD") return new Response(null, { headers: { "content-length": String(f.bytes.length), "content-type": f.type } });
    const m = /^bytes=(\d+)-(\d+)$/.exec(headers.get("range") ?? "");
    const part = m ? f.bytes.subarray(Number(m[1]), Number(m[2]) + 1) : f.bytes;
    return new Response(new Uint8Array(part), { status: m ? 206 : 200, headers: { "content-type": f.type } });
  }
  if (url.hostname === "video.fbcdn.net") {
    const m = /^bytes=(\d+)-(\d+)$/.exec(headers.get("range") ?? "")!;
    const to = Math.min(Number(m[2]), FILE.length - 1);
    return new Response(new Uint8Array(FILE.subarray(Number(m[1]), to + 1)), { status: 206, headers: { "content-type": "video/mp4", "content-range": `bytes ${m[1]}-${to}/${FILE.length}` } });
  }
  if (url.hostname === "scontent.fbcdn.net") return new Response(new Uint8Array(COVER), { headers: { "content-type": "image/jpeg" } });
  assert.equal(url.hostname, "graph.facebook.com", `nothing else is asked: ${url.href}`);
  const path = url.pathname.replace(/^\/v\d+\.\d+\//, "");
  if (method !== "GET") {
    fb.writes.push(`${method} ${path}`);
    return Response.json({ success: true });
  }
  if (path === `${VIDEO}/thumbnails`) return Response.json({ data: [{ id: "t1", uri: "https://scontent.fbcdn.net/frame.jpg", is_preferred: fb.preferred }] });
  if (path === NO_FILE) return Response.json({ id: NO_FILE, description: "No file", length: 42, from: { id: PAGE } });
  if (path === VIDEO) return Response.json({ id: VIDEO, title: "First", description: "First caption", length: fb.length, from: { id: fb.from }, source: "https://video.fbcdn.net/v.mp4" });
  return Response.json({ error: { message: "no", code: 100, error_subcode: 33 } }, { status: 400 });
}

let app: FastifyInstance;
const cookies: Record<string, string> = {};
async function call(who: string, url: string, body?: object) {
  const r = await app.inject({ method: "POST", url, headers: { cookie: cookies[who]! }, payload: body ?? {} });
  return { status: r.statusCode, body: r.headers["content-type"]?.toString().includes("json") ? r.json() : null };
}
const ASK = { kind: "reel", title: "Second time", caption: "Second caption" };
const repost = (who = "owner", page = PAGE, body: object = ASK) => call(who, `/api/pages/${page}/videos/${VIDEO}/repost?path=x`, body);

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
    await q("INSERT INTO users (id, email, name, role) VALUES ($1, $2, $3, 'contributor')", [id, `${name}@repost.test`, name]);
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
beforeEach(async () => {
  fb = { length: 42, from: PAGE, preferred: true, writes: [] };
  stored = new Map();
  storageDown = false;
  if (TEST_DB) await q("DELETE FROM batches");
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
const movies = () => q<{ id: string; status: string; video_path: string | null }>("SELECT id, status, video_path FROM batches ORDER BY created_at");

test("only the super admin of the Page's workspace can repost", { skip }, async () => {
  assert.equal((await repost("helper")).status, 403);
  assert.equal((await repost("stranger")).status, 404);
  assert.equal((await repost("stranger", THEIRS)).status, 404, "the video belongs to another Page");
  assert.equal((await movies()).length, 0);
  assert.equal(stored.size, 0);
});

test("Facebook's copy becomes a new movie, ready to post, and nothing is posted yet", { skip }, async () => {
  const r = await repost();
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const b = r.body.batch;
  assert.deepEqual([b.title, b.caption, b.format, b.pageId, b.status, b.videoBytes, b.durationSec], ["Second time", "Second caption", "reel", PAGE, "in_progress", FILE.length, 42]);
  assert.deepEqual(b.hashtags, []);
  const row = await one<{ video_path: string; thumb_path: string }>("SELECT video_path, thumb_path FROM batches WHERE id = $1", [b.id]);
  assert.deepEqual(stored.get(row!.video_path), { bytes: FILE, type: "video/mp4" });
  assert.deepEqual(stored.get(row!.thumb_path), { bytes: COVER, type: "image/jpeg" }, "the cover Facebook shows comes along");
  assert.deepEqual(fb.writes, [], "copying posts nothing on Facebook");
});

test("a Reel longer than 90 seconds is reposted all the same, as a regular video upload", { skip }, async () => {
  fb.length = 98;
  const r = await repost();
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual([r.body.batch.format, r.body.batch.durationSec, r.body.batch.videoBytes], ["video", 98, FILE.length], "Facebook's Reels upload stops at 90 seconds; a video upload doesn't");
});

test("the kept original is used before Facebook's copy, with the movie's own shape", { skip }, async () => {
  stored.set("batches/first/original.mp4", { bytes: ORIGINAL, type: "video/mp4" });
  await q(
    "INSERT INTO batches (id, title, format, duration_sec, width, height, uploaded_by, workspace_id, page_id, fb_video_id, status, video_path, video_bytes) VALUES ('first', 'First', 'video', 300, 1920, 1080, $1, $2, $3, $4, 'published', 'batches/first/original.mp4', $5)",
    [OWNER, FIRST_WORKSPACE, PAGE, VIDEO, ORIGINAL.length],
  );
  const r = await repost();
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const b = r.body.batch;
  assert.deepEqual([b.format, b.durationSec, b.width, b.height, b.videoBytes], ["video", 300, 1920, 1080, ORIGINAL.length], "the first movie says what it is, not the request");
  const row = await one<{ video_path: string }>("SELECT video_path FROM batches WHERE id = $1", [b.id]);
  assert.notEqual(row!.video_path, "batches/first/original.mp4", "its own copy: the first movie's file is deleted on its own schedule");
  assert.deepEqual(stored.get(row!.video_path)!.bytes, ORIGINAL);
});

test("a video that isn't live yet, or has no file, leaves no movie behind", { skip }, async () => {
  const r = await call("owner", `/api/pages/${PAGE}/videos/${NO_FILE}/repost?path=x`, ASK);
  assert.equal(r.status, 409);
  assert.match(r.body.error, /doesn't offer this video's file/);
  fb.from = "7999999999";
  assert.equal((await repost()).status, 404, "another Page's video");
  fb.from = PAGE;
  await q("INSERT INTO batches (id, title, format, uploaded_by, workspace_id, page_id, fb_video_id, status) VALUES ('waiting', 'Waiting', 'reel', $1, $2, $3, $4, 'scheduled')", [OWNER, FIRST_WORKSPACE, PAGE, VIDEO]);
  assert.equal((await repost()).status, 409, "scheduled, not live");
  assert.deepEqual((await movies()).map((m) => m.id), ["waiting"]);
  assert.equal(stored.size, 0);
});

test("when storage fails, the half-made movie is removed", { skip }, async () => {
  storageDown = true;
  assert.equal((await repost()).status, 502);
  assert.equal((await movies()).length, 0);
  assert.equal(stored.size, 0);
});

test("the request is checked", { skip }, async () => {
  for (const body of [{}, { ...ASK, caption: " " }, { ...ASK, title: "" }, { ...ASK, kind: "photo" }, { ...ASK, extra: 1 }]) assert.equal((await repost("owner", PAGE, body)).status, 400, JSON.stringify(body));
  assert.equal((await call("owner", `/api/pages/${PAGE}/videos/abc/repost?path=x`, ASK)).status, 400);
});

// ---- A movie Facebook no longer has ----
const again = (id: string, who = "owner") => call(who, `/api/batches/${id}/repost?path=x`);
const old = (id: string, status: string, more: { video?: boolean; thumb?: boolean; fb?: string } = {}) =>
  q(
    "INSERT INTO batches (id, title, format, duration_sec, width, height, uploaded_by, workspace_id, page_id, fb_video_id, status, caption, hashtags, description, video_path, video_name, video_bytes, thumb_path, thumb_name) VALUES ($1, 'Old title', 'reel', 42, 1080, 1920, $2, $3, $4, $5, $6, 'Old caption', $7, 'About it', $8, $9, $10, $11, $12)",
    [id, OWNER, FIRST_WORKSPACE, PAGE, more.fb ?? "9100000009", status, JSON.stringify(["#old"]), more.video ? `batches/${id}/v.mp4` : null, more.video ? "v.mp4" : null, more.video ? ORIGINAL.length : null, more.thumb ? `batches/${id}/t.jpg` : null, more.thumb ? "t.jpg" : null],
  );

test("a removed movie starts again with its words and thumbnail, and waits for its file", { skip }, async () => {
  await old("gone", "removed", { thumb: true });
  stored.set("batches/gone/t.jpg", { bytes: COVER, type: "image/jpeg" });
  assert.equal((await again("gone", "helper")).status, 403);
  assert.equal((await again("gone", "stranger")).status, 404);
  const r = await again("gone");
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const b = r.body.batch;
  assert.notEqual(b.id, "gone");
  assert.deepEqual([b.title, b.caption, b.description, b.format, b.pageId, b.status, b.fbVideoId, b.videoBytes, b.durationSec], ["Old title", "Old caption", "About it", "reel", PAGE, "in_progress", null, null, null]);
  assert.deepEqual(b.hashtags, ["#old"]);
  const row = await one<{ video_path: string | null; thumb_path: string }>("SELECT video_path, thumb_path FROM batches WHERE id = $1", [b.id]);
  assert.equal(row!.video_path, null, "its video was deleted once Facebook had it: the person chooses the file again");
  assert.notEqual(row!.thumb_path, "batches/gone/t.jpg");
  assert.deepEqual(stored.get(row!.thumb_path), { bytes: COVER, type: "image/jpeg" });
  assert.equal((await one<{ status: string }>("SELECT status FROM batches WHERE id = 'gone'"))!.status, "removed", "the first movie stays as it is");
  assert.deepEqual(fb.writes, []);
});

test("a removed movie whose video is still stored takes it along", { skip }, async () => {
  await old("kept", "removed", { video: true });
  stored.set("batches/kept/v.mp4", { bytes: ORIGINAL, type: "video/mp4" });
  const b = (await again("kept")).body.batch;
  assert.deepEqual([b.videoBytes, b.durationSec, b.width, b.height, b.videoName], [ORIGINAL.length, 42, 1080, 1920, "v.mp4"]);
  const row = await one<{ video_path: string }>("SELECT video_path FROM batches WHERE id = $1", [b.id]);
  assert.notEqual(row!.video_path, "batches/kept/v.mp4");
  assert.deepEqual(stored.get(row!.video_path)!.bytes, ORIGINAL);
});

test("only a movie Facebook no longer has can start again this way", { skip }, async () => {
  await old("live", "published", { fb: VIDEO });
  const r = await again("live");
  assert.equal(r.status, 409);
  assert.match(r.body.error, /still has this video/);
  await old("draft", "in_progress");
  assert.equal((await again("draft")).status, 409);
  await old("missing", "published"); // Facebook answers that 9100000009 doesn't exist; the daily sync hasn't marked it yet
  assert.equal((await again("missing")).status, 200);
  assert.equal((await again("nope")).status, 404);
  assert.equal((await movies()).length, 4);
});

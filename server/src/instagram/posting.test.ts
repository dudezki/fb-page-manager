import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import type { FastifyInstance } from "fastify";
import pg from "pg";
import { dropTestDatabase } from "../testDatabase.js";

/**
 * A movie's copy on Instagram, end to end against a stand-in Facebook, Instagram and storage. Nothing leaves this
 * computer: any other address fails the test. Needs TEST_DATABASE_URL (a throwaway local Postgres).
 */
const TEST_DB = process.env.TEST_DATABASE_URL;
if (TEST_DB && !/@?(localhost|127\.0\.0\.1)[:/]/.test(TEST_DB)) throw new Error("TEST_DATABASE_URL must be on this computer.");
const NAME = `instagram_posting_test_${process.pid}`;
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
  R2_ENDPOINT: "http://storage.test",
  R2_ACCESS_KEY_ID: "k",
  R2_SECRET_ACCESS_KEY: "s",
  R2_BUCKET: "b",
});
const skip = !TEST_DB && "needs TEST_DATABASE_URL";
const db = await import("../db.js");
const { q, one } = db;
const { config } = await import("../config.js");
const { FIRST_WORKSPACE } = await import("../migrations/workspaces.js");
const { waiting } = await import("./post.js");
const { releasePostedVideos } = await import("../facebook/publish.js");

const OTHER_WORKSPACE = "bbbbbbbb-0000-4000-8000-000000000001";
const [OWNER, HELPER, STRANGER] = [1, 2, 3].map((n) => `aaaaaaaa-0000-4000-8000-00000000000${n}`) as [string, string, string];
const [PAGE, THEIRS] = ["7100000001", "7200000001"];
const IG = "17841400000000001";
const VIDEO = Buffer.alloc(4096, 7);
const files = new Map<string, { bytes: Buffer; type: string }>();

// ---- The stand-in Facebook and Instagram ----
let meta: {
  /** Facebook's side of the post. */
  facebookPosts: string[]; facebookFails: boolean;
  quota: { used: number; total: number };
  /** Containers Instagram was asked to make, with what each was given. */
  containers: { id: string; params: URLSearchParams; bytes: number | null; state: string; status?: string }[];
  /** What the next container becomes once its file is in. */
  becomes: { state: string; status?: string };
  createError: { code: number; subcode?: number; message: string } | null;
  /** What the upload host answers instead of taking the file. */
  uploadFails: { status?: number; retriable?: boolean; type?: string; message: string; container?: string } | null;
  /** Runs while Instagram takes the file. */
  duringUpload: (() => Promise<void>) | null;
  published: string[];
  /** Instagram publishes, but the answer is lost. */
  loseAnswer: boolean;
  publishError: { code: number; subcode?: number; message: string } | null;
  tokenRefused: boolean;
  /** Videos deleted from Facebook. */
  gone: string[];
  noLink: boolean;
  /** Facebook's own copy of a video already there: its file, whose it is, how long it is, and its thumbnail. */
  video: { file: Buffer | null; owner: string; length: number; thumbnail: string | null };
};
const realFetch = globalThis.fetch;
const refuse = (e: { code: number; subcode?: number; message: string }) => Response.json({ error: { message: e.message, code: e.code, error_subcode: e.subcode } }, { status: 400 });

async function standIn(input: unknown, init?: RequestInit): Promise<Response> {
  const req = input instanceof Request ? input : null;
  const url = new URL(req ? req.url : String(input));
  const method = req?.method ?? init?.method ?? "GET";
  const headers = req?.headers ?? new Headers(init?.headers);
  if (url.hostname === "storage.test") {
    const key = decodeURIComponent(url.pathname.slice(3));
    const f = files.get(key);
    if (method === "DELETE") return files.delete(key), new Response(null, { status: 204 });
    if (!f) return new Response(null, { status: 404 });
    if (method === "HEAD") return new Response(null, { headers: { "content-length": String(f.bytes.length), "content-type": f.type } });
    return new Response(new Uint8Array(f.bytes), { headers: { "content-type": f.type } });
  }
  if (url.hostname === "video.fbcdn.net") {
    const file = meta.video.file;
    if (!file) return new Response(null, { status: 404 });
    const [, from, to] = /^bytes=(\d+)-(\d+)$/.exec(headers.get("range")!)!.map(Number) as [number, number, number];
    const part = file.subarray(from, to + 1);
    return new Response(new Uint8Array(part), { status: 206, headers: { "content-type": "video/mp4", "content-range": `bytes ${from}-${from + part.length - 1}/${file.length}` } });
  }
  if (url.hostname === "ai-gateway.vercel.sh" && url.pathname === "/v1/models")
    return Response.json({ data: [{ id: "test/writer", type: "language", tags: ["structured-output"], modalities: { input: ["text"], output: ["text"] } }] });
  if (url.hostname === "ai-gateway.vercel.sh") {
    ai.asked.push(JSON.parse(String(init!.body)).messages.at(-1).content);
    return Response.json({ id: "gen-1", usage: { prompt_tokens: 900, completion_tokens: 200, cost: 0.004 }, choices: [{ message: { content: JSON.stringify(ai.answer) } }] });
  }
  assert.ok(!url.search.includes("page-token"), "the token is never in the address");
  if (url.hostname === "rupload.facebook.com") {
    assert.equal(headers.get("authorization"), "OAuth page-token");
    const facebookReel = url.pathname === "/fb-reel";
    if (facebookReel) return Response.json({ success: true });
    const id = /^\/ig-api-upload\/v\d+\.\d+\/(\d+)$/.exec(url.pathname)?.[1];
    const c = meta.containers.find((x) => x.id === id);
    assert.ok(c, `an upload goes to a container Instagram made: ${url.pathname}`);
    assert.equal(headers.get("offset"), "0");
    if (meta.uploadFails?.container) c.status = meta.uploadFails.container;
    if (meta.uploadFails?.type === "ProcessingFailedError") Object.assign(c, meta.becomes);
    if (meta.uploadFails) return Response.json({ debug_info: { retriable: meta.uploadFails.retriable, type: meta.uploadFails.type ?? "SomeError", message: meta.uploadFails.message } }, { status: meta.uploadFails.status ?? 400 });
    c.bytes = (await new Response(init!.body as ArrayBuffer).arrayBuffer()).byteLength;
    await meta.duringUpload?.();
    assert.equal(headers.get("file_size"), String(c.bytes));
    Object.assign(c, meta.becomes);
    return Response.json({ success: true, message: "Upload successful." });
  }
  assert.equal(url.hostname, "graph.facebook.com", `nothing but Facebook is asked: ${url.href}`);
  assert.equal(headers.get("authorization"), "Bearer page-token", "the Page's own token, in the header");
  if (meta.tokenRefused) return refuse({ code: 190, message: "Error validating access token" });
  const path = url.pathname.replace(/^\/v\d+\.\d+\//, "");
  const body = init?.body instanceof URLSearchParams ? init.body : new URLSearchParams();
  // A video already on Facebook
  if (/^4\d{3}$/.test(path) || (path === "900" && url.searchParams.get("fields") !== "permalink_url")) {
    if (meta.gone.includes(path)) return refuse({ code: 100, subcode: 33, message: "Unsupported get request." });
    const v = meta.video;
    const fields = url.searchParams.get("fields") ?? "";
    if (method === "GET" && fields) return Response.json({ id: path, from: { id: v.owner }, length: v.length, permalink_url: "/reel/900", ...(v.file && fields.includes("source") ? { source: "https://video.fbcdn.net/v.mp4" } : {}), ...(v.thumbnail ? { thumbnails: { data: [{ uri: v.thumbnail, width: 1080, height: 1920, is_preferred: true }] } } : {}) });
  }
  // Facebook's own Reel
  if (path === `${PAGE}/video_reels`) {
    if (body.get("upload_phase") === "start") return Response.json({ video_id: "900", upload_url: "https://rupload.facebook.com/fb-reel" });
    if (meta.facebookFails) return refuse({ code: 1, message: "no" });
    meta.facebookPosts.push(body.get("video_state")!);
    return Response.json({ success: true });
  }
  if (path === "900" || path === "900/thumbnails") return method === "GET" ? Response.json({ permalink_url: "/reel/900" }) : Response.json({ success: true });
  // Instagram
  if (path === `${IG}/content_publishing_limit`) return Response.json({ data: [{ quota_usage: meta.quota.used, config: { quota_total: meta.quota.total } }] });
  if (path === `${IG}/media` && method === "POST") {
    if (meta.createError) return refuse(meta.createError);
    const id = String(5000 + meta.containers.length);
    meta.containers.push({ id, params: body, bytes: null, state: "IN_PROGRESS" });
    return Response.json({ id, uri: `https://rupload.facebook.com/ig-api-upload/v27.0/${id}` });
  }
  if (path === `${IG}/media_publish`) {
    if (meta.publishError) return refuse(meta.publishError);
    const c = meta.containers.find((x) => x.id === body.get("creation_id"));
    assert.equal(c?.state, "FINISHED", "only a prepared container is published");
    meta.published.push(c!.id);
    c!.state = "PUBLISHED";
    if (meta.loseAnswer) throw new Error("network");
    return Response.json({ id: `9${c!.id}` });
  }
  const c = meta.containers.find((x) => x.id === path);
  if (c) return Response.json({ id: c.id, status_code: c.state, status: c.status });
  if (/^9\d+$/.test(path)) return meta.noLink ? Response.json({ id: path }) : Response.json({ id: path, permalink: `https://www.instagram.com/reel/${path}/` });
  throw new Error(`the stand-in doesn't know ${method} ${path}`);
}

const ai = { asked: [] as string[], answer: {} as object };
let app: FastifyInstance;
const cookies: Record<string, string> = {};
async function call(who: string | null, method: string, url: string, body?: object) {
  const r = await app.inject({ method: method as "GET", url, headers: who === "cron" ? { authorization: "Bearer cron" } : who ? { cookie: cookies[who]! } : {}, ...(body ? { payload: body } : {}) });
  return { status: r.statusCode, body: r.headers["content-type"]?.toString().includes("json") ? r.json() : null, text: r.body };
}
let made = 0;
async function movie(o: { page?: string; workspace?: string; thumb?: string; seconds?: number; format?: string } = {}) {
  const id = `movie-${++made}`;
  files.set(`batches/${id}/v.mp4`, { bytes: VIDEO, type: "video/mp4" });
  if (o.thumb) files.set(`batches/${id}/t`, { bytes: Buffer.alloc(500, 1), type: o.thumb });
  await q("INSERT INTO batches (id, title, description, caption, hashtags, page_id, workspace_id, format, video_path, video_bytes, thumb_path, duration_sec) VALUES ($1, 'A title', '', 'A caption', '[\"#tag\"]', $2, $3, $8, $4, $5, $6, $7)", [
    id, o.page ?? PAGE, o.workspace ?? FIRST_WORKSPACE, `batches/${id}/v.mp4`, VIDEO.length, o.thumb ? `batches/${id}/t` : null, o.seconds ?? 41, o.format ?? "reel",
  ]);
  return id;
}
const ask = (o: object = {}) => ({ accountId: IG, caption: "On Instagram #film", aiGenerated: true, ...o });
const post = (id: string, instagram?: object | null, scheduledFor?: string, who = "owner") =>
  call(who, "POST", `/api/batches/${id}/publish`, { mode: scheduledFor ? "schedule" : "now", ...(scheduledFor ? { scheduledFor } : {}), ...(instagram === undefined ? {} : { instagram }) });
/** One pass of the job, with every wait between steps over. */
const cron = async () => {
  await q("UPDATE instagram_posts SET next_try_at = now() WHERE next_try_at < now() + interval '3 hours'");
  const r = await call("cron", "GET", "/api/cron/instagram");
  assert.equal(r.status, 200, r.text);
  return r.body as { rounds: number; expired: number };
};
const copy = async (id: string, who = "owner") => (await call(who, "GET", `/api/batches/${id}/instagram`)).body?.copy;
const row = (id: string) => one<Record<string, unknown>>("SELECT * FROM instagram_posts WHERE batch_id = $1", [id]);
const stored = (id: string) => files.has(`batches/${id}/v.mp4`);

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
    await q("INSERT INTO users (id, email, name, role) VALUES ($1, $2, $3, 'contributor')", [id, `${name}@posting.test`, name]);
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
  meta = { facebookPosts: [], facebookFails: false, quota: { used: 3, total: 100 }, containers: [], becomes: { state: "FINISHED" }, createError: null, uploadFails: null, duringUpload: null, published: [], loseAnswer: false, publishError: null, tokenRefused: false, gone: [], noLink: false, video: { file: VIDEO, owner: PAGE, length: 41, thumbnail: "https://scontent.fbcdn.net/now.jpg" } };
  Object.assign(config.instagram, { on: true, workspaces: "all" });
  waiting.on = false; // cron() below moves the clock instead
  files.clear();
  if (!TEST_DB) return;
  for (const t of ["instagram_captions", "instagram_posts", "instagram_files", "instagram_accounts", "thumbnail_changes", "batches", "login_attempts"]) await q(`DELETE FROM ${t}`);
  const { encryptSecret } = await import("../security.js");
  await q("UPDATE pages SET token_enc = $1", [encryptSecret("page-token")]);
  await q("INSERT INTO instagram_accounts (workspace_id, page_id, ig_id, username, name, connected_by) VALUES ($1, $2, $3, 'skye.valencia', 'Skye Valencia', $4)", [FIRST_WORKSPACE, PAGE, IG, OWNER]);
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

test("without a yes nothing goes to Instagram", { skip }, async () => {
  const id = await movie();
  assert.equal((await post(id)).status, 200);
  assert.equal(await copy(id), null);
  assert.equal((await cron()).rounds, 0);
  assert.equal(meta.containers.length, 0);
  await releasePostedVideos();
  assert.equal(stored(id), true, "the original waits 7 days for a later yes");
  await q("UPDATE batches SET submitted_at = now() - interval '8 days' WHERE id = $1", [id]);
  assert.equal(await releasePostedVideos(), 1);
  assert.equal(stored(id), false, "then nobody needs the file");
});

test("the original isn't kept for a movie Instagram can't take, a Page without an account, or where Instagram is off", { skip }, async () => {
  const long = await movie();
  await post(long);
  assert.equal(stored(long), true);
  await q("UPDATE batches SET duration_sec = 1320 WHERE id = $1", [long]);
  assert.equal(await releasePostedVideos(), 1);
  assert.equal(stored(long), false);
  const other = await movie();
  await post(other);
  assert.equal(stored(other), true);
  Object.assign(config.instagram, { workspaces: [OTHER_WORKSPACE] });
  assert.equal(await releasePostedVideos(), 1);
  assert.equal(stored(other), false);
  Object.assign(config.instagram, { workspaces: "all" });
  await q("DELETE FROM instagram_accounts");
  const none = await movie();
  await post(none);
  assert.equal(stored(none), false);
});

test("posted now: after Facebook, a container, the file, then published once, with the movie's cover", { skip }, async () => {
  const id = await movie({ thumb: "image/jpeg" });
  const r = await post(id, ask());
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(meta.facebookPosts, ["PUBLISHED"]);
  assert.equal(meta.containers.length, 0, "Instagram starts from the job, not from the request");
  assert.equal(stored(id), true, "the file stays for Instagram");
  assert.partialDeepStrictEqual(await copy(id), { status: "waiting", account: "skye.valencia", waitsFor: null, canStop: true });

  meta.becomes = { state: "IN_PROGRESS" };
  await cron();
  const c = meta.containers[0]!;
  assert.equal(c.params.get("media_type"), "REELS");
  assert.equal(c.params.get("upload_type"), "resumable");
  assert.equal(c.params.get("caption"), "On Instagram #film");
  assert.equal(c.params.get("is_ai_generated"), "true");
  assert.match(c.params.get("cover_url")!, /^http:\/\/storage\.test\/b\/batches\/movie-\d+\/t\?.*X-Amz-Signature=/, "the cover is a link to that one file, which expires");
  assert.equal(c.bytes, VIDEO.length);
  assert.equal((await copy(id)).status, "processing");
  await cron();
  assert.deepEqual(meta.published, [], "not published while Instagram is still preparing it");

  c.state = "FINISHED";
  await cron();
  assert.deepEqual(meta.published, [c.id]);
  assert.partialDeepStrictEqual(await copy(id), { status: "done", url: `https://www.instagram.com/reel/9${c.id}/`, canStop: false, canRetry: false });
  assert.equal(stored(id), false, "the file goes once Instagram has it");
  await cron();
  assert.equal(meta.published.length, 1);
  assert.equal(meta.containers.length, 1);
});

test("no AI label unless the person said so, and a cover Instagram can't take is only noted", { skip }, async () => {
  const id = await movie({ thumb: "image/png" });
  await post(id, ask({ aiGenerated: false }));
  await cron();
  await cron();
  const c = meta.containers[0]!;
  assert.equal(c.params.has("is_ai_generated"), false);
  assert.equal(c.params.has("cover_url"), false);
  assert.partialDeepStrictEqual(await copy(id), { status: "done", note: "Instagram takes only JPEG covers. Instagram picked a frame instead." });
});

test("scheduled: the app posts it at the time, and the file waits until then", { skip }, async () => {
  const id = await movie();
  const at = new Date(Date.now() + 3 * 3600_000).toISOString();
  assert.equal((await post(id, ask(), at)).status, 200);
  assert.deepEqual(meta.facebookPosts, ["SCHEDULED"]);
  assert.partialDeepStrictEqual(await copy(id), { status: "waiting", waitsFor: "time", publishAt: at });
  assert.equal((await cron()).rounds, 0, "nothing before its time");
  assert.equal(await releasePostedVideos(), 0);
  assert.equal(stored(id), true);
  assert.ok(new Date((await copy(id)).keepUntil).getTime() > Date.parse(at) + 6 * 86400_000, "kept for days after its time, not after the yes");

  await q("UPDATE instagram_posts SET publish_at = now() - interval '1 minute'");
  await cron();
  await cron();
  assert.equal(meta.published.length, 1);
  assert.equal(stored(id), false);
});

test("today's posts are used: it waits by itself and nothing is made", { skip }, async () => {
  const id = await movie();
  await post(id, ask());
  meta.quota = { used: 100, total: 100 };
  await cron();
  assert.equal(meta.containers.length, 0);
  assert.partialDeepStrictEqual(await copy(id), { status: "waiting", note: "Waiting: Instagram's limit for today is reached. It goes up when there is room.", canStop: true });
  assert.ok((await row(id))!.next_try_at as Date > new Date(Date.now() + 50 * 60_000));
  meta.quota.used = 99;
  await cron();
  await cron();
  assert.equal((await copy(id)).status, "done");
});

test("Instagram refuses at publish because the day is full: nothing is posted, and it waits", { skip }, async () => {
  const id = await movie();
  await post(id, ask());
  await cron();
  meta.publishError = { code: 9, subcode: 2207042, message: "reached maximum number of posts" };
  await cron();
  const r = (await row(id))!;
  assert.equal(r.publishing, false);
  assert.equal(r.status, "waiting");
  assert.equal(stored(id), true);
});

test("a video Instagram can't prepare says why; a passing reason offers Try again, a format doesn't", { skip }, async () => {
  const a = await movie();
  await post(a, ask());
  meta.becomes = { state: "ERROR", status: "Error: Instagram server error (2207001)" };
  await cron();
  await cron();
  assert.partialDeepStrictEqual(await copy(a), { status: "failed", error: "Instagram had a problem on its side.", canRetry: true });
  assert.equal(stored(a), true);
  meta.becomes = { state: "FINISHED" };
  assert.equal((await call("owner", "POST", `/api/batches/${a}/instagram/retry`)).status, 200);
  await cron();
  await cron();
  assert.equal((await copy(a)).status, "done");
  assert.equal(meta.containers.length, 2, "a new container for the new try");

  const b = await movie();
  await post(b, ask());
  meta.becomes = { state: "ERROR", status: "2207026" };
  await cron();
  await cron();
  assert.partialDeepStrictEqual(await copy(b), { status: "refused", canRetry: false });
  assert.match((await copy(b)).error, /can't read this video's format/);
  assert.equal(stored(b), false, "nothing more will need the file");
  assert.equal((await call("owner", "POST", `/api/batches/${b}/instagram/retry`)).status, 409);
});

test("a send that was cut off starts over with a new container", { skip }, async () => {
  const id = await movie();
  await post(id, ask());
  meta.uploadFails = { status: 500, message: "stand-in" };
  await cron();
  assert.partialDeepStrictEqual(await row(id), { status: "waiting", container_id: null, attempts: 1, error: "Instagram had a problem on its side." });
  meta.uploadFails = null;
  await cron();
  await cron();
  assert.equal(meta.containers.length, 2);
  assert.deepEqual(meta.published, [meta.containers[1]!.id]);
});

test("a refused file says why and when it is tried again, and stops once Instagram repeats it", { skip }, async () => {
  const id = await movie();
  await post(id, ask());
  assert.equal((await copy(id)).retryAt, null, "nothing failed yet");
  meta.uploadFails = { retriable: false, message: JSON.stringify({ success: false, error: { message: "The bitrate is too high." } }) };
  await cron();
  const said = "Instagram refused the file: The bitrate is too high.";
  const waits = await copy(id);
  assert.partialDeepStrictEqual(waits, { status: "waiting", error: said, canStop: true });
  assert.partialDeepStrictEqual((await call("owner", "GET", "/api/instagram/uploads")).body.uploads[0], { status: "waiting", error: said, retryAt: waits.retryAt });
  assert.ok(waits.retryAt);
  await cron();
  assert.partialDeepStrictEqual(await copy(id), { status: "failed", error: said, retryAt: null, canRetry: true });
  const tries = meta.containers.length;
  await cron();
  assert.equal(meta.containers.length, tries, "nothing more is sent by itself");
  meta.uploadFails = null;
  assert.equal((await call("owner", "POST", `/api/batches/${id}/instagram/retry`)).body.copy.error, null);
  await cron();
  await cron();
  assert.partialDeepStrictEqual(await copy(id), { status: "done", error: null });
});

test("the container's own reason is used when the upload's answer says little, and a hopeless file isn't sent again", { skip }, async () => {
  const id = await movie();
  await post(id, ask());
  meta.uploadFails = { message: "Request processing failed", retriable: true, container: "Error: Media upload has failed with error code 2207026" };
  await cron();
  assert.partialDeepStrictEqual(await copy(id), { status: "refused", canRetry: false });
  assert.match((await copy(id)).error, /can't read this video's format/);
});

test("the ring hears how far the upload is, and only while it uploads", { skip }, async () => {
  const id = await movie();
  await post(id, ask());
  const ring = async () => (await call("owner", "GET", "/api/instagram/uploads")).body.uploads[0];
  assert.equal((await ring()).progress, null);
  let seen: { status: string; progress: number } | undefined;
  meta.duringUpload = async () => {
    for (let i = 0; i < 50 && !seen?.progress; i++) seen = await ring();
    assert.equal((await copy(id)).progress, seen!.progress);
  };
  meta.becomes = { state: "IN_PROGRESS" };
  await cron();
  assert.equal(seen!.status, "uploading");
  assert.ok(seen!.progress > 0 && seen!.progress <= 1, String(seen!.progress));
  assert.partialDeepStrictEqual(await ring(), { status: "processing", progress: null });
  assert.equal((await row(id))!.progress, null);
});

test("a long video Instagram calls failed is not sent again: its container is asked, and it goes up once", { skip }, async () => {
  const id = await movie();
  await post(id, ask());
  meta.uploadFails = { type: "ProcessingFailedError", retriable: false, message: "Request processing failed" };
  meta.becomes = { state: "IN_PROGRESS" };
  await cron();
  assert.partialDeepStrictEqual(await copy(id), { status: "processing", error: null, retryAt: null });
  meta.containers[0]!.state = "FINISHED";
  await cron();
  assert.partialDeepStrictEqual(await copy(id), { status: "done", error: null });
  assert.deepEqual([meta.containers.length, meta.published], [1, [meta.containers[0]!.id]]);
});

test("a long video Instagram really couldn't prepare ends, with a way to try again", { skip }, async () => {
  const id = await movie();
  await post(id, ask());
  meta.uploadFails = { type: "ProcessingFailedError", retriable: false, message: "Request processing failed" };
  meta.becomes = { state: "ERROR", status: "Error: unknown" };
  await cron();
  await cron();
  assert.partialDeepStrictEqual(await copy(id), { status: "failed", canRetry: true, error: "Instagram couldn't prepare this video." });
  assert.deepEqual([meta.containers.length, meta.published.length], [1, 0]);
});

test("one that Instagram never finishes preparing ends instead of waiting for days", { skip }, async () => {
  const id = await movie();
  await post(id, ask());
  meta.becomes = { state: "IN_PROGRESS" };
  await cron();
  await q("UPDATE instagram_posts SET attempts = 16");
  await cron();
  assert.partialDeepStrictEqual(await copy(id), { status: "failed", canRetry: true, error: "Instagram didn't finish preparing the video in time." });
  assert.equal(meta.published.length, 0);
});

test("a lost answer to publishing never posts twice", { skip }, async () => {
  const id = await movie();
  await post(id, ask());
  await cron();
  meta.loseAnswer = true;
  await cron();
  assert.partialDeepStrictEqual(await row(id), { status: "processing", publishing: true });
  assert.partialDeepStrictEqual(await copy(id), { canStop: false, canRetry: false });
  assert.equal((await call("owner", "DELETE", `/api/batches/${id}/instagram`)).status, 409, "too late to stop");
  meta.loseAnswer = false;
  await cron();
  assert.equal(meta.published.length, 1);
  assert.partialDeepStrictEqual(await copy(id), { status: "done", url: null, note: "It's on Instagram, but Instagram didn't send its link." });
});

test("stopping before it is published sends nothing more and frees the file", { skip }, async () => {
  const id = await movie();
  await post(id, ask());
  meta.becomes = { state: "IN_PROGRESS" };
  await cron();
  assert.equal((await call("owner", "DELETE", `/api/batches/${id}/instagram`)).status, 200);
  assert.equal((await copy(id)).status, "cancelled");
  assert.equal(stored(id), false);
  meta.containers[0]!.state = "FINISHED";
  await cron();
  assert.deepEqual(meta.published, []);
});

test("a movie Instagram can't take stops the whole post, with the reason", { skip }, async () => {
  const long = await movie({ seconds: 22 * 60, format: "video" });
  const r = await post(long, ask());
  assert.equal(r.status, 409);
  assert.match(r.body.error, /This movie is 22 minutes\. Instagram takes videos from 3 seconds to 15 minutes, up to 300 MB\./);
  assert.match(r.body.error, /Turn off “Also post to Instagram”/);
  assert.deepEqual(meta.facebookPosts, [], "Facebook got nothing either: the person decides");
  assert.equal(await copy(long), null);
  const { unfit } = await import("./plan.js");
  assert.match(unfit({ durationSec: 41, videoBytes: 301 * 1024 ** 2 })!, /^This movie is 301 MB\./);
  assert.match(unfit({ durationSec: 2, videoBytes: 1 })!, /under 3 seconds/);
  assert.equal(unfit({ durationSec: 15 * 60, videoBytes: 300 * 1024 ** 2 }), null);
  assert.equal(unfit({ durationSec: null, videoBytes: null }), null);
});

test("the yes names the account on screen, and bad captions are refused", { skip }, async () => {
  const id = await movie();
  assert.equal((await post(id, ask({ accountId: "17841400000000999" }))).status, 409);
  assert.equal((await post(id, ask({ caption: "x".repeat(2201) }))).status, 400);
  assert.equal((await post(id, ask({ caption: Array.from({ length: 31 }, (_, i) => `#t${i}`).join(" ") }))).status, 400);
  assert.equal((await post(id, { accountId: IG, caption: "no answer about AI" })).status, 400, "the AI question has no default");
  assert.deepEqual(meta.facebookPosts, []);
});

test("Facebook refuses the post: Instagram gets nothing, and a second try replaces the plan", { skip }, async () => {
  const id = await movie();
  meta.facebookFails = true;
  await post(id, ask());
  assert.equal((await cron()).rounds, 0);
  assert.equal(meta.containers.length, 0);
  assert.equal((await copy(id)).waitsFor, "facebook");
  meta.facebookFails = false;
  assert.equal((await post(id, null)).status, 200);
  assert.equal(await copy(id), null, "posting again without Instagram drops the earlier yes");
});

test("a refused token holds the post and asks for a reconnect; a check brings it back", { skip }, async () => {
  const id = await movie();
  await post(id, ask());
  meta.tokenRefused = true;
  await cron();
  assert.partialDeepStrictEqual(await copy(id), { status: "waiting", hold: "reconnect" });
  assert.equal((await call("owner", "GET", `/api/pages/${PAGE}/instagram`)).body.waiting, 1);
  meta.tokenRefused = false;
  assert.equal((await cron()).rounds, 0, "skipped until the account is found again");
  await q("UPDATE instagram_accounts SET lost_at = NULL, lost_reason = NULL");
  await cron();
  await cron();
  assert.equal((await copy(id)).status, "done");
  const other = await movie();
  await q("UPDATE instagram_accounts SET lost_at = now()");
  assert.equal((await post(other, ask())).status, 409, "no new yes while the account is out of reach");
});

test("switched off: no new yes and nothing sent, but stopping still works", { skip }, async () => {
  const id = await movie();
  await post(id, ask());
  config.instagram.on = false;
  assert.equal((await cron()).rounds, 0);
  assert.equal((await copy(id)).hold, "off");
  assert.equal((await post(await movie(), ask())).status, 409);
  assert.equal((await call("owner", "DELETE", `/api/batches/${id}/instagram`)).status, 200);
  config.instagram.on = true;
  Object.assign(config.instagram, { workspaces: [OTHER_WORKSPACE] });
  const next = await movie();
  assert.equal((await post(next, ask())).status, 409, "not for a workspace that isn't named");
});

test("a copy that never went out ends after its days, and the file is deleted", { skip }, async () => {
  const id = await movie();
  await post(id, ask());
  meta.createError = { code: 1, message: "An unknown error occurred" };
  await cron();
  assert.equal((await copy(id)).status, "waiting", "a passing problem only waits");
  await q("UPDATE instagram_posts SET keep_until = now() - interval '1 minute'");
  assert.equal((await cron()).expired, 1);
  assert.partialDeepStrictEqual(await copy(id), { status: "refused" });
  assert.match((await copy(id)).error, /wasn't sent in time/);
  assert.equal(stored(id), false);
});

test("only the workspace's super admin, and only its own movies; disconnecting drops what waits", { skip }, async () => {
  const id = await movie();
  assert.equal((await post(id, ask(), undefined, "helper")).status, 403);
  await post(id, ask());
  for (const [method, path] of [["GET", ""], ["POST", "/retry"], ["DELETE", ""]] as const) {
    assert.equal((await call("helper", method, `/api/batches/${id}/instagram${path}`)).status, 403);
    assert.equal((await call("stranger", method, `/api/batches/${id}/instagram${path}`)).status, 404);
    assert.equal((await call(null, method, `/api/batches/${id}/instagram${path}`)).status, 401);
  }
  assert.equal((await call(null, "GET", "/api/cron/instagram")).status, 401);
  assert.equal((await call("owner", "DELETE", `/api/pages/${PAGE}/instagram`)).status, 200);
  assert.equal(await copy(id), null);
  assert.equal((await cron()).rounds, 0);
  await releasePostedVideos();
  assert.equal(stored(id), false);
});

// ---- After it was posted ----
const later = (video: string, path = "", page = PAGE) => `/api/pages/${page}/videos/${video}/instagram${path}`;
const send = (video: string, o: object = {}, who = "owner") => call(who, "POST", later(video), { ...ask(), source: "facebook", ...o });
const state = async (video: string) => (await call("owner", "GET", later(video))).body;
const kept = () => q("SELECT 1 FROM instagram_posts");

test("a movie posted without Instagram goes there later with its original, once", { skip }, async () => {
  const id = await movie({ thumb: "image/jpeg" });
  await post(id);
  const before = await state("900");
  assert.partialDeepStrictEqual(before, { copy: null, canSend: true, unfit: null, account: { id: IG, username: "skye.valencia", aiGenerated: null }, original: { bytes: VIDEO.length } });
  assert.ok(Date.parse(before.original.until) > Date.now() + 6 * 86400_000);
  const r = await send("900", { source: "stored" });
  assert.equal(r.status, 200, r.text);
  assert.partialDeepStrictEqual(r.body, { canSend: false, copy: { status: "waiting", waitsFor: null, canStop: true } });
  assert.equal((await send("900", { source: "stored" })).status, 409, "already on its way");
  assert.equal((await copy(id)).status, "waiting", "the movie's page shows the same copy");
  await cron();
  await cron();
  const c = meta.containers[0]!;
  assert.match(c.params.get("cover_url")!, /^http:\/\/storage\.test\//, "the movie's own thumbnail");
  assert.deepEqual([c.bytes, meta.published.length, (await state("900")).copy.status, stored(id)], [VIDEO.length, 1, "done", false]);
  assert.equal((await send("900")).status, 409, "once per video");
  assert.deepEqual((await call("owner", "GET", `/api/pages/${PAGE}/instagram/copies`)).body, { canSend: true, copies: { 900: { status: "done" } } });
});

test("a thumbnail changed on Facebook since is the one that becomes the cover", { skip }, async () => {
  const id = await movie({ thumb: "image/jpeg" });
  await post(id);
  await q("INSERT INTO thumbnail_changes (id, page_id, video_id, kind) VALUES (gen_random_uuid(), $1, '900', 'upload')", [PAGE]);
  await send("900", { source: "stored" });
  await cron();
  assert.equal(meta.containers[0]!.params.get("cover_url"), "https://scontent.fbcdn.net/now.jpg");
});

test("a video not posted from here goes from Facebook's copy, whole, with Facebook's thumbnail", { skip }, async () => {
  meta.video.file = Buffer.alloc(9 * 1024 ** 2 + 77, 3); // more than one piece
  assert.equal((await call("owner", "GET", later("4001", "/facebook-file"))).body.file.bytes, meta.video.file.length);
  assert.equal((await send("4001")).status, 200);
  await cron();
  await cron();
  const c = meta.containers[0]!;
  assert.deepEqual([c.bytes, c.params.get("cover_url"), meta.published.length], [meta.video.file.length, "https://scontent.fbcdn.net/now.jpg", 1]);
  assert.partialDeepStrictEqual(await state("4001"), { canSend: false, copy: { status: "done" } });
  assert.deepEqual(meta.facebookPosts, [], "nothing is posted on Facebook");

  meta.video.thumbnail = null;
  await send("4002");
  await cron();
  await cron();
  assert.match((await state("4002")).copy.note, /Instagram picked a frame/);
});

test("what Instagram can't take is refused before anything is written down", { skip }, async () => {
  meta.video.length = 1320;
  const r = await send("4003");
  assert.deepEqual([r.status, r.body.error], [409, "This video is 22 minutes. Instagram takes 3 seconds to 15 minutes, up to 300 MB."]);
  meta.video.length = 41;
  meta.video.owner = "999";
  assert.equal((await send("4003")).status, 404, "another Page's video");
  meta.video.owner = PAGE;
  meta.video.file = null;
  assert.equal((await call("owner", "GET", later("4003", "/facebook-file"))).body.file, null);
  assert.equal((await send("4003")).status, 409);
  assert.deepEqual(await kept(), []);
  const id = await movie();
  await post(id);
  await q("UPDATE batches SET duration_sec = 1320 WHERE id = $1", [id]);
  assert.equal((await send("900", { source: "stored" })).status, 409);
  assert.match((await state("900")).unfit, /^This video is 22 minutes\./);
});

test("Facebook's file gone between the yes and its turn: it ends, and may be sent afresh", { skip }, async () => {
  await send("4004");
  meta.video.file = null;
  await cron();
  const s = await state("4004");
  assert.deepEqual([s.copy.status, s.canSend, meta.containers.length], ["refused", true, 0]);
  assert.match(s.copy.error, /doesn't offer this video's file/);
  meta.video.file = VIDEO;
  assert.equal((await send("4004")).body.copy.status, "waiting");
});

test("the original can be uploaded again for Instagram alone, and is deleted once it isn't needed", { skip }, async () => {
  const file = { name: "My film.mp4", size: VIDEO.length, contentType: "video/mp4" };
  assert.equal((await call("owner", "POST", later("4006", "/file"), { ...file, contentType: "text/html" })).status, 400);
  assert.equal((await call("owner", "POST", later("4006", "/file"), { ...file, size: 301 * 1024 ** 2 })).status, 413);
  const { key, mode } = (await call("owner", "POST", later("4006", "/file"), file)).body;
  assert.equal(mode, "single");
  assert.equal((await send("4006", { source: "upload", file: key })).status, 400, "not there yet");
  files.set(key, { bytes: VIDEO, type: "video/mp4" });
  assert.equal((await send("4007", { source: "upload", file: key })).status, 400, "it is for another video");
  assert.equal((await send("4006", { source: "upload", file: "batches/x/v.mp4" })).status, 400);
  assert.equal((await send("4006", { source: "upload", file: key })).status, 200);
  await cron();
  assert.ok(files.has(key));
  await cron();
  assert.deepEqual([(await state("4006")).copy.status, meta.containers[0]!.bytes, files.has(key)], ["done", VIDEO.length, false]);
  assert.deepEqual(await q("SELECT 1 FROM instagram_files"), []);

  // One that was never used goes after a day; a dropped one at the next pass.
  const start = async () => {
    const k = (await call("owner", "POST", later("4008", "/file"), file)).body.key as string;
    files.set(k, { bytes: VIDEO, type: "video/mp4" });
    return k;
  };
  const old = await start();
  await cron();
  assert.ok(files.has(old));
  await q("UPDATE instagram_files SET created_at = now() - interval '25 hours'");
  await cron();
  assert.ok(!files.has(old));
  const dropped = await start();
  await call("owner", "POST", later("4008", "/file/drop"), { key: dropped });
  await cron();
  assert.ok(!files.has(dropped));
});

test("a later copy can be stopped, tried again and disconnected; one that may be up is never sent afresh", { skip }, async () => {
  const upload = async (video: string) => {
    const { key } = (await call("owner", "POST", later(video, "/file"), { name: "a.mp4", size: 5, contentType: "video/mp4" })).body;
    files.set(key, { bytes: VIDEO, type: "video/mp4" });
    await send(video, { source: "upload", file: key });
    return key as string;
  };
  const key = await upload("4009");
  const stopped = await call("owner", "DELETE", later("4009"));
  assert.deepEqual([stopped.body.copy.status, stopped.body.canSend, files.has(key)], ["cancelled", true, false]);
  assert.deepEqual((await call("owner", "GET", `/api/pages/${PAGE}/instagram/copies`)).body.copies, {});

  await send("4009");
  await q("UPDATE instagram_posts SET status = 'failed'");
  assert.equal((await call("owner", "POST", later("4009", "/retry"))).body.copy.status, "waiting");
  await q("UPDATE instagram_posts SET status = 'failed', publishing = true");
  assert.deepEqual([(await state("4009")).canSend, (await send("4009")).status], [false, 409]);

  const other = await upload("4010");
  await call("owner", "DELETE", `/api/pages/${PAGE}/instagram`);
  assert.ok(!files.has(other));
  assert.deepEqual(await kept(), []);
});

test("sending later is for the super admin of the Page's workspace, to the account they saw, once it is live", { skip }, async () => {
  assert.equal((await send("4011", {}, "helper")).status, 403);
  assert.equal((await send("4011", {}, "stranger")).status, 404);
  assert.equal((await send("4011", { aiGenerated: null })).status, 400);
  assert.equal((await send("4011", { accountId: "17841400000000999" })).status, 409);
  const id = await movie();
  await post(id);
  await q("UPDATE batches SET status = 'scheduled', scheduled_for = now() + interval '1 day' WHERE id = $1", [id]);
  assert.deepEqual([(await state("900")).canSend, (await send("900")).status], [false, 409]);
  Object.assign(config.instagram, { workspaces: [] });
  assert.equal((await send("4011")).status, 409);
  assert.deepEqual([(await state("4011")).account, await kept()], [null, []]);
});

test("automatic sync needs the AI answer and its own yes, posts nothing by itself, and ends with another account", { skip }, async () => {
  const put = (o: object, who = "owner") => call(who, "PUT", `/api/pages/${PAGE}/instagram`, { accountId: IG, aiGenerated: true, autoSync: false, ...o });
  const mine = async () => (await call("owner", "GET", "/api/pages")).body.find((p: { id: string }) => p.id === PAGE).instagram;
  assert.partialDeepStrictEqual(await mine(), { aiGenerated: null, autoSync: false });
  assert.equal((await put({ autoSync: true, aiGenerated: null, agreed: true })).status, 400);
  assert.equal((await put({ autoSync: true })).status, 400, "not without the yes");
  assert.equal((await put({}, "helper")).status, 403);
  assert.equal((await put({}, "stranger")).status, 404);
  assert.equal((await put({ accountId: "17841400000000999" })).status, 409);
  assert.partialDeepStrictEqual((await put({})).body.account, { aiGenerated: true, autoSync: false });
  assert.partialDeepStrictEqual((await put({ autoSync: true, agreed: true })).body.account, { aiGenerated: true, autoSync: true });
  assert.partialDeepStrictEqual(await mine(), { aiGenerated: true, autoSync: true });
  assert.partialDeepStrictEqual((await one<{ auto_consent: object }>("SELECT auto_consent FROM instagram_accounts"))!.auto_consent, { by: OWNER, accountId: IG, aiGenerated: true });

  const id = await movie();
  await post(id);
  assert.equal(await copy(id), null, "a post without its own yes stays on Facebook");
  assert.equal((await cron()).rounds, 0);

  assert.equal((await put({})).body.account.autoSync, false);
  assert.equal((await one<{ auto_consent: object | null }>("SELECT auto_consent FROM instagram_accounts"))!.auto_consent, null);
  await q("UPDATE instagram_accounts SET lost_at = now()");
  assert.equal((await put({ autoSync: true, agreed: true })).status, 409, "not for an account out of reach");
});

test("the progress ring hears of what moves and what just ended, not of what waits for its time", { skip }, async () => {
  const now = async (who = "owner") => (await call(who, "GET", "/api/instagram/uploads")).body.uploads as { title: string; status: string; url: string | null; batchId: string }[];
  const id = await movie();
  const later = await movie();
  await post(id, ask());
  await post(later, ask(), new Date(Date.now() + 3 * 3600_000).toISOString());
  assert.deepEqual((await now()).map((u) => [u.batchId, u.title, u.status]), [[id, "A title", "waiting"]]);
  assert.deepEqual(await now("stranger"), []);
  assert.equal((await call("helper", "GET", "/api/instagram/uploads")).status, 403);
  for (let i = 0; i < 4; i++) await cron();
  assert.partialDeepStrictEqual(await now(), [{ batchId: id, status: "done" }]);
  assert.match((await now())[0]!.url!, /instagram\.com/);
  await q("UPDATE instagram_posts SET updated_at = now() - interval '20 minutes' WHERE batch_id = $1", [id]);
  assert.deepEqual(await now(), []);
});

test("AI writes an Instagram caption only when asked, inside Instagram's limits, and it counts once it is kept", { skip }, async () => {
  await q("INSERT INTO settings (workspace_id, key, value) VALUES ($1, 'app', $2) ON CONFLICT (workspace_id, key) DO UPDATE SET value = excluded.value", [FIRST_WORKSPACE, JSON.stringify({ aiProvider: "gateway", gatewayModel: "test/writer" })]);
  const at = (rest = "") => `/api/pages/${PAGE}/instagram/caption${rest}`;
  const id = await movie();
  const write = (o: object = {}, who = "owner") => call(who, "POST", at(), { movie: id, title: "A title", text: "A caption #tag", ...o });
  const kept = async () => (await call("owner", "GET", at(`?movie=${id}&path=x`))).body.caption;
  ai.asked = [];
  ai.answer = { caption: "Miss it, and you stay.\n\n\n\nWould you get on?\n#AIFilm #Boat", hashtags: ["AI Film", "#Boat", "#boat", "#Night!", "#Four"] };

  assert.equal(await kept(), null, "nothing is written by looking");
  assert.equal((await write({}, "helper")).status, 403);
  assert.equal((await write({}, "stranger")).status, 404);
  assert.equal((await write({ video: "4001" })).status, 400, "one movie or video, not both");
  assert.equal((await write({ movie: "nobody" })).status, 404);
  assert.equal((await write({ text: " " })).status, 400, "nothing to read");
  assert.equal((await call("owner", "POST", at("/keep"), { movie: id })).status, 409);
  assert.equal(ai.asked.length, 0, "a refusal costs nothing");

  const first = await write();
  assert.equal(first.status, 200, first.text);
  assert.deepEqual([first.body.caption.caption, first.body.caption.from, first.body.caption.costUsd], ["Miss it, and you stay.\n\nWould you get on?\n\n#AIFilm #Boat #Night", "A caption #tag", 0.004]);
  assert.deepEqual(JSON.parse(ai.asked[0]!), { title: "A title", facebookCaption: "A caption #tag", seconds: 41 });
  assert.equal(await kept(), null, "not used unless kept");
  assert.equal((await call("owner", "POST", at("/keep"), { movie: id })).status, 200);
  assert.deepEqual(await kept(), first.body.caption);

  await write({ change: "shorter", current: "Mine #One" });
  const sent = JSON.parse(ai.asked[1]!);
  assert.deepEqual([sent.change, sent.current], ["shorter", "Mine #One"]);
  assert.deepEqual(await kept(), first.body.caption, "undone unless kept");

  ai.answer = { caption: `${"@name ".repeat(25)}${"é".repeat(3000)}`, hashtags: ["#Boat"] };
  const long = (await write()).body.caption.caption as string;
  assert.ok([...long].length <= 2200 && long.endsWith("\n\n#Boat") && long.match(/@/g)!.length === 20);
  ai.answer = { caption: "#only #tags", hashtags: [] };
  assert.equal((await write()).status, 502, "an empty answer is not kept");

  // "Use the shared caption": nothing is kept for the movie any more.
  assert.equal((await call("helper", "DELETE", at(`?movie=${id}`))).status, 403);
  assert.equal((await call("stranger", "DELETE", at(`?movie=${id}`))).status, 404);
  assert.deepEqual(await kept(), first.body.caption, "a refusal changes nothing");
  assert.equal((await call("owner", "DELETE", at(`?movie=${id}&path=x`))).status, 200);
  assert.equal(await kept(), null);
  assert.equal((await call("owner", "DELETE", at(`?movie=${id}`))).status, 200, "nothing to drop is no error");

  // A video that is on Facebook only by its own id, and a workspace where Instagram is off.
  ai.answer = { caption: "Hello", hashtags: [] };
  assert.equal((await write({ movie: undefined, video: "4001" })).body.caption.caption, "Hello");
  Object.assign(config.instagram, { on: false });
  assert.equal((await write()).status, 409);
  assert.equal(meta.containers.length + meta.facebookPosts.length, 0, "nothing was posted by it");
});

test("a round waits for Instagram to prepare a Reel, so it is up without the next round", { skip }, async () => {
  const id = await movie();
  await post(id, ask());
  waiting.on = true;
  const real = waiting.sleep;
  const waits: number[] = [];
  meta.becomes = { state: "IN_PROGRESS" };
  waiting.sleep = async (ms) => {
    waits.push(ms);
    if (waits.length === 2) meta.containers[0]!.state = "FINISHED";
    await q("UPDATE instagram_posts SET next_try_at = now()");
  };
  try {
    await call("cron", "GET", "/api/cron/instagram");
  } finally {
    waiting.sleep = real;
  }
  assert.equal((await copy(id)).status, "done");
  assert.equal(meta.published.length, 1);
  assert.equal(waits.length, 2);
  assert.ok(waits[0]! > 20_000 && waits[0]! < 31_000 && waits[1]! > 50_000 && waits[1]! < 61_000, String(waits));
});

test("a Reel for Instagram alone is listed, changed, sent now and stopped from its movie", { skip }, async () => {
  const { sendAlone } = await import("./alone.js");
  const { inWorkspace } = await import("../workspace.js");
  const inHours = (h: number) => new Date(Date.now() + h * 3600_000).toISOString();
  const planned = async () => (await call("owner", "GET", `/api/pages/${PAGE}/instagram/scheduled`)).body.posts;
  const calendar = async (who = "owner") =>
    (await call(who, "GET", `/api/pages/${PAGE}/calendar?${new URLSearchParams({ from: inHours(-24), to: inHours(24 * 35) })}`)).body.items.filter((i: { kind: string }) => i.kind === "instagram");
  const alone = async (at: string) => {
    const id = await movie();
    await inWorkspace(FIRST_WORKSPACE, () => sendAlone(PAGE, id, { file: `batches/${id}/v.mp4`, thumb: null }, ask(), at));
    return id;
  };
  const change = (id: string, o: object, who = "owner") => call(who, "PUT", `/api/batches/${id}/instagram`, o);
  const at = inHours(48);
  const id = await alone(at);
  assert.partialDeepStrictEqual(await copy(id), { alone: true, pageId: PAGE, waitsFor: "time", canChange: true, canStop: true });
  assert.partialDeepStrictEqual(await planned(), [{ publishAt: at, problem: null, video: { videoId: null, batchId: id, facebook: null, title: "A title" } }]);
  assert.partialDeepStrictEqual(await calendar(), [{ kind: "instagram", state: "scheduled", at, video: { batchId: id } }]);
  assert.deepEqual(await calendar("helper"), []);

  // Changed by the super admin only, inside the same window.
  const moved = inHours(72);
  assert.partialDeepStrictEqual((await change(id, { publishAt: moved, caption: "New words" })).body.copy, { publishAt: moved, caption: "New words", aiGenerated: true });
  assert.equal((await change(id, { publishAt: inHours(0.05) })).status, 400);
  assert.equal((await change(id, { accountId: IG })).status, 400);
  assert.equal((await change(id, { publishAt: null }, "helper")).status, 403);
  assert.equal((await call("helper", "DELETE", `/api/batches/${id}/instagram`)).status, 403);
  assert.notEqual((await change(id, { publishAt: null }, "stranger")).status, 200);
  assert.equal((await planned())[0].publishAt, moved);

  // Facebook may get it too, and the list says so.
  await q("UPDATE batches SET status = 'scheduled', scheduled_for = $2 WHERE id = $1", [id, at]);
  assert.equal((await planned())[0].video.facebook, "scheduled");
  await q("UPDATE batches SET status = 'new', scheduled_for = NULL WHERE id = $1", [id]);

  // Stopped, also while the Page needs to be reconnected: gone from both lists, and the movie's file stays.
  await q("UPDATE instagram_accounts SET lost_at = now()");
  assert.equal((await planned())[0].problem, "reconnect");
  assert.equal((await call("owner", "DELETE", `/api/batches/${id}/instagram`)).body.copy.status, "cancelled");
  await q("UPDATE instagram_accounts SET lost_at = NULL");
  assert.deepEqual([await planned(), await calendar()], [[], []]);
  assert.ok(stored(id));
  assert.equal((await change(id, { publishAt: null })).status, 409);

  // Sent now instead.
  const soon = await alone(at);
  assert.partialDeepStrictEqual((await change(soon, { publishAt: null })).body.copy, { status: "waiting", publishAt: null, canChange: false });
  await cron();
  await cron();
  assert.deepEqual([meta.published.length, meta.facebookPosts.length, (await copy(soon)).status], [1, 0, "done"]);

  // A deleted movie takes its Reel along.
  const gone = await alone(at);
  assert.equal((await call("owner", "DELETE", `/api/batches/${gone}`)).status, 200);
  assert.deepEqual([await planned(), await row(gone)], [[], null]);
});

test("another video stops a Reel for Instagram alone at once, and nothing else", { skip }, async () => {
  const { sendAlone } = await import("./alone.js");
  const { inWorkspace } = await import("../workspace.js");
  const at = new Date(Date.now() + 48 * 3600_000).toISOString();
  const id = await movie();
  await inWorkspace(FIRST_WORKSPACE, () => sendAlone(PAGE, id, { file: `batches/${id}/v.mp4`, thumb: null }, ask(), at));
  const give = (pathname: string, kind = "video") => call("owner", "POST", `/api/batches/${id}/files`, { kind, pathname, name: "x", durationSec: 41 });
  files.set(`batches/${id}/t.png`, { bytes: Buffer.alloc(500, 1), type: "image/png" });
  assert.equal((await give(`batches/${id}/t.png`, "thumbnail")).status, 200);
  assert.equal((await give(`batches/${id}/v.mp4`)).status, 200);
  assert.equal((await copy(id)).status, "waiting", "a new thumbnail, or the same file again, leaves it waiting");
  files.set(`batches/${id}/new.mp4`, { bytes: VIDEO, type: "video/mp4" });
  const r = await give(`batches/${id}/new.mp4`);
  assert.equal(r.status, 200, r.text);
  assert.partialDeepStrictEqual(await copy(id), { status: "refused", canSend: true, canStop: false });
  assert.match((await copy(id)).error, /another video after this was approved/);
  assert.deepEqual((await call("owner", "GET", `/api/pages/${PAGE}/instagram/scheduled`)).body.posts, []);
  // One that is up stays as it is.
  await q("UPDATE instagram_posts SET status = 'done', error = NULL, media_id = '95000' WHERE batch_id = $1", [id]);
  files.set(`batches/${id}/third.mp4`, { bytes: VIDEO, type: "video/mp4" });
  assert.equal((await give(`batches/${id}/third.mp4`)).status, 200);
  assert.equal((await copy(id)).status, "done");
  assert.equal(meta.published.length, 0);
});

test("the calendar says how each movie plays: its video on Facebook, and the file while it is kept", { skip }, async () => {
  const kept = await movie();
  const gone = await movie();
  await q("UPDATE batches SET status = 'published', submitted_at = now(), fb_video_id = 'v-' || id WHERE id = ANY($1)", [[kept, gone]]);
  await q("UPDATE batches SET video_path = NULL, video_removed_at = now() WHERE id = $1", [gone]);
  const from = new Date(Date.now() - 86400_000).toISOString();
  const to = new Date(Date.now() + 86400_000).toISOString();
  const items: { id: string; movie?: object }[] = (await call("owner", "GET", `/api/pages/${PAGE}/calendar?${new URLSearchParams({ from, to })}`)).body.items;
  const plays = (id: string) => items.find((i) => i.id === id)?.movie;
  assert.deepEqual(plays(kept), { videoId: `v-${kept}`, stored: true });
  assert.deepEqual(plays(gone), { videoId: `v-${gone}`, stored: false });
});

test("a video already on Facebook goes up at the chosen time, and can be changed, sent now or cancelled until then", { skip }, async () => {
  const inHours = (h: number) => new Date(Date.now() + h * 3600_000).toISOString();
  const planned = async () => (await call("owner", "GET", `/api/pages/${PAGE}/instagram/scheduled`)).body.posts;
  const calendar = async (who = "owner") =>
    (await call(who, "GET", `/api/pages/${PAGE}/calendar?${new URLSearchParams({ from: inHours(-24), to: inHours(24 * 35) })}`)).body.items.filter((i: { kind: string }) => i.kind === "instagram");
  const change = (video: string, o: object, who = "owner") => call(who, "PUT", later(video), o);
  await q("INSERT INTO posts (id, page_id, format, title, caption, published_at, duration_sec, synced_at) VALUES ('4001', $1, 'reel', 'The Last Boat', 'It leaves at midnight', now(), 41, now()) ON CONFLICT DO NOTHING", [PAGE]);

  for (const at of [inHours(0.1), inHours(24 * 30), inHours(-1)]) assert.equal((await send("4001", { publishAt: at })).status, 400, `${at} is outside the window`);
  assert.equal((await kept()).length, 0);
  const at = inHours(48);
  const r = await send("4001", { publishAt: at });
  assert.equal(r.status, 200, r.text);
  assert.partialDeepStrictEqual(r.body.copy, { status: "waiting", waitsFor: "time", publishAt: at, canChange: true, canStop: true, later: true, caption: "On Instagram #film", aiGenerated: true, source: "facebook" });
  assert.ok(Date.parse(r.body.copy.keepUntil) > Date.parse(at) + 6 * 86400_000, "its days count from its time");
  assert.equal((await cron()).rounds, 0, "nothing is sent before its time");
  assert.equal(meta.containers.length, 0);
  assert.equal((await send("4001")).status, 409, "one video, one Instagram post");

  assert.partialDeepStrictEqual(await planned(), [{ publishAt: at, problem: null, video: { videoId: "4001", title: "The Last Boat", text: "It leaves at midnight", durationSec: 41 } }]);
  assert.partialDeepStrictEqual(await calendar(), [{ kind: "instagram", state: "scheduled", at, title: "The Last Boat" }]);
  assert.deepEqual(await calendar("helper"), [], "a contributor sees nothing of Instagram");
  assert.equal((await call("helper", "GET", `/api/pages/${PAGE}/instagram/scheduled`)).status, 403);
  assert.equal((await call("owner", "GET", `/api/pages/${PAGE}/instagram/times`)).body.slots.length > 0, true);

  // Changed: only what is named.
  const moved = inHours(72);
  assert.partialDeepStrictEqual((await change("4001", { publishAt: moved })).body.copy, { publishAt: moved, caption: "On Instagram #film", aiGenerated: true });
  assert.partialDeepStrictEqual((await change("4001", { caption: "New words", aiGenerated: false })).body.copy, { publishAt: moved, caption: "New words", aiGenerated: false });
  assert.equal((await change("4001", { publishAt: inHours(0.05) })).status, 400);
  assert.equal((await change("4001", { caption: "x".repeat(2201) })).status, 400);
  assert.equal((await change("4001", { publishAt: null }, "helper")).status, 403);
  assert.notEqual((await change("4001", { publishAt: null }, "stranger")).status, 200);
  assert.equal((await planned())[0].publishAt, moved);

  // A lost Page holds it, and says so.
  await q("UPDATE instagram_accounts SET lost_at = now()");
  assert.equal((await planned())[0].problem, "reconnect");
  await q("UPDATE instagram_accounts SET lost_at = NULL");

  // Its time comes.
  await q("UPDATE instagram_posts SET publish_at = now() - interval '1 minute'");
  assert.equal((await change("4001", { caption: "Too late" })).status, 409);
  await cron();
  await cron();
  assert.equal(meta.published.length, 1);
  assert.equal(meta.containers[0]!.params.get("caption"), "New words");
  assert.equal(meta.containers[0]!.params.has("is_ai_generated"), false);
  assert.deepEqual(await planned(), []);
  assert.partialDeepStrictEqual((await calendar())[0], { state: "posted", thumb: null, images: [] });

  // The daily read of Facebook has no picture yet: the content list's is shown, Facebook's before Instagram's.
  const listed = async (platform: "facebook" | "instagram", thumb: string) =>
    q(
      `WITH item AS (INSERT INTO content_items (workspace_id, page_id, kind) SELECT workspace_id, page_id, 'video' FROM instagram_posts WHERE fb_video_id = '4001' RETURNING id)
       INSERT INTO content_copies (workspace_id, item_id, page_id, platform, external_id, account_ref, kind, thumbnail_url)
       SELECT i.workspace_id, item.id, i.page_id, $1, CASE WHEN $1 = 'facebook' THEN i.fb_video_id ELSE i.media_id END, CASE WHEN $1 = 'instagram' THEN i.account_ref END, 'reel', $2 FROM instagram_posts i, item WHERE i.fb_video_id = '4001'`,
      [platform, thumb],
    );
  await listed("instagram", "https://ig.example/a.jpg");
  assert.partialDeepStrictEqual((await calendar())[0], { thumb: "https://ig.example/a.jpg", images: ["https://ig.example/a.jpg"] });
  await listed("facebook", "https://fb.example/a.jpg");
  assert.equal((await calendar())[0].thumb, "https://fb.example/a.jpg");

  // Sent now instead.
  await send("4002", { publishAt: at });
  assert.partialDeepStrictEqual((await change("4002", { publishAt: null })).body.copy, { status: "waiting", publishAt: null, waitsFor: null, canChange: false });
  await cron();
  await cron();
  assert.equal(meta.published.length, 2);

  // Cancelled: gone from both lists, and it may be scheduled again.
  await send("4003", { publishAt: at });
  assert.equal((await call("owner", "DELETE", later("4003"))).body.copy.status, "cancelled");
  assert.deepEqual(await planned(), []);
  assert.equal((await calendar()).some((i: { video: { videoId: string } }) => i.video.videoId === "4003"), false);
  assert.equal((await send("4003", { publishAt: at })).status, 200);

  // Facebook has no file when its time comes: only the original can go.
  meta.video.file = null;
  await q("UPDATE instagram_posts SET publish_at = now() WHERE fb_video_id = '4003'");
  await cron();
  assert.partialDeepStrictEqual((await state("4003")).copy, { status: "refused", needsOriginal: true, canSend: true });
});

test("originals wait in storage until the chosen time, and go when it is cancelled", { skip }, async () => {
  const at = new Date(Date.now() + 20 * 86400_000).toISOString();
  const id = await movie();
  await post(id);
  assert.equal((await send("900", { source: "stored", publishAt: at })).status, 200);
  await q("UPDATE batches SET submitted_at = now() - interval '15 days' WHERE id = $1", [id]);
  await releasePostedVideos();
  assert.equal(stored(id), true, "kept past the usual 7 days");
  assert.equal((await call("owner", "DELETE", later("900"))).status, 200);
  assert.equal(stored(id), false);
});

test("deleted from Facebook before its time: it says so, and only the original can still go", { skip }, async () => {
  const at = new Date(Date.now() + 86400_000).toISOString();
  await send("4005", { publishAt: at });
  meta.gone = ["4005"];
  meta.video.file = null;
  await q("UPDATE instagram_posts SET publish_at = now()");
  await cron();
  assert.partialDeepStrictEqual((await state("4005")).copy, { status: "refused", error: "Not posted: Facebook no longer has this video.", needsOriginal: true, canSend: true });
  assert.equal(meta.containers.length, 0);
  assert.notEqual((await send("4005")).status, 200, "there is no copy on Facebook to send");
  const { key } = (await call("owner", "POST", later("4005", "/file"), { name: "boat.mp4", size: VIDEO.length, contentType: "video/mp4" })).body;
  files.set(key, { bytes: VIDEO, type: "video/mp4" });
  const again = await send("4005", { source: "upload", file: key, publishAt: at });
  assert.equal(again.status, 200, again.text);
  assert.partialDeepStrictEqual(again.body.copy, { status: "waiting", source: "upload", publishAt: at });
  assert.notEqual((await call("owner", "POST", later("4006", "/file"), { name: "x.mp4", size: 1, contentType: "video/mp4" })).status, 500);
});

test("a token refused while Facebook's copy is read holds the post until the Page is reconnected", { skip }, async () => {
  await send("4007", { publishAt: new Date(Date.now() + 86400_000).toISOString() });
  await q("UPDATE instagram_posts SET publish_at = now()");
  meta.tokenRefused = true;
  await cron();
  assert.partialDeepStrictEqual((await state("4007")).copy, { status: "waiting", hold: "reconnect", error: null });
  meta.tokenRefused = false;
  await q("UPDATE instagram_accounts SET lost_at = NULL");
  await cron();
  await cron();
  assert.equal((await state("4007")).copy.status, "done");
});

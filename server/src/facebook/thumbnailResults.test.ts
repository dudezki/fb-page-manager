import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { dropTestDatabase } from "../testDatabase.js";
import pg from "pg";

/** Thumbnail results against a stand-in Facebook and storage. Needs TEST_DATABASE_URL (a throwaway local Postgres). */
const TEST_DB = process.env.TEST_DATABASE_URL;
if (TEST_DB && !/@?(localhost|127\.0\.0\.1)[:/]/.test(TEST_DB)) throw new Error("TEST_DATABASE_URL must be on this computer.");
const NAME = `thumb_results_test_${process.pid}`;
const own = new URL(TEST_DB ?? "postgres://nobody@127.0.0.1:1/none");
own.pathname = `/${NAME}`;
Object.assign(process.env, {
  VERCEL: "", DATABASE_URL: own.href, TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString("base64"),
  R2_ENDPOINT: "http://storage.test", R2_ACCESS_KEY_ID: "k", R2_SECRET_ACCESS_KEY: "s", R2_BUCKET: "b",
});
const skip = !TEST_DB && "needs TEST_DATABASE_URL";

const db = await import("../db.js");
const { FIRST_WORKSPACE } = await import("../migrations/workspaces.js");
const { inWorkspace } = await import("../workspace.js");
const { applyUploaded, putBackThumbnail } = await import("./thumbnails.js");
const { byKind, saveVideoViews, settleResults, thumbnailResult, thumbnailResults } = await import("./thumbnailResults.js");
const PAGE = "7100000001";
const OWNER = "aaaaaaaa-0000-4000-8000-000000000001";
const VIDEO = "900000001";
const here = <T>(fn: () => Promise<T>) => inWorkspace(FIRST_WORKSPACE, fn);
const jpeg = (mark: number) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200, mark), Buffer.from([0xff, 0xd9])]);

const realFetch = globalThis.fetch;
let stored = new Map<string, Buffer>();
let sent: Buffer[] = [];
let fb = { refuse: false, picture: true, storage: true, views: 5000 };

async function video(id: string, perDay: (day: number) => number, first = -9, last = 9, age = 20) {
  await db.q("INSERT INTO posts (id, page_id, format, title, published_at, synced_at) VALUES ($1, $2, 'video', $1, now() - $3 * interval '1 day', now())", [id, PAGE, age + 10]);
  let views = 1000;
  for (let d = first; d <= last; d++) {
    await db.q("INSERT INTO video_views (video_id, page_id, format, at, views) VALUES ($1, $2, 'video', now() + ($3 - 10) * interval '1 day', $4)", [id, PAGE, d, views]);
    views += perDay(d);
  }
}
/** A change ten days ago, so its seven days are over. */
const change = (id: string, videoId = VIDEO, daysAgo = 10) =>
  db.q("INSERT INTO thumbnail_changes (id, page_id, video_id, kind, changed_at) VALUES ($1, $2, $3, 'frame_text', now() - $4 * interval '1 day')", [id, PAGE, videoId, daysAgo]);
const uuid = (n: number) => `cccccccc-0000-4000-8000-${String(n).padStart(12, "0")}`;

before(async () => {
  if (!TEST_DB) return;
  const admin = new pg.Client({ connectionString: TEST_DB });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${NAME}`);
  await admin.end();
  await db.ready();
  const { encryptSecret } = await import("../security.js");
  await db.q("INSERT INTO users (id, email, name, role) VALUES ($1, 'o@results.test', 'O', 'contributor')", [OWNER]);
  await db.q("INSERT INTO pages (id, name, token_enc, workspace_id) VALUES ($1, 'Page', $2, $3)", [PAGE, encryptSecret("t"), FIRST_WORKSPACE]);
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const method = input instanceof Request ? input.method : (init?.method ?? "GET");
    if (url.host === "storage.test") {
      if (!fb.storage) return new Response("<Code>Down</Code>", { status: 503 });
      if (method === "PUT") return stored.set(url.pathname, Buffer.from(await (input instanceof Request ? input.arrayBuffer() : new Response(init!.body).arrayBuffer()))), new Response("");
      const b = stored.get(url.pathname);
      return b ? new Response(new Uint8Array(b), { headers: { "content-type": "image/jpeg", "content-length": String(b.length) } }) : new Response("", { status: 404 });
    }
    if (url.host === "x.fbcdn.net") return new Response(new Uint8Array(jpeg(sent.length ? sent.at(-1)![10]! : 1)));
    if (method === "POST") {
      if (fb.refuse) return Response.json({ error: { message: "Can't do that", code: 100 } }, { status: 400 });
      sent.push(Buffer.from(await ((init!.body as FormData).get("source") as Blob).arrayBuffer()));
      return Response.json({ success: true });
    }
    if (url.pathname.endsWith("/video_insights")) return Response.json({ data: [{ name: url.searchParams.get("metric"), values: [{ value: fb.views }] }] });
    return Response.json({ id: VIDEO, from: { id: PAGE }, ...(fb.picture ? { picture: "https://x.fbcdn.net/p.jpg" } : {}) });
  }) as typeof fetch;
});
beforeEach(async () => {
  stored = new Map();
  sent = [];
  fb = { refuse: false, picture: true, storage: true, views: 5000 };
  if (TEST_DB) for (const t of ["thumbnail_changes", "video_views", "posts", "batches"]) await db.q(`DELETE FROM ${t}`);
});
after(async () => {
  globalThis.fetch = realFetch;
  await db.pool.end();
  if (!TEST_DB) return;
  const admin = new pg.Client({ connectionString: TEST_DB });
  await admin.connect();
  await dropTestDatabase(admin, NAME);
  await admin.end();
});

const changes = () => here(async () => (await thumbnailResults(PAGE)).changes);

test("changing a thumbnail keeps the old picture, the views so far and what kind it was", { skip }, async () => {
  await video(VIDEO, () => 100, -9, 9);
  await here(() => applyUploaded(PAGE, VIDEO, jpeg(7), "frame_text", OWNER));
  const [c] = await changes();
  assert.deepEqual([c!.kind, c!.hasBefore, c!.hasAfter, c!.outcome, c!.day, c!.days], ["frame_text", true, true, null, 1, 7]);
  assert.deepEqual([...stored.values()].map((b) => b[10]).sort(), [1, 7]);
  assert.ok([...stored.keys()].every((k) => k.startsWith(`/b/thumbnails/${PAGE}/`)));
  assert.equal((await db.one<{ views: number }>("SELECT views FROM video_views ORDER BY at DESC LIMIT 1"))!.views, 5000);

  // Put back: the kept picture goes to Facebook again and is noted as a change of its own.
  await here(() => putBackThumbnail(c!.id, OWNER));
  assert.equal(sent.at(-1)![10], 1);
  const after = await changes();
  assert.deepEqual(after.map((x) => x.kind).sort(), ["earlier", "frame_text"]);
  const detail = await here(() => thumbnailResult(after.find((x) => x.kind === "earlier")!.id));
  assert.deepEqual(detail!.earlier.map((e) => e.kind), ["frame_text", null]);
});

test("a refused change is not noted; one Facebook took is never failed by the record", { skip }, async () => {
  await video(VIDEO, () => 100);
  fb.refuse = true;
  await assert.rejects(here(() => applyUploaded(PAGE, VIDEO, jpeg(7), "upload", OWNER)));
  assert.deepEqual([await changes(), stored.size], [[], 0]);
  fb = { ...fb, refuse: false, storage: false };
  await here(() => applyUploaded(PAGE, VIDEO, jpeg(7), "upload", OWNER));
  assert.equal(sent.length, 1);
  const [c] = await changes();
  assert.deepEqual([c!.hasBefore, c!.hasAfter], [false, false]);
  await assert.rejects(here(() => putBackThumbnail(c!.id, OWNER)), /wasn't kept/);
});

test("a movie that isn't live yet is not measured", { skip }, async () => {
  await db.q("INSERT INTO batches (id, title, description, caption, page_id, workspace_id, status, fb_video_id) VALUES ('m', 'm', '', '', $1, $2, 'scheduled', $3)", [PAGE, FIRST_WORKSPACE, VIDEO]);
  await here(() => applyUploaded(PAGE, VIDEO, jpeg(7), "upload", OWNER));
  assert.deepEqual(await changes(), []);
});

test("with nothing from before, it says so at once", { skip }, async () => {
  await db.q("INSERT INTO posts (id, page_id, format, published_at, synced_at) VALUES ($1, $2, 'video', now() - interval '30 days', now())", [VIDEO, PAGE]);
  await here(() => applyUploaded(PAGE, VIDEO, jpeg(7), "upload", OWNER));
  assert.equal((await changes())[0]!.outcome, "no_before");
});

test("results are written once, from the Page's other videos, and stay", { skip }, async () => {
  await video(VIDEO, (d) => (d < 0 ? 210 : 240));
  for (const n of [1, 2, 3]) await video(`91${n}`, (d) => (d < 0 ? 100 : 83));
  await video("920", (d) => (d < 0 ? 100 : 900)); // its own thumbnail changed too, so it says nothing about fading
  await change(uuid(1));
  await change(uuid(2), "920", 9.5);
  await here(() => settleResults(PAGE));
  const first = (await changes()).find((c) => c.id === uuid(1))!;
  assert.deepEqual([first.outcome, first.percent, Math.round(first.expected!), first.latest], ["better", 38, 174, true]);
  await db.q("DELETE FROM video_views");
  await here(() => settleResults(PAGE));
  assert.equal((await changes()).find((c) => c.id === uuid(1))!.percent, 38);
});

test("the detail has the days on both sides and what was expected after", { skip }, async () => {
  await video(VIDEO, (d) => (d < 0 ? 210 : 240));
  for (const n of [1, 2, 3]) await video(`91${n}`, (d) => (d < 0 ? 100 : 83));
  await change(uuid(1));
  await here(() => settleResults(PAGE));
  const r = await here(() => thumbnailResult(uuid(1)));
  assert.equal(r!.days.length, 14);
  assert.deepEqual([Math.round(r!.days[1]!.views!), r!.days[1]!.expected, Math.round(r!.days[13]!.views!), Math.round(r!.days[13]!.expected!)], [210, null, 240, 174]);
});

test("a sync saves every counted video, and asks for a measured one it no longer lists", { skip }, async () => {
  await db.q("INSERT INTO posts (id, page_id, format, published_at, synced_at, views) VALUES ('1', $1, 'reel', now(), now(), 40), ('2', $1, 'video', now(), now(), NULL), ($2, $1, 'video', now() - interval '95 days', now() - interval '2 days', 900)", [PAGE, VIDEO]);
  await change(uuid(1), VIDEO, 2);
  await here(() => saveVideoViews(PAGE, "t", new Date(Date.now() - 60_000)));
  assert.deepEqual(await db.q("SELECT video_id, format, views FROM video_views ORDER BY video_id"), [
    { video_id: "1", format: "reel", views: 40 },
    { video_id: VIDEO, format: "video", views: 5000 },
  ]);
});

test("a kind is judged from three results, and one runaway video doesn't decide it", () => {
  const c = (kind: "artwork" | "upload" | "earlier", ratio: number | null) => ({ kind, percent: ratio === null ? null : Math.round((ratio - 1) * 100), after: ratio === null ? null : ratio * 100, expected: ratio === null ? null : 100 });
  const k = byKind([c("artwork", 1.2), c("artwork", 1.2), c("artwork", 10), c("upload", 2), c("upload", 2), c("upload", null), c("earlier", 9)]);
  assert.deepEqual(k.map((x) => [x.kind, x.results, x.percent]), [["artwork", 3, 143], ["frame_text", 0, null], ["frame", 0, null], ["upload", 2, null]]);
});

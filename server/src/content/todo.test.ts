import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import pg from "pg";
import { dropTestDatabase } from "../testDatabase.js";

/**
 * Content › To do checked against the platforms (Figma 110): where a waiting movie already is, what one press answers,
 * what a second press refuses, and "It's the same video". Against a stand-in Facebook; nothing leaves this computer and
 * nothing is posted. Needs TEST_DATABASE_URL (a throwaway local Postgres).
 */
const TEST_DB = process.env.TEST_DATABASE_URL;
if (TEST_DB && !/@?(localhost|127\.0\.0\.1)[:/]/.test(TEST_DB)) throw new Error("TEST_DATABASE_URL must be on this computer.");
const NAME = `content_todo_test_${process.pid}`;
const own = new URL(TEST_DB ?? "postgres://nobody@127.0.0.1:1/none");
own.pathname = `/${NAME}`;
Object.assign(process.env, {
  VERCEL: "",
  DATABASE_URL: own.href,
  TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString("base64"),
  CRON_SECRET: "cron",
  AI_GATEWAY_API_KEY: "test",
  APP_URL: "https://app.test",
  PRIVACY_URL: "https://policies.test/privacy",
  TERMS_URL: "https://policies.test/terms",
});
const skip = !TEST_DB && "needs TEST_DATABASE_URL";
const db = await import("../db.js");
const { q, one } = db;
const { config } = await import("../config.js");
const { encryptSecret } = await import("../security.js");
const { FIRST_WORKSPACE } = await import("../migrations/workspaces.js");
const { inWorkspace } = await import("../workspace.js");
const { listBatches } = await import("../batches/repository.js");
const { storeRead } = await import("./items.js");
const { checkPlace, postTo, sayIsSame, TodoError, todoStates, unsay } = await import("./todo.js");
type SeenCopy = import("./items.js").SeenCopy;
type Platform = import("./items.js").Platform;

const PAGE = "7300000001";
let channel = "";
let account = "";

// ---- The stand-in Facebook: lists what the test put there, and refuses anything that would post ----
let reels: object[] = [];
let asked: string[] = [];
const realFetch = globalThis.fetch;
async function standIn(input: unknown, init?: RequestInit): Promise<Response> {
  const url = new URL(String(input));
  // Google and Instagram are out of reach here: the check then rests on the last reading.
  if (url.hostname !== "graph.facebook.com" || !url.pathname.includes(PAGE)) return Response.json({ error: { message: "unreachable", code: 2 } }, { status: 503 });
  assert.equal(init?.method ?? "GET", "GET", "nothing is posted to Facebook");
  const path = url.pathname.replace(/^\/v\d+\.\d+\//, "");
  asked.push(path);
  if (path === `${PAGE}/video_reels`) return Response.json({ data: reels });
  if (path === `${PAGE}/videos`) return Response.json({ data: [] });
  return Response.json({ error: { message: "no", code: 100 } }, { status: 400 });
}

const seen = (externalId: string, more: Partial<SeenCopy> = {}): SeenCopy => ({ externalId, kind: "reel", title: `Title ${externalId}`, permalink: `https://example.test/${externalId}`, thumbnail: null, durationSec: 41, publishedAt: "2026-12-26T08:00:00.000Z", views: 10, likes: 2, comments: 1, batchId: null, fbVideoId: null, ...more });
const ws = <T>(fn: () => Promise<T>) => inWorkspace(FIRST_WORKSPACE, fn);
const store = (platform: Platform, copies: SeenCopy[]) => ws(() => storeRead(PAGE, { platform, ref: platform === "youtube" ? channel : platform === "instagram" ? account : null, copies, complete: true }));
const states = () => ws(async () => (await todoStates(PAGE, await listBatches())).movies);
const marks = async (id: string) => Object.fromEntries((await states())[id]!.places.map((p) => [p.place, p.mark]));
async function movie(id: string, title: string, more: { seconds?: number; width?: number; height?: number; status?: string; video?: string | null; caption?: string } = {}) {
  await q(
    "INSERT INTO batches (id, title, page_id, workspace_id, format, status, video_path, video_bytes, duration_sec, width, height, caption) VALUES ($1, $2, $3, $4, 'reel', $5, $6, 1000, $7, $8, $9, $10)",
    [id, title, PAGE, FIRST_WORKSPACE, more.status ?? "new", more.video === undefined ? `videos/${id}.mp4` : more.video, more.seconds ?? 58, more.width ?? 1080, more.height ?? 1920, more.caption ?? "A caption"],
  );
}
const refused = async (fn: () => Promise<unknown>) => {
  try {
    await fn();
  } catch (e) {
    assert.ok(e instanceof TodoError, String(e));
    return e;
  }
  assert.fail("it was not refused");
};

before(async () => {
  if (skip) return;
  const admin = new pg.Client({ connectionString: TEST_DB });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${NAME}`);
  await admin.end();
  await db.ready();
  await q("INSERT INTO pages (id, name, token_enc, workspace_id) VALUES ($1, 'Mr. Test', $2, $3)", [PAGE, encryptSecret("page-token"), FIRST_WORKSPACE]);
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
  Object.assign(config.youtube, { on: true, workspaces: "all" });
  Object.assign(config.instagram, { on: true, workspaces: "all" });
  reels = [];
  asked = [];
  for (const t of ["content_links", "content_items", "youtube_channels", "instagram_accounts", "batches"]) await q(`DELETE FROM ${t}`);
  channel = (await one<{ id: string }>("INSERT INTO youtube_channels (workspace_id, page_id, channel_id, title, refresh_token_enc, made_for_kids, synthetic_media) VALUES ($1, $2, 'UC1', 'Channel', $3, false, false) RETURNING id", [FIRST_WORKSPACE, PAGE, encryptSecret("refresh")]))!.id;
  account = (await one<{ id: string }>("INSERT INTO instagram_accounts (workspace_id, page_id, ig_id, username, ai_generated) VALUES ($1, $2, '178400001', 'mrtest', false) RETURNING id", [FIRST_WORKSPACE, PAGE]))!.id;
});

test("a waiting movie that is nowhere can go everywhere the Page is connected", { skip }, async () => {
  await movie("m1", "How Did Wallabies Reach This Island?");
  assert.deepEqual(await marks("m1"), { facebook: "go", youtube: "go", instagram: "go" });
  await q("DELETE FROM youtube_channels");
  assert.deepEqual(await marks("m1"), { facebook: "go", instagram: "go" }, "no channel, no YouTube button");
  Object.assign(config.instagram, { on: false });
  assert.deepEqual(await marks("m1"), { facebook: "go" }, "Instagram switched off");
});

test("only movies that wait are listed, and one that can't be posted yet has no buttons", { skip }, async () => {
  await movie("out", "Already out", { status: "published" });
  await movie("later", "Has a time", { status: "scheduled" });
  await movie("empty", "No video yet", { video: null });
  const s = await states();
  assert.deepEqual(Object.keys(s), ["empty"]);
  assert.deepEqual(s.empty, { places: [], note: null });
});

test("a wide movie is never offered for Facebook", { skip }, async () => {
  await movie("wide", "Why Was the Sideways Smiley Invented?", { width: 1920, height: 1080, seconds: 492 });
  const s = (await states()).wide!;
  assert.deepEqual(s.places.map((p) => p.place), ["youtube", "instagram"]);
  assert.equal(s.note, "Wide: not for Facebook");
  const e = await refused(() => ws(() => postTo("wide", ["facebook"], [])));
  assert.equal(e.answer?.kind, "notReady");
  assert.deepEqual(asked.filter((p) => !p.endsWith("/video_reels") && !p.endsWith("/videos")), [], "and nothing was sent");
});

test("what this app sent to YouTube shows as there, on its way, or with a time", { skip }, async () => {
  await movie("m1", "What Was the First .com Name?");
  const upload = (status: string, more = "") =>
    q(`INSERT INTO youtube_uploads (workspace_id, channel_ref, batch_id, title, description, visibility, made_for_kids, synthetic_media, status, alone, keep_until${more ? ", youtube_id, publish_at" : ""})
       VALUES ($1, $2, 'm1', 'T', '', 'public', false, false, $3, true, now() + interval '7 days'${more})`, [FIRST_WORKSPACE, channel, status]);
  await upload("done", ", 'abc123', NULL");
  let s = (await states()).m1!.places.find((p) => p.place === "youtube")!;
  assert.equal(s.mark, "done");
  assert.equal(s.url, "https://www.youtube.com/watch?v=abc123");
  assert.equal(s.linked, false);
  await q("DELETE FROM youtube_uploads");
  await upload("uploading");
  assert.equal((await marks("m1")).youtube, "sending");
  await q("DELETE FROM youtube_uploads");
  await upload("queued", ", NULL, now() + interval '2 days'");
  s = (await states()).m1!.places.find((p) => p.place === "youtube")!;
  assert.equal(s.mark, "later");
  assert.ok(s.at && Date.parse(s.at) > Date.now());
  await q("UPDATE youtube_uploads SET status = 'failed'");
  s = (await states()).m1!.places.find((p) => p.place === "youtube")!;
  assert.deepEqual([s.mark, s.failed], ["go", true], "one that failed can be sent again");
  await q("UPDATE youtube_uploads SET last_part_sent = true, publish_at = NULL");
  assert.equal((await marks("m1")).youtube, "sending", "unless the video may be there after all");
});

test("a post with the same title and length looks posted; the same title alone does not", { skip }, async () => {
  await movie("m1", "What Is Hiding in Moon Dust?", { seconds: 62 });
  await store("facebook", [seen("901", { title: "what is hiding in moon dust", durationSec: 62.3, fbVideoId: "901" }), seen("902", { title: "Something else", fbVideoId: "902" })]);
  await store("youtube", [seen("yt1", { title: "What Is Hiding in Moon Dust?", durationSec: 480, kind: "video" })]);
  const s = (await states()).m1!.places;
  assert.equal(s[0]!.mark, "maybe");
  assert.equal(s[0]!.found?.id, "901");
  assert.equal(s[1]!.mark, "go", "the long version on YouTube is another video");
});

test("a copy the platform lists that is tied to the movie counts as there", { skip }, async () => {
  await movie("m1", "A movie");
  await store("instagram", [seen("ig1", { batchId: "m1", title: "Anything" })]);
  const s = (await states()).m1!.places.find((p) => p.place === "instagram")!;
  assert.equal(s.mark, "done");
  assert.equal(s.url, "https://example.test/ig1");
});

test("“It’s the same video” counts the movie as posted there, and can be taken back", { skip }, async () => {
  await movie("m1", "What Is Hiding in Moon Dust?", { seconds: 62 });
  await movie("m2", "Another movie");
  await store("facebook", [seen("901", { title: "What Is Hiding in Moon Dust?", durationSec: 62, fbVideoId: "901" })]);
  await store("instagram", [seen("ig2", { batchId: "m2" })]);
  reels = [{ id: "901", title: "What Is Hiding in Moon Dust?", length: 62, created_time: "2026-12-26T08:00:00+0000", permalink_url: "/reel/901" }];
  await ws(() => sayIsSame("m1", "facebook", "901"));
  const s = (await states()).m1!.places[0]!;
  assert.deepEqual([s.mark, s.linked], ["done", true]);
  const e = await refused(() => ws(() => postTo("m1", ["facebook"], ["facebook"])));
  assert.equal(e.answer?.kind, "there", "posting anyway does not get past it");
  await refused(() => ws(() => sayIsSame("m1", "facebook", "nope")));
  await refused(() => ws(() => sayIsSame("m1", "instagram", "ig2")));
  await ws(() => unsay("m1", "facebook"));
  assert.equal((await marks("m1")).facebook, "maybe");
});

test("one press reads Facebook now and answers: clear, the same video, a similar story, or not ready", { skip }, async () => {
  await movie("m1", "How Did Wallabies Reach This Island?", { seconds: 58 });
  let a = await ws(() => checkPlace("m1", "facebook"));
  assert.deepEqual([a.kind, a.live], ["clear", true]);
  assert.ok(a.kind === "clear" && a.line.includes("Reel on Mr. Test"));
  assert.ok(asked.includes(`${PAGE}/video_reels`), "Facebook's list was read for it");

  // It appeared on the Page meanwhile, posted from somewhere else: the press finds it without waiting for the hourly round.
  reels = [{ id: "950", title: "How did wallabies reach this island", length: 58.2, created_time: "2026-12-30T08:00:00+0000", permalink_url: "/reel/950" }];
  a = await ws(() => checkPlace("m1", "facebook"));
  assert.equal(a.kind, "same");
  assert.ok(a.kind === "same" && a.found.id === "950");

  reels = [{ id: "951", title: "Wallabies reach a remote island: the full story", length: 300, created_time: "2026-12-29T08:00:00+0000", permalink_url: "/reel/951" }];
  await q("DELETE FROM content_items");
  a = await ws(() => checkPlace("m1", "facebook"));
  assert.equal(a.kind, "similar");

  reels = [];
  await q("DELETE FROM content_items");
  await q("UPDATE batches SET caption = ''");
  a = await ws(() => checkPlace("m1", "facebook"));
  assert.ok(a.kind === "notReady" && a.reason.includes("caption"));
});

test("a similar story on another platform, or among this app's scheduled movies, is found too", { skip }, async () => {
  await movie("m1", "What Is Hiding in Moon Dust?");
  await movie("m0", "Moon dust is hiding something strange", { status: "scheduled" });
  let a = await ws(() => checkPlace("m1", "facebook"));
  assert.ok(a.kind === "similar" && a.found.title === "Moon dust is hiding something strange");
  await q("DELETE FROM batches WHERE id = 'm0'");
  await store("youtube", [seen("yt9", { title: "Moon dust: what is hiding in it", kind: "short" })]);
  a = await ws(() => checkPlace("m1", "facebook"));
  assert.ok(a.kind === "similar" && a.found.place === "youtube");
});

test("the second press checks again and posts nothing when something was found, unless told to post anyway", { skip }, async () => {
  await movie("m1", "What Is Hiding in Moon Dust?", { seconds: 62 });
  reels = [{ id: "960", title: "What Is Hiding in Moon Dust?", length: 62, created_time: "2026-12-30T08:00:00+0000", permalink_url: "/reel/960" }];
  const e = await refused(() => ws(() => postTo("m1", ["facebook"], [])));
  assert.equal(e.status, 409);
  assert.equal(e.answer?.kind, "same");
  assert.equal((await one<{ status: string }>("SELECT status FROM batches WHERE id = 'm1'"))!.status, "new", "the movie was not touched");
});

test("YouTube and Instagram wait for their saved answers", { skip }, async () => {
  await movie("m1", "A movie");
  await q("UPDATE youtube_channels SET made_for_kids = NULL");
  await q("UPDATE instagram_accounts SET ai_generated = NULL");
  const yt = await ws(() => checkPlace("m1", "youtube"));
  assert.ok(yt.kind === "notReady" && yt.reason.includes("two questions"), JSON.stringify(yt));
  const ig = await ws(() => checkPlace("m1", "instagram"));
  assert.ok(ig.kind === "notReady" && ig.reason.includes("AI"));
  await q("UPDATE youtube_channels SET made_for_kids = false");
  const clear = await ws(() => checkPlace("m1", "youtube"));
  assert.ok(clear.kind === "clear" && clear.line.startsWith("Private · Not made for kids · No AI label"), clear.kind === "clear" ? clear.line : clear.kind);
  assert.equal(clear.live, false, "the stand-in has no YouTube: the answer rests on the last reading, and says so");
});

test("a movie that is already out, or has no Page, is refused", { skip }, async () => {
  await movie("out", "Already out", { status: "published" });
  assert.match((await refused(() => ws(() => checkPlace("out", "facebook")))).message, /already published/);
  assert.equal((await refused(() => ws(() => checkPlace("nope", "facebook")))).status, 404);
});

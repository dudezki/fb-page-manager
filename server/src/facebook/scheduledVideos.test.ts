import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { dropTestDatabase } from "../testDatabase.js";
import pg from "pg";

/** Scheduled movies: the list, and Post now against a stand-in Facebook. Needs TEST_DATABASE_URL (a throwaway local Postgres). */
const TEST_DB = process.env.TEST_DATABASE_URL;
if (TEST_DB && !/@?(localhost|127\.0\.0\.1)[:/]/.test(TEST_DB)) throw new Error("TEST_DATABASE_URL must be on this computer.");
const NAME = `scheduled_test_${process.pid}`;
const own = new URL(TEST_DB ?? "postgres://nobody@127.0.0.1:1/none");
own.pathname = `/${NAME}`;
Object.assign(process.env, { VERCEL: "", DATABASE_URL: own.href, TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString("base64"), POST_NOW_CHECK_MS: "5" });
const skip = !TEST_DB && "needs TEST_DATABASE_URL";

const db = await import("../db.js");
const { FIRST_WORKSPACE } = await import("../migrations/workspaces.js");
const { inWorkspace } = await import("../workspace.js");
const { heldState, listScheduledVideos, postScheduledNow } = await import("./scheduledVideos.js");
const PAGE = "7100000001";
const here = <T>(fn: () => Promise<T>) => inWorkspace(FIRST_WORKSPACE, fn);

const realFetch = globalThis.fetch;
/** What Facebook says about the video, whether it takes the post, and whether taking it really publishes. */
let fb = { state: "scheduled", refuse: false, works: true };
let posts: string[] = [];

async function movie(id: string, o: { format?: string; status?: string; minutes?: number; thumb?: string | null } = {}) {
  await db.q(
    `INSERT INTO batches (id, title, description, caption, page_id, workspace_id, format, status, fb_video_id, scheduled_for, thumb_path)
     VALUES ($1, $1, '', '', $2, $3, $4, $5, $6, now() + $7 * interval '1 minute', $8)`,
    [id, PAGE, FIRST_WORKSPACE, o.format ?? "video", o.status ?? "scheduled", `9${id.replace(/\D/g, "")}`, o.minutes ?? 60, o.thumb === undefined ? "a.jpg" : o.thumb],
  );
}
const row = async (id: string) => (await db.one<{ status: string; scheduled_for: Date | null; upload_lease_until: Date | null }>("SELECT status, scheduled_for, upload_lease_until FROM batches WHERE id = $1", [id]))!;

before(async () => {
  if (!TEST_DB) return;
  const admin = new pg.Client({ connectionString: TEST_DB });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${NAME}`);
  await admin.end();
  await db.ready();
  const { encryptSecret } = await import("../security.js");
  await db.q("INSERT INTO pages (id, name, token_enc, workspace_id) VALUES ($1, 'Page', $2, $3)", [PAGE, encryptSecret("t"), FIRST_WORKSPACE]);
  globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
    if (init?.method === "POST") {
      posts.push(`${new URL(String(url)).pathname.replace(/^\/v[\d.]+/, "")} ${String(init.body)}`);
      if (fb.refuse) return Response.json({ error: { message: "Can't do that", code: 100 } }, { status: 400 });
      if (fb.works) fb.state = "published";
      return Response.json({ success: true });
    }
    return Response.json({ status: { publishing_phase: { publish_status: fb.state } }, permalink_url: "/watch/1", picture: "https://x.fbcdn.net/p.jpg" });
  }) as typeof fetch;
});
beforeEach(async () => {
  fb = { state: "scheduled", refuse: false, works: true };
  posts = [];
  if (TEST_DB) await db.q("DELETE FROM batches");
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

test("only a clear answer from Facebook counts", () => {
  const said = (publish_status?: string) => heldState({ status: { publishing_phase: { publish_status } } });
  assert.deepEqual([said("published"), said("PUBLISHED"), said("scheduled"), said("draft"), said("new"), said(), heldState({})], ["published", "published", "scheduled", "scheduled", "unknown", "unknown", "unknown"]);
});

test("lists what is still to come, soonest first; Videos has the Reels too", { skip }, async () => {
  await movie("m1", { minutes: 90 });
  await movie("m2", { minutes: 30, thumb: null });
  await movie("m3", { minutes: -5 });
  await movie("m4", { status: "published" });
  await movie("m5", { format: "reel" });
  const videos = await here(() => listScheduledVideos(PAGE, "video"));
  assert.deepEqual(videos.map((v) => [v.batchId, v.id]), [["m2", "92"], ["m5", "95"], ["m1", "91"]]);
  assert.deepEqual(videos.map((v) => v.kind), ["video", "reel", "video"]);
  assert.equal(videos[0]!.thumbnail, "https://x.fbcdn.net/p.jpg");
  assert.match(videos[2]!.thumbnail!, /^\/api\/batches\/m1\/thumbnail\?v=/);
  assert.deepEqual((await here(() => listScheduledVideos(PAGE, "reel"))).map((v) => v.batchId), ["m5"]);
});

test("posts a video and a Reel, each its own way", { skip }, async () => {
  await movie("m1");
  const done = await here(() => postScheduledNow("m1"));
  assert.deepEqual([done.status, done.scheduledFor, done.fbPermalink], ["published", null, "https://www.facebook.com/watch/1"]);
  assert.deepEqual(posts, ["/91 published=true"]);
  fb.state = "scheduled";
  await movie("m2", { format: "reel" });
  await here(() => postScheduledNow("m2"));
  assert.equal(posts[1], `/${PAGE}/video_reels upload_phase=finish&video_id=92&video_state=PUBLISHED`);
  assert.equal((await row("m2")).status, "published");
});

test("stays scheduled when Facebook refuses, or says yes without publishing", { skip }, async () => {
  await movie("m1");
  for (const [answer, says] of [[{ refuse: true }, /still scheduled/], [{ works: false }, /hasn't confirmed/]] as const) {
    fb = { state: "scheduled", refuse: false, works: true, ...answer };
    await assert.rejects(here(() => postScheduledNow("m1")), says);
    const r = await row("m1");
    assert.deepEqual([r.status, r.scheduled_for !== null, r.upload_lease_until], ["scheduled", true, null]);
  }
});

test("one already live is only recorded, not posted again", { skip }, async () => {
  await movie("m1");
  fb.state = "published";
  assert.equal((await here(() => postScheduledNow("m1"))).status, "published");
  assert.deepEqual(posts, []);
});

test("two presses post once; the last minutes and unscheduled movies are refused", { skip }, async () => {
  await movie("m1");
  const both = await Promise.allSettled([here(() => postScheduledNow("m1")), here(() => postScheduledNow("m1"))]);
  assert.deepEqual(both.map((r) => r.status).sort(), ["fulfilled", "rejected"]);
  assert.equal(posts.length, 1);
  await movie("m2", { minutes: 2 });
  await assert.rejects(here(() => postScheduledNow("m2")), /about to go live/);
  await movie("m3", { status: "failed" });
  await assert.rejects(here(() => postScheduledNow("m3")), /isn't scheduled/);
  await assert.rejects(here(() => postScheduledNow("nope")), /not found/);
  assert.equal(posts.length, 1);
});

import assert from "node:assert/strict";
import { test } from "node:test";

/**
 * Post automation from its schedule to the drafts it leaves. The AI is a stand-in. Needs TEST_DATABASE_URL: a throwaway
 * local Postgres. Never point it at a real database: the test writes to it.
 */
const TEST_DB = process.env.TEST_DATABASE_URL;
if (TEST_DB && !/@?(localhost|127\.0\.0\.1)[:/]/.test(TEST_DB)) throw new Error("TEST_DATABASE_URL must be on this computer.");
process.env.VERCEL ??= "1"; // don't load .env
process.env.DATABASE_URL = TEST_DB ?? "postgres://nobody@127.0.0.1:1/none";
process.env.TOKEN_ENCRYPTION_KEY = Buffer.alloc(32, 1).toString("base64");

const [PAGE, OTHER] = ["9201", "9202"];
const USER = "00000000-0000-4000-8000-000000000002";
const CHARACTER = "00000000-0000-4000-8000-0000000000c1";

test("plans a week on its schedule, as drafts", { skip: !TEST_DB && "needs TEST_DATABASE_URL" }, async (t) => {
  const { q, one, pool, ready } = await import("../db.js");
  const { getPostAutomation, pausePosts, postOverview, resumePosts, runDuePosts, runNow, savePostAutomation } = await import("./postAutomation.js");
  const { requestContext } = await import("../spend/context.js");
  const { FIRST_WORKSPACE } = await import("../migrations/workspaces.js");
  requestContext.enterWith({ userId: null, workspaceId: FIRST_WORKSPACE });
  await ready();
  const clean = () => q("DELETE FROM pages WHERE id = ANY($1::text[])", [[PAGE, OTHER]]);
  t.after(async () => {
    await clean();
    await pool.end();
  });
  await clean();
  await q("INSERT INTO users (id, email, name, role, status) VALUES ($1, 'planner@example.test', 'Planner', 'contributor', 'active') ON CONFLICT DO NOTHING", [USER]);
  for (const id of [PAGE, OTHER])
    await q("INSERT INTO pages (id, name, token_enc, settings) VALUES ($1, 'Page', 'x', $2)", [id, JSON.stringify({ aiProvider: "ollama", aiModel: "stand-in", persona: "A cheerful baker." })]);
  await q("INSERT INTO characters (id, page_id, name) VALUES ($1, $2, 'Mia')", [CHARACTER, PAGE]);

  let calls = 0;
  let down = false;
  const WORDS = ["Rooftop", "Bakery", "Harbour", "Library", "Market", "Garden", "Bridge", "Studio", "Tram", "Kitchen", "Forest", "Museum"];
  let n = 0;
  t.mock.method(globalThis, "fetch", async (_url: string | URL, init: { body: string }) => {
    calls++;
    if (down) return new Response("no", { status: 400 });
    const slots = [...(JSON.parse(init.body).messages[1].content as string).split("Times to fill:")[1]!.matchAll(/^(\d+)\. /gm)].map((m) => Number(m[1]));
    const ideas = slots.map((slot) => ({ slot, title: `${WORDS[n++ % WORDS.length]} ${n}`, scene: "She smiles at the camera.", shot: "", mood: "", place: "", environment: "", outfit: "", colour: "", caption: "Good morning!", hashtags: ["#hi"] }));
    return Response.json({ message: { content: JSON.stringify({ ideas }) } });
  });
  const drafts = () => q<{ status: string; image_id: string | null; planned_for: Date }>("SELECT status, image_id, planned_for FROM photo_posts WHERE page_id = $1 ORDER BY planned_for", [PAGE]);
  /** Its hour came round an hour ago, and it was switched on two days ago. */
  const makeDue = async () => {
    const at = new Date(Date.now() - 3600_000);
    const tz = (await getPostAutomation(PAGE)).timezone;
    const { zonedParts } = await import("../analytics/time.js");
    const p = zonedParts(at, tz);
    await q("UPDATE post_automations SET weekday = $2, hour = $3, armed_at = now() - interval '2 days', last_run_at = NULL WHERE page_id = $1", [PAGE, p.weekday, p.hour]);
  };
  const base = { enabled: true, weekday: 0, hour: 18, posts: 3, characterId: CHARACTER, steer: "No beach." };

  await t.test("it needs a character of this Page", async () => {
    await assert.rejects(savePostAutomation(PAGE, { ...base, characterId: null }, USER), /Choose a character/);
    await assert.rejects(savePostAutomation(OTHER, base, USER), /Choose a character/);
    await assert.rejects(savePostAutomation(OTHER, { ...base, enabled: false }, USER), /not found/);
  });

  await t.test("nothing runs before its time, while paused, or when off", async () => {
    await savePostAutomation(PAGE, base, USER);
    await q("UPDATE post_automations SET armed_at = now() + interval '1 minute' WHERE page_id = $1", [PAGE]);
    assert.deepEqual(await runDuePosts(), { planned: 0, failed: 0 });
    await makeDue();
    await pausePosts([PAGE], USER);
    assert.equal((await getPostAutomation(PAGE)).paused?.by, "Planner");
    assert.deepEqual(await runDuePosts(), { planned: 0, failed: 0 });
    await resumePosts(PAGE);
    assert.deepEqual(await runDuePosts(), { planned: 0, failed: 0 }, "a time missed while paused is not made up for");
    await makeDue();
    await q("UPDATE post_automations SET enabled = false WHERE page_id = $1", [PAGE]);
    assert.deepEqual(await runDuePosts(), { planned: 0, failed: 0 });
    assert.equal(calls, 0);
  });

  await t.test("when due it leaves drafts without photos, once, even with two jobs at the same time", async () => {
    await q("UPDATE post_automations SET enabled = true WHERE page_id = $1", [PAGE]);
    await makeDue();
    const both = await Promise.all([runDuePosts(), runDuePosts()]);
    assert.equal(both[0].planned + both[1].planned, 1);
    assert.deepEqual(await runDuePosts(), { planned: 0, failed: 0 });
    const rows = await drafts();
    assert.equal(rows.length, 3);
    assert.ok(rows.every((r) => r.status === "draft" && r.image_id === null && r.planned_for > new Date()));
    assert.equal(calls, 1);
    const line = (await postOverview([PAGE, OTHER], new Date(0)))[PAGE]!;
    assert.deepEqual([line.waiting, line.running, line.problem], [3, false, null]);
    assert.ok(line.lastRunAt);
    assert.equal((await getPostAutomation(PAGE)).open?.drafts, 3);
    assert.equal((await one<{ created_by: string }>("SELECT created_by FROM week_plans WHERE page_id = $1", [PAGE]))?.created_by, USER);
  });

  await t.test("it tops the week up instead of adding a second set", async () => {
    await makeDue();
    assert.deepEqual(await runDuePosts(), { planned: 0, failed: 0 });
    assert.equal(calls, 1, "a full week costs nothing");
    await assert.rejects(runNow(PAGE, { posts: 3, characterId: CHARACTER, steer: "" }, USER, new AbortController().signal), /already have their posts/);
    await runNow(PAGE, { posts: 5, characterId: CHARACTER, steer: "" }, USER, new AbortController().signal);
    const days = (await drafts()).map((d) => d.planned_for.toISOString().slice(0, 10));
    assert.equal(days.length, 5);
  });

  await t.test("a failed run says why, saves nothing and isn't tried again", async () => {
    await q("DELETE FROM photo_posts WHERE page_id = $1", [PAGE]);
    await makeDue();
    down = true;
    const before = calls;
    assert.deepEqual(await runDuePosts(), { planned: 0, failed: 1 });
    const spent = calls;
    assert.ok(spent > before);
    assert.deepEqual(await runDuePosts(), { planned: 0, failed: 0 });
    assert.equal(calls, spent);
    assert.ok((await getPostAutomation(PAGE)).problem);
    assert.equal((await drafts()).length, 0);
    down = false;
    await runNow(PAGE, { posts: 2, characterId: CHARACTER, steer: "" }, USER, new AbortController().signal);
    assert.equal((await getPostAutomation(PAGE)).problem, null);
  });

  await t.test("a deleted character shows on the line", async () => {
    await q("DELETE FROM characters WHERE id = $1", [CHARACTER]);
    assert.equal((await postOverview([PAGE], new Date(0)))[PAGE]!.problem, "choose a character");
  });
});

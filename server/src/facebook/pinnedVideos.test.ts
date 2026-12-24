import assert from "node:assert/strict";
import { test } from "node:test";
import { dropTestDatabase } from "../testDatabase.js";

const TEST_DB = process.env.TEST_DATABASE_URL;
const own = new URL(TEST_DB ?? "postgres://nobody@127.0.0.1:1/none");
own.pathname = `/pins_test_${process.pid}`;
Object.assign(process.env, { VERCEL: "", DATABASE_URL: own.href, TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString("base64") });

test("pins lead with the last one, per list, and skip videos Facebook no longer has", { skip: !TEST_DB && "needs TEST_DATABASE_URL" }, async (t) => {
  const { default: pg } = await import("pg");
  const admin = new pg.Client({ connectionString: TEST_DB });
  await admin.connect();
  await admin.query(`CREATE DATABASE pins_test_${process.pid}`);
  const db = await import("../db.js");
  const realFetch = globalThis.fetch;
  t.after(async () => {
    globalThis.fetch = realFetch;
    await db.pool.end();
    await dropTestDatabase(admin, `pins_test_${process.pid}`);
    await admin.end();
  });
  await db.ready();
  const { encryptSecret } = await import("../security.js");
  const { FIRST_WORKSPACE } = await import("../migrations/workspaces.js");
  const { inWorkspace } = await import("../workspace.js");
  const { pinnedVideos, pinVideo, unpinVideo } = await import("./pinnedVideos.js");
  await db.q("INSERT INTO pages (id, name, token_enc, workspace_id) VALUES ('71', 'Page', $1, $2)", [encryptSecret("t"), FIRST_WORKSPACE]);
  const user = "00000000-0000-4000-8000-0000000000aa";
  await db.q("INSERT INTO users (id, email, role) VALUES ($1, 'o@test', 'owner')", [user]);

  const gone = new Set<string>();
  let refuseThumbnails = false;
  let down = false;
  globalThis.fetch = (async (url: unknown) => {
    const u = new URL(String(url));
    const id = u.pathname.split("/").at(-1)!;
    if (down) return Response.json({ error: { message: "slow down", code: 4 } }, { status: 400 });
    if (gone.has(id) || (refuseThumbnails && u.searchParams.get("fields")!.includes("thumbnails"))) return Response.json({ error: { message: "no", code: 100 } }, { status: 400 });
    return Response.json({ id, title: `Video ${id}`, picture: "https://p", from: { id: id === "90009" ? "72" : "71" } });
  }) as typeof fetch;

  await inWorkspace(FIRST_WORKSPACE, async () => {
    const reels = async () => (await pinnedVideos("71", "reel")).videos.map((v) => v.id);
    assert.deepEqual(await pinnedVideos("71", "reel"), { pins: [], videos: [] });
    for (const id of ["10001", "10002", "10003"]) await pinVideo("71", id, "reel", user);
    await pinVideo("71", "10002", "video", user);
    assert.deepEqual(await reels(), ["10003", "10002", "10001"]);
    await pinVideo("71", "10001", "reel", user);
    assert.deepEqual(await reels(), ["10003", "10002", "10001"], "pinning a pinned video changes nothing");
    assert.deepEqual((await pinnedVideos("71", "video")).videos.map((v) => [v.id, v.kind]), [["10002", "video"]]);
    const everything = await pinnedVideos("71");
    assert.equal(everything.pins.length, 4);
    assert.deepEqual(everything.videos, [], "All asks Facebook for nothing");

    refuseThumbnails = true;
    assert.deepEqual(await reels(), ["10003", "10002", "10001"], "a refused field asks for less");
    gone.add("10003");
    assert.deepEqual(await reels(), ["10002", "10001"]);
    gone.clear();
    assert.deepEqual(await reels(), ["10003", "10002", "10001"], "the pin was kept");
    down = true;
    await assert.rejects(reels());
    down = false;

    await assert.rejects(pinVideo("71", "90009", "reel", user), /different Page/);
    await unpinVideo("71", "10002", "reel");
    assert.deepEqual((await pinnedVideos("71")).pins.filter((p) => p.videoId === "10002"), [{ videoId: "10002", kind: "video" }]);
    await pinVideo("71", "10002", "reel", user);
    assert.equal((await reels())[0], "10002", "pinned again, it leads");
    await unpinVideo("71", "10002");
    assert.ok(!(await pinnedVideos("71")).pins.some((p) => p.videoId === "10002"), "unpinned from both lists");
  });
});

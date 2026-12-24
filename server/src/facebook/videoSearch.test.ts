import assert from "node:assert/strict";
import { test } from "node:test";

const TEST_DB = process.env.TEST_DATABASE_URL;
const own = new URL(TEST_DB ?? "postgres://nobody@127.0.0.1:1/none");
own.pathname = `/vsearch_test_${process.pid}`;
Object.assign(process.env, { VERCEL: "", DATABASE_URL: own.href, TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString("base64") });

test("words are compared without case, accents or styled letters", async () => {
  const { fold, wordsOf } = await import("./videoSearch.js");
  assert.equal(fold("Café SEÑORITA 𝗗𝗮𝗻𝗰𝗲"), "cafe senorita dance");
  assert.deepEqual(wordsOf("  Golden   Gate "), ["golden", "gate"]);
});

test("searches one batch of older videos and says where the next starts", { skip: !TEST_DB && "needs TEST_DATABASE_URL" }, async (t) => {
  const { default: pg } = await import("pg");
  const admin = new pg.Client({ connectionString: TEST_DB });
  await admin.connect();
  await admin.query(`CREATE DATABASE vsearch_test_${process.pid}`);
  const db = await import("../db.js");
  const realFetch = globalThis.fetch;
  t.after(async () => {
    globalThis.fetch = realFetch;
    await db.pool.end();
    // The pool's connections may still be closing; cutting them off would fail the test.
    for (let i = 0; i < 50 && (await admin.query("SELECT 1 FROM pg_stat_activity WHERE datname = $1", [`vsearch_test_${process.pid}`])).rowCount; i++) await new Promise((r) => setTimeout(r, 20));
    await admin.query(`DROP DATABASE vsearch_test_${process.pid} WITH (FORCE)`);
    await admin.end();
  });
  await db.ready();
  const { encryptSecret } = await import("../security.js");
  const { FIRST_WORKSPACE } = await import("../migrations/workspaces.js");
  const { inWorkspace } = await import("../workspace.js");
  const { searchVideos } = await import("./videoSearch.js");
  await db.q("INSERT INTO pages (id, name, token_enc, workspace_id) VALUES ('71', 'Page', $1, $2)", [encryptSecret("t"), FIRST_WORKSPACE]);

  const list = [
    { id: "1", title: "Harbor lights", created_time: "2026-03-05T00:00:00+0000" },
    { id: "2", title: "Golden hour", description: "At the old gate", created_time: "2026-03-01T00:00:00+0000" },
    { id: "3", description: "GÓLDEN gate, again", created_time: "2026-03-03T00:00:00+0000" },
  ];
  const asked: { path: string; limit: string | null; after: string | null }[] = [];
  let tooMuch = false;
  let refuse = 0;
  let down = false;
  globalThis.fetch = (async (url: unknown) => {
    const u = new URL(String(url));
    const last = u.pathname.split("/").at(-1)!;
    const no = (code: number) => Response.json({ error: { message: "no", code } }, { status: 400 });
    if (last === "videos" || last === "video_reels") {
      asked.push({ path: last, limit: u.searchParams.get("limit"), after: u.searchParams.get("after") });
      if (down) return no(4);
      if (tooMuch && u.searchParams.get("limit") === "100") return no(1);
      return Response.json({ data: list, paging: { cursors: { after: "c9" }, next: "https://more" } });
    }
    if (refuse-- > 0) return no(100);
    return Response.json({ ...list.find((v) => v.id === last), picture: `https://p/${last}`, length: 20 });
  }) as typeof fetch;

  await inWorkspace(FIRST_WORKSPACE, async () => {
    const r = await searchVideos("71", "reel", "Golden GATE", "c1");
    assert.deepEqual(r.videos.map((v) => [v.id, v.kind, v.thumbnail]), [["2", "reel", "https://p/2"], ["3", "reel", "https://p/3"]]);
    assert.deepEqual([r.checked, r.oldest, r.next], [["1", "2", "3"], "2026-03-01T00:00:00.000Z", "c9"]);
    assert.deepEqual(asked, [{ path: "video_reels", limit: "100", after: "c1" }]);

    assert.deepEqual((await searchVideos("71", "video", "nothing here")).videos, []);
    tooMuch = true;
    assert.equal((await searchVideos("71", "video", "harbor")).videos.length, 1, "asks for a smaller batch");
    assert.equal(asked.at(-1)!.limit, "25");
    refuse = 3;
    assert.deepEqual((await searchVideos("71", "video", "harbor")).videos.map((v) => [v.title, v.thumbnail]), [["Harbor lights", null]], "a match is listed without its picture");
    down = true;
    await assert.rejects(searchVideos("71", "video", "harbor"), { status: 502 });
    await assert.rejects(searchVideos("71", "video", "  "), { status: 400 });
  });
});

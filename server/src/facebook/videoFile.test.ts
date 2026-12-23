import assert from "node:assert/strict";
import { test } from "node:test";

/** Needs TEST_DATABASE_URL: a throwaway local Postgres. Never point it at a real database: the test writes to it. */
const TEST_DB = process.env.TEST_DATABASE_URL;
if (TEST_DB && !/@?(localhost|127\.0\.0\.1)[:/]/.test(TEST_DB)) throw new Error("TEST_DATABASE_URL must be on this computer.");
process.env.VERCEL ??= "1"; // don't load .env
process.env.DATABASE_URL = TEST_DB ?? "postgres://nobody@127.0.0.1:1/none";
process.env.TOKEN_ENCRYPTION_KEY = Buffer.alloc(32, 1).toString("base64");

const PAGE = "9302";
const MB = 1024 ** 2;

test("asks for one piece of at most 4 MB, whatever the player sends", async () => {
  const { pieceOf } = await import("./videoFile.js");
  assert.equal(pieceOf(undefined), `bytes=0-${4 * MB - 1}`);
  assert.equal(pieceOf("bytes=0-"), `bytes=0-${4 * MB - 1}`);
  assert.equal(pieceOf("bytes=100-199"), "bytes=100-199");
  assert.equal(pieceOf(`bytes=100-${50 * MB}`), `bytes=100-${100 + 4 * MB - 1}`);
  assert.equal(pieceOf("bytes=-500"), "bytes=-500");
  assert.equal(pieceOf(`bytes=-${50 * MB}`), `bytes=-${4 * MB}`);
  for (const odd of ["bytes=-", "bytes=0-1,5-9", "x", 7]) assert.equal(pieceOf(odd), `bytes=0-${4 * MB - 1}`);
});

test("passes a Page's video through, and only from Facebook's media servers", { skip: !TEST_DB && "needs TEST_DATABASE_URL" }, async (t) => {
  const { q, pool, ready } = await import("../db.js");
  const { encryptSecret } = await import("../security.js");
  const { openPageVideo } = await import("./videoFile.js");
  const { requestContext } = await import("../spend/context.js");
  const { FIRST_WORKSPACE } = await import("../migrations/workspaces.js");
  requestContext.enterWith({ userId: null, workspaceId: FIRST_WORKSPACE });
  await ready();
  const clean = () => q("DELETE FROM pages WHERE id = $1", [PAGE]);
  t.after(async () => {
    await clean();
    await pool.end();
  });
  await clean();
  await q("INSERT INTO pages (id, name, token_enc) VALUES ($1, 'Sample', $2)", [PAGE, encryptSecret("token")]);

  const asked: string[] = [];
  let owner = PAGE;
  let media: (url: string) => Response = () => new Response("abc", { status: 206, headers: { "content-type": "video/mp4", "content-range": "bytes 0-2/3" } });
  t.mock.method(globalThis, "fetch", async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    if (new URL(url).hostname === "graph.facebook.com") {
      asked.push("link");
      return Response.json({ source: `https://video.xx.fbcdn.net/${asked.length}.mp4`, from: { id: owner } });
    }
    asked.push(url);
    assert.equal(new Headers(init?.headers).get("range"), "bytes=0-2");
    return media(url);
  });
  const open = (id: string) => openPageVideo(PAGE, id, "bytes=0-2");
  const count = (what: string) => asked.filter((a) => a === what).length;

  assert.equal(await (await open("10001")).text(), "abc");
  await open("10001");
  assert.equal(count("link"), 1, "the link is kept between pieces");

  let refused = 0;
  const good = media;
  media = (u) => (refused++ ? good(u) : new Response("expired", { status: 403 }));
  assert.equal(await (await open("10001")).text(), "abc");
  assert.equal(count("link"), 2, "an expired link is asked for again");

  media = () => new Response(null, { status: 302, headers: { location: "https://evil.test/v.mp4" } });
  await assert.rejects(open("10002"), /didn't send the video/);
  assert.ok(!asked.some((a) => a.includes("evil")));

  media = () => new Response("<html>", { status: 206, headers: { "content-type": "text/html" } });
  await assert.rejects(open("10003"), /didn't send the video/);

  media = good;
  owner = "someone-else";
  await assert.rejects(open("10004"), /different Page/);
});

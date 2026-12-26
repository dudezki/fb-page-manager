import assert from "node:assert/strict";
import { test } from "node:test";

/** Needs TEST_DATABASE_URL: a throwaway local Postgres. Never point it at a real database: the test writes to it. */
const TEST_DB = process.env.TEST_DATABASE_URL;
if (TEST_DB && !/@?(localhost|127\.0\.0\.1)[:/]/.test(TEST_DB)) throw new Error("TEST_DATABASE_URL must be on this computer.");
process.env.VERCEL ??= "1"; // don't load .env
process.env.DATABASE_URL = TEST_DB ?? "postgres://nobody@127.0.0.1:1/none";
process.env.TOKEN_ENCRYPTION_KEY = Buffer.alloc(32, 1).toString("base64");

const PAGE = "9401";
const link = (comment: string) => `https://facebook.com/story.php?story_fbid=pfbid02W8&id=9401&post_id=9401_pfbid02W8&comment_id=${comment}`;
const notice = (comment: string) => `Facebook created this chat because Ana Cruz commented on your post. You have 7 days before this chat disappears. See comment(${link(comment)})`;

test("only a message ending in a link to a Facebook comment is a notice", async () => {
  const { commentNotice } = await import("./commentChat.js");
  assert.deepEqual(commentNotice(notice("118582")), { url: link("118582"), commentId: "118582" });
  for (const text of ["Hello", link("1"), `(${link("1")})`, "See (https://facebook.com/story.php?id=1)", "See (https://facebook.com.evil.test/?comment_id=1)", "See (javascript:alert(1)?comment_id=1)"]) assert.equal(commentNotice(text), null, text);
});

test("a chat opened for a comment shows its post and photo, also when the comment came in live", { skip: !TEST_DB && "needs TEST_DATABASE_URL" }, async (t) => {
  const { q, one, pool, ready } = await import("../db.js");
  const { encryptSecret } = await import("../security.js");
  const { requestContext } = await import("../spend/context.js");
  const { FIRST_WORKSPACE } = await import("../migrations/workspaces.js");
  const { applyEvents, getThread, listItems } = await import("./store.js");
  const { parseWebhook } = await import("./webhook.js");
  const { chatComments } = await import("./commentChat.js");
  requestContext.enterWith({ userId: null, workspaceId: FIRST_WORKSPACE });
  await ready();
  const clean = () => q("DELETE FROM pages WHERE id = ANY($1)", [[PAGE, "9402"]]);
  t.after(async () => {
    await clean();
    await pool.end();
  });
  await clean();
  await q("INSERT INTO pages (id, name, token_enc) VALUES ($1, 'Page', $2), ('9402', 'Other', $2)", [PAGE, encryptSecret("token")]);

  const comment = (page: string, id: string, more: object) => ({ field: "feed", value: { item: "comment", verb: "add", comment_id: `77_${id}`, post_id: `${page}_77`, parent_id: `${page}_77`, from: { id: "U1", name: "Ana Cruz" }, message: "", created_time: 1766300000, ...more } });
  const say = (mid: string, text: string) => ({ sender: { id: "P1" }, recipient: { id: PAGE }, timestamp: 1766300001000, message: { mid, text } });
  await applyEvents(
    parseWebhook({
      object: "page",
      entry: [
        { id: PAGE, changes: [comment(PAGE, "501", { photo: "https://cdn.test/live.jpg" })], messaging: [say("m1", notice("501")), say("m2", "Very nice"), say("m3", notice("999")), say("m4", notice("601"))] },
        { id: "9402", changes: [comment("9402", "601", { message: "on another Page" })] },
      ],
    }),
  );

  let asked: string[] = [];
  let answer: "fail" | "ok" = "fail";
  t.mock.method(globalThis, "fetch", async (u: string | URL) => {
    const path = new URL(String(u)).pathname.replace(/^\/v[\d.]+\//, "");
    asked.push(path);
    if (answer === "fail") return Response.json({ error: { message: "no", code: 1 } }, { status: 500 });
    return Response.json(path === "77_501" ? { attachment: { type: "photo", media: { image: { src: "https://cdn.test/full.jpg", width: 800, height: 600 } } } } : { message: "Sunset", full_picture: "https://cdn.test/post.jpg" });
  });
  const { id } = (await one<{ id: string }>("SELECT id FROM inbox_threads WHERE page_id = $1 AND kind = 'message'", [PAGE]))!;
  const read = async () => {
    const items = await listItems(id);
    const found = await chatComments((await getThread(id))!, items);
    return Object.fromEntries(items.map((i) => [i.fbId, found[i.id]]));
  };

  // Facebook refuses: the live photo and the link are still there.
  let c = await read();
  assert.deepEqual([c.m1!.post, c.m1!.attachments], [{ message: "", picture: null }, [{ kind: "image", url: "https://cdn.test/live.jpg" }]]);
  assert.equal(c.m2, undefined);
  assert.deepEqual(c.m3, { url: link("999"), post: null, attachments: [] });
  assert.equal(c.m4!.post, null, "another Page's comment stays there");

  answer = "ok";
  c = await read();
  assert.deepEqual([c.m1!.post, c.m1!.attachments[0]!.url], [{ message: "Sunset", picture: "https://cdn.test/post.jpg" }, "https://cdn.test/full.jpg"]);
  asked = [];
  c = await read();
  assert.deepEqual([asked, c.m1!.post!.message], [[], "Sunset"], "asked once, then stored");
});

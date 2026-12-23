import assert from "node:assert/strict";
import { test } from "node:test";

/**
 * Whole runs on a Page that is On, from a stored message to what Facebook is asked to send. The AI and Facebook are
 * stand-ins. Needs TEST_DATABASE_URL: a throwaway local Postgres. Never point it at a real database: the test writes to it.
 */
const TEST_DB = process.env.TEST_DATABASE_URL;
if (TEST_DB && !/@?(localhost|127\.0\.0\.1)[:/]/.test(TEST_DB)) throw new Error("TEST_DATABASE_URL must be on this computer.");
process.env.VERCEL ??= "1"; // don't load .env
process.env.DATABASE_URL = TEST_DB ?? "postgres://nobody@127.0.0.1:1/none";
process.env.TOKEN_ENCRYPTION_KEY = Buffer.alloc(32, 1).toString("base64");
process.env.AUTOMATIC_SENDING = "on";

const PAGE = "9101";
const USER = "00000000-0000-4000-8000-000000000001";

test("who gets an answer after a chat was handed over", { skip: !TEST_DB && "needs TEST_DATABASE_URL" }, async (t) => {
  const { q, one, pool } = await import("../db.js");
  const { encryptSecret } = await import("../security.js");
  const { upsertThread, upsertItems, refreshThread, addSentItem } = await import("../inbox/store.js");
  const { deploy } = await import("./store.js");
  const { giveBack, handOver, personReplied, takeOver } = await import("./handover.js");
  const { templateGraph } = await import("./templates.js");
  const { handleMessage } = await import("./run.js");
  t.after(async () => {
    await q("DELETE FROM pages WHERE id = $1", [PAGE]);
    await pool.end();
  });
  await q("DELETE FROM pages WHERE id = $1", [PAGE]);
  await q("INSERT INTO users (id, email, name, role, status) VALUES ($1, 'owner@example.test', 'owner', 'owner', 'active') ON CONFLICT DO NOTHING", [USER]);
  await q("INSERT INTO pages (id, name, token_enc, settings) VALUES ($1, 'Page', $2, $3)", [PAGE, encryptSecret("page-token"), JSON.stringify({ aiProvider: "ollama", aiModel: "stand-in" })]);
  await deploy(PAGE, templateGraph("creator_chat"), USER);
  await q("INSERT INTO automation_pages (page_id, mode) VALUES ($1, 'on')", [PAGE]);

  let turn: { outcome: string; reply: string } | "down" = { outcome: "answered", reply: "Hi there!" };
  let prompt = "";
  const sent: string[] = [];
  let n = 0;
  t.mock.method(globalThis, "fetch", async (url: string | URL, init: { body: string | URLSearchParams }) => {
    if (!String(url).includes("graph.facebook.com")) {
      if (turn === "down") return new Response("no", { status: 400 });
      prompt = JSON.parse(init.body as string).messages[1].content;
      return Response.json({ message: { content: JSON.stringify({ calls: [], sources: [], reason: "", ...turn }) } });
    }
    const message = (init.body as URLSearchParams).get("message");
    if (message) sent.push(JSON.parse(message).text);
    return Response.json({ message_id: `sent-${++n}` });
  });

  const chat = async (name: string) => {
    const { id } = await upsertThread({ pageId: PAGE, kind: "message", fbId: name, personId: name, personName: "Ana" });
    /** What a new message gets: the texts sent for it, how its run ended, and the chat afterwards. */
    const says = async (text: string) => {
      const [mid, at, from] = [`${name}-${++n}`, new Date(), sent.length];
      await upsertItems(id, [{ fbId: mid, fromPage: false, senderId: name, senderName: "Ana", text, createdAt: at }]);
      await refreshThread(id, { created: false, initialUnread: false, newFanItems: 1 });
      await handleMessage({ pageId: PAGE, threadId: id, mid, at }, { settleMs: 0 });
      const run = await one<{ outcome: string; reason: string | null }>("SELECT outcome, reason FROM automation_runs WHERE trigger_mid = $1", [mid]);
      const c = await one<{ handler: string; waiting: boolean }>("SELECT handler, handed_over_at IS NOT NULL AS waiting FROM inbox_threads WHERE id = $1", [id]);
      return { sent: sent.slice(from), ...run!, ...c! };
    };
    return { id, says };
  };
  const answered = { sent: ["Hi there!"], outcome: "sent", reason: null, handler: "assistant" };
  const quiet = { sent: [], outcome: "skipped", reason: "a person is in this chat", handler: "person" };

  await t.test("passed to the team and not picked up: still answered, still marked for the team, told once", async () => {
    const { says } = await chat("a");
    assert.deepEqual(await says("hello"), { ...answered, waiting: false });
    turn = { outcome: "not_sure", reply: "" };
    const first = await says("can someone help me");
    assert.deepEqual([first.sent.length, first.outcome, first.handler, first.waiting], [1, "handover", "person", true]);
    assert.match(first.sent[0]!, /passed this to our team/);
    const again = await says("hello??");
    assert.deepEqual([again.sent, again.outcome, again.waiting], [[], "handover", true]);
    turn = { outcome: "answered", reply: "Hi there!" };
    assert.deepEqual(await says("hi"), { ...answered, waiting: true });
    assert.match(prompt, /already passed to the team/);
    assert.deepEqual(await says("hi"), { ...answered, waiting: true });
  });

  await t.test("a hiccup of the AI does not silence the chat", async () => {
    const { says } = await chat("b");
    turn = "down";
    assert.equal((await says("hi")).outcome, "failed");
    turn = { outcome: "answered", reply: "Hi there!" };
    assert.deepEqual(await says("hi"), { ...answered, waiting: true });
  });

  await t.test("a person who replied or took over keeps the chat until it is given back", async () => {
    const a = await chat("c");
    await handOver(a.id, "quote ready");
    await addSentItem(a.id, "human-1", "Hello, this is Mia", USER, PAGE);
    await personReplied(a.id, USER);
    assert.deepEqual(await a.says("hi"), { ...quiet, waiting: false });
    await giveBack(a.id, USER);
    assert.deepEqual(await a.says("hi"), { ...answered, waiting: false });

    const b = await chat("d");
    await handOver(b.id, "quote ready");
    await b.says("hi"); // the assistant has it again
    assert.equal(await takeOver(b.id, USER), true);
    assert.deepEqual(await b.says("hi"), { ...quiet, waiting: true });
  });

  await t.test("someone who asked to stop is left alone, whoever noticed it", async () => {
    const a = await chat("e");
    assert.deepEqual(await a.says("stop"), { sent: [], outcome: "handover", reason: "asked to stop", handler: "person", waiting: true });
    assert.deepEqual(await a.says("hi"), { ...quiet, reason: "they asked to stop", waiting: true });
    const b = await chat("f");
    turn = { outcome: "stop", reply: "Bye!" };
    assert.deepEqual((await b.says("stpo mesaging me")).sent, []);
    turn = { outcome: "answered", reply: "Hi there!" };
    assert.equal((await b.says("hi")).reason, "they asked to stop");
  });
});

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
  const { requestContext } = await import("../spend/context.js");
  const { FIRST_WORKSPACE } = await import("../migrations/workspaces.js");
  requestContext.enterWith({ userId: null, workspaceId: FIRST_WORKSPACE });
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
  /** Everything the customer would see, in order: "seen", "typing", "typing off" and replies. */
  let saw: string[] = [];
  let refuse = "";
  let n = 0;
  t.mock.method(globalThis, "fetch", async (url: string | URL, init: { body: string | URLSearchParams }) => {
    if (!String(url).includes("graph.facebook.com")) {
      if (turn === "down") return new Response("no", { status: 400 });
      prompt = JSON.parse(init.body as string).messages[1].content;
      return Response.json({ message: { content: JSON.stringify({ calls: [], sources: [], reason: "", ...turn }) } });
    }
    const body = init.body as URLSearchParams;
    const [message, action] = [body.get("message"), body.get("sender_action")];
    if (action === refuse) return Response.json({ error: { message: "no", code: 100 } }, { status: 400 });
    if (action) saw.push(action);
    if (message) {
      sent.push(JSON.parse(message).text);
      saw.push("reply");
    }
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

  await t.test("Seen and typing are each Agent's own, and an older workflow does what its Page's switches said", async () => {
    turn = { outcome: "answered", reply: "Hi there!" };
    const { getAutomation, getWorkflow, liveWorkflow, saveAutomationSettings, saveDraftGraph } = await import("./store.js");
    const { says } = await chat("g");
    let last = "";
    const path = async () => (await one<{ path: { kind: string; signs?: unknown }[] }>("SELECT path FROM automation_runs WHERE trigger_mid = $1", [last]))!.path;
    const see = async (text = "hello") => {
      saw = [];
      await says(text);
      last = (await one<{ trigger_mid: string }>("SELECT trigger_mid FROM automation_runs WHERE page_id = $1 ORDER BY started_at DESC LIMIT 1", [PAGE]))!.trigger_mid;
      return saw;
    };
    const live = async (caps: Record<string, unknown> | null) => {
      const g = templateGraph("creator_chat");
      const a = g.nodes.find((x) => x.kind === "agent")!;
      if (a.kind !== "agent") throw new Error("no agent");
      if (caps) Object.assign(a.config.capabilities, caps);
      else {
        delete a.config.capabilities.seen;
        delete a.config.capabilities.typing;
      }
      await deploy(PAGE, g, USER);
    };
    const agentSigns = async () => (await path()).find((p) => p.kind === "agent")?.signs;

    await live({});
    assert.deepEqual(await see(), ["mark_seen", "typing_on", "reply"]);
    assert.deepEqual(await agentSigns(), { seen: "shown", typing: "shown" });
    await live({ seen: false });
    assert.deepEqual(await see(), ["typing_on", "reply"]);
    await live({ seen: false, typing: false });
    assert.deepEqual(await see(), ["reply"]);
    assert.equal(await agentSigns(), undefined);

    // Saved before they were capabilities.
    await live(null);
    assert.deepEqual(await see(), ["mark_seen", "typing_on", "reply"]);
    await q(`UPDATE automation_pages SET settings = '{"markSeen": false, "showTyping": true}' WHERE page_id = $1`, [PAGE]);
    assert.deepEqual(await see(), ["typing_on", "reply"]);
    await saveAutomationSettings(PAGE, { ...(await getAutomation(PAGE)).settings, repliesPerPage: 250 }, USER);
    assert.equal((await getAutomation(PAGE)).settings.repliesPerPage, 250);
    assert.deepEqual(await see(), ["typing_on", "reply"], "saving the limits keeps what the old switches said");
    await saveDraftGraph(PAGE, (await liveWorkflow(PAGE))!.graph);
    assert.equal((await getWorkflow(PAGE)).changes, 0, "nothing to deploy");

    // Refused: noted, and the reply still goes out.
    await live({});
    refuse = "typing_on";
    assert.deepEqual(await see(), ["mark_seen", "reply"]);
    assert.deepEqual(await agentSigns(), { seen: "shown", typing: "refused" });
    refuse = "";

    // Handed over: "typing…" stops. No Agent: neither is shown.
    turn = { outcome: "not_sure", reply: "" };
    assert.deepEqual((await see("are you a robot")).slice(0, 2), ["mark_seen", "typing_on"]);
    turn = { outcome: "stop", reply: "" };
    assert.deepEqual(await see("no more plaese"), ["mark_seen", "typing_on", "typing_off"]);
    await giveBack((await one<{ id: string }>("SELECT id FROM inbox_threads WHERE page_id = $1 AND person_id = 'g'", [PAGE]))!.id, USER);
    assert.deepEqual(await see("stop"), []);

    // Test: nothing is asked of Facebook, and the run says what would have shown.
    await q("UPDATE automation_pages SET mode = 'test' WHERE page_id = $1", [PAGE]);
    turn = { outcome: "answered", reply: "Hi there!" };
    const other = await chat("h");
    saw = [];
    await other.says("hello");
    last = (await one<{ trigger_mid: string }>("SELECT trigger_mid FROM automation_runs WHERE page_id = $1 ORDER BY started_at DESC LIMIT 1", [PAGE]))!.trigger_mid;
    assert.deepEqual(saw, []);
    assert.deepEqual(await agentSigns(), { seen: "test", typing: "test" });
  });
});

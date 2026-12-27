import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import WebSocket from "ws";
import type { User } from "../auth.js";
import type { LiveMessage } from "./hub.js";

/**
 * Who hears what on the live connection, and, with TEST_DATABASE_URL set to a throwaway local Postgres, the real socket
 * with real inbox events. Never point TEST_DATABASE_URL at a real database: the test writes to it.
 */
const TEST_DB = process.env.TEST_DATABASE_URL;
if (TEST_DB && !/@?(localhost|127\.0\.0\.1)[:/]/.test(TEST_DB)) throw new Error("TEST_DATABASE_URL must be on this computer.");
process.env.VERCEL ??= "1"; // don't load .env
process.env.DATABASE_URL = TEST_DB ?? "postgres://nobody@127.0.0.1:1/none";
process.env.TOKEN_ENCRYPTION_KEY = Buffer.alloc(32, 1).toString("base64");

const hub = await import("./hub.js");
const person = (role: User["role"], pageIds: string[]) => ({ id: "u", role, pageIds }) as User;
const n = (message: number, comment: number, youtube = 0, rev = 1, instagram = 0) => ({ message, comment, youtube, instagram, rev });

test("everyone hears only about their own Pages: a contributor the assigned ones, an owner their workspace's", () => {
  const got: Record<string, LiveMessage[]> = { owner: [], a: [], none: [], elsewhere: [] };
  const client = (key: string, user: User) => ({ user, watch: null, send: (m: LiveMessage) => got[key]!.push(m) });
  const clients = [client("owner", person("owner", ["A", "B"])), client("a", person("contributor", ["A"])), client("none", person("contributor", [])), client("elsewhere", person("owner", ["C"]))];
  // YouTube's number is for the super admin alone.
  hub.announce(clients, { A: n(1, 2, 5), B: n(3, 4) });
  assert.deepEqual(got.owner, [{ v: 1, type: "counts", full: false, pages: { A: n(1, 2, 5), B: n(3, 4) } }]);
  assert.deepEqual(got.a, [{ v: 1, type: "counts", full: false, pages: { A: n(1, 2, 0) } }]);
  assert.deepEqual([got.none, got.elsewhere], [[], []]);
  hub.sendFull(clients[2]!, { A: n(1, 2) });
  assert.deepEqual(got.none, [{ v: 1, type: "counts", full: true, pages: {} }]);
});

test("only Pages whose number moved are looked up again", () => {
  assert.deepEqual(hub.changedIds(new Map([["A", 1], ["B", 2]]), new Map([["A", 1], ["B", 3], ["C", 0]])), ["B", "C"]);
});

test("only a well-formed watch message is understood", () => {
  assert.equal(hub.parseWatch('{"type":"watch","pageId":"1"}'), "1");
  for (const bad of ["", "null", "[]", '{"type":"watch"}', '{"type":"send","pageId":"1"}', '{"type":"watch","pageId":1}', `{"type":"watch","pageId":"${"1".repeat(65)}"}`]) {
    assert.equal(hub.parseWatch(bad), null, bad);
  }
});

test("a change of Pages or role counts as new access; order doesn't", () => {
  assert.equal(hub.accessChanged(person("contributor", ["A", "B"]), person("contributor", ["B", "A"])), false);
  assert.equal(hub.accessChanged(person("contributor", ["A", "B"]), person("contributor", ["A"])), true);
  assert.equal(hub.accessChanged(person("contributor", []), person("owner", [])), true);
});

test("the live connection end to end", { skip: !TEST_DB && "needs TEST_DATABASE_URL" }, async (t) => {
  const { q, pool } = await import("../db.js");
  const { applyEvents, countsByPage, getThread, listThreads, markRead, refreshThread, setItemFlags, listItems, addSentItem } = await import("../inbox/store.js");
  const { parseWebhook } = await import("../inbox/webhook.js");
  const { attachLive } = await import("./socket.js");
  const { sha256 } = await import("../security.js");
  const { COOKIE } = await import("../auth.js");
  const { requestContext } = await import("../spend/context.js");
  const { FIRST_WORKSPACE } = await import("../migrations/workspaces.js");

  const A = "9001";
  const B = "9002";
  const clean = async () => {
    await q("DELETE FROM pages WHERE id = ANY($1)", [[A, B]]);
    await q("DELETE FROM users WHERE email LIKE '%@live.test'");
  };
  let server: http.Server;
  let base = "";
  let port = 0;
  const cookies: Record<string, string> = {};
  let contributor = "";

  before(async () => {
    await clean();
    await q("INSERT INTO pages (id, name) VALUES ($1, 'A'), ($2, 'B')", [A, B]);
    for (const role of ["owner", "contributor"]) {
      // The database allows one owner, so this is the same one the other database tests use.
      const id = role === "owner" ? "00000000-0000-4000-8000-000000000001" : "00000000-0000-4000-8000-0000000000c1";
      await q("INSERT INTO users (id, email, name, role, status) VALUES ($1, $2, $3, $3, 'active') ON CONFLICT DO NOTHING", [id, role === "owner" ? "owner@example.test" : "contributor@live.test", role]);
      await q("INSERT INTO sessions (id_hash, user_id, expires_at) VALUES ($1, $2, now() + interval '1 day') ON CONFLICT DO NOTHING", [sha256(`sess-${role}`), id]);
      await q("INSERT INTO workspace_members (workspace_id, user_id, role, status, uploads_per_day, ai_per_day) VALUES ($1, $2, $3, 'active', 10, 40) ON CONFLICT DO NOTHING", [FIRST_WORKSPACE, id, role]);
      if (role === "contributor") {
        contributor = id;
        await q("INSERT INTO user_pages (user_id, page_id) VALUES ($1, $2)", [id, A]);
      }
    }
    for (const role of ["owner", "contributor"]) cookies[role] = `${COOKIE}=sess-${role}`;
    server = http.createServer();
    attachLive(server, { checkMs: 50, recheckMs: 150 });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    port = (server.address() as AddressInfo).port;
    base = `ws://127.0.0.1:${port}/api/live`;
  });
  after(async () => {
    server.closeAllConnections();
    server.close();
    await clean();
    await pool.end();
  });

  const open = (headers: Record<string, string>) => {
    const ws = new WebSocket(base, { headers: { origin: `http://127.0.0.1:${port}`, ...headers } });
    const got: LiveMessage[] = [];
    ws.on("message", (d) => got.push(JSON.parse(d.toString())));
    ws.on("error", () => {});
    const status = new Promise<number>((r) => {
      ws.on("open", () => r(101));
      ws.on("unexpected-response", (_q, res) => r(res.statusCode!));
    });
    const until = async (ok: (m: LiveMessage) => boolean) => {
      for (let i = 0; i < 100; i++) {
        const m = got.find(ok);
        if (m) return m;
        await new Promise((r) => setTimeout(r, 30));
      }
      throw new Error(`never came; got ${JSON.stringify(got)}`);
    };
    return { ws, got, status, until, closed: new Promise<number>((r) => ws.on("close", r)) };
  };
  const pagesOf = (m: LiveMessage) => (m.type === "counts" ? m.pages : {});
  const message = (page: string, mid: string, o: { echo?: boolean } = {}) =>
    parseWebhook({ object: "page", entry: [{ id: page, messaging: [{ sender: { id: o.echo ? page : "fan" }, recipient: { id: o.echo ? "fan" : page }, timestamp: Date.now(), message: { mid, text: "hi", ...(o.echo ? { is_echo: true } : {}) } }] }] });
  const comment = (page: string, id: string, verb = "add") =>
    parseWebhook({ object: "page", entry: [{ id: page, changes: [{ field: "feed", value: { item: "comment", verb, comment_id: id, post_id: "p1", parent_id: "p1", from: { id: "fan", name: "Fan" }, message: "where?", created_time: Math.floor(Date.now() / 1000) } }] }] });

  await t.test("each action changes the right count, and nothing new changes nothing", async () => {
    requestContext.enterWith({ userId: null, workspaceId: FIRST_WORKSPACE });
    const at = async () => (await countsByPage([B]))[B]!;
    const zero = await at();
    assert.deepEqual([zero.message, zero.comment], [0, 0]);
    await applyEvents(message(B, "m1"));
    await applyEvents(message(B, "m2"));
    await applyEvents(comment(B, "c1"));
    let c = await at();
    assert.deepEqual([c.message, c.comment], [1, 1], "two messages from one person are one chat");
    assert.ok(c.rev > zero.rev);

    const [chat] = await listThreads(B, "message");
    await refreshThread(chat!.id, { created: false, initialUnread: true, newFanItems: 0 });
    assert.equal((await at()).rev, c.rev, "a sync without news must not wake every browser");

    await applyEvents(message(B, "m3", { echo: true }));
    assert.equal((await at()).message, 1, "an automatic reply alone doesn't hide an unread chat");
    await refreshThread(chat!.id, { created: false, initialUnread: true, newFanItems: 0, readOnFacebook: true });
    assert.equal((await at()).message, 0, "answered and read on Facebook");
    await applyEvents(message(B, "m4"));
    await refreshThread(chat!.id, { created: false, initialUnread: true, newFanItems: 0, readOnFacebook: true });
    assert.equal((await at()).message, 1, "a newer message stays unread");
    await markRead(chat!.id);
    assert.equal((await at()).message, 0);

    const [th] = await listThreads(B, "comment");
    const [item] = await listItems(th!.id);
    await setItemFlags(item!.id, { hidden: true });
    assert.equal((await at()).comment, 0, "hidden");
    await setItemFlags(item!.id, { hidden: false });
    assert.equal((await at()).comment, 1);
    await addSentItem(th!.id, "r1", "here", contributor, B);
    assert.equal((await at()).comment, 0, "answered");
    assert.equal((await getThread(th!.id))!.needsReply, false);
    c = await at();
    await applyEvents(comment(B, "c1", "remove"));
    assert.ok((await at()).rev > c.rev, "removing a comment is a change");
  });

  await t.test("a Page needs reconnecting only when Facebook refused its token, not after a small sync problem", async () => {
    requestContext.enterWith({ userId: null, workspaceId: FIRST_WORKSPACE });
    const { getPage } = await import("../facebook/pages.js");
    const { GraphError } = await import("../facebook/graph.js");
    const after = async (error: string | null) => {
      await q("UPDATE pages SET sync_error = $2 WHERE id = $1", [A, error]);
      return (await getPage(A))!.needsReconnect;
    };
    const refused = Object.assign(Object.create(GraphError.prototype) as InstanceType<typeof GraphError>, { code: 190 });
    assert.equal(await after(null), true, "no token at all");
    await q("UPDATE pages SET token_enc = 'x' WHERE id = $1", [A]);
    assert.equal(await after(refused.friendly), true);
    assert.equal(await after("3 post(s) returned no insights (too new, or the token lacks read_insights)."), false);
    assert.equal(await after(null), false);
    await q("UPDATE pages SET token_enc = NULL WHERE id = $1", [A]);
  });

  await t.test("refused without a sign-in, from another site, or at another address", async () => {
    assert.equal(await open({}).status, 401);
    assert.equal(await open({ cookie: `${COOKIE}=nope` }).status, 401);
    assert.equal(await open({ cookie: cookies.owner!, origin: "https://evil.example" }).status, 403);
  });

  await t.test("events reach the people who may see them, and nobody else", async () => {
    const owner = open({ cookie: cookies.owner! });
    const contrib = open({ cookie: cookies.contributor! });
    assert.equal(await owner.status, 101);
    assert.equal(await contrib.status, 101);
    const full = pagesOf(await contrib.until((m) => m.type === "counts" && m.full));
    assert.deepEqual(Object.keys(full), [A]);
    await owner.until((m) => m.type === "counts" && m.full);

    await applyEvents(comment(B, "c9"));
    await owner.until((m) => pagesOf(m)[B]?.comment === 1);
    await applyEvents(comment(A, "c8"));
    await contrib.until((m) => pagesOf(m)[A]?.comment === 1);
    assert.ok(!JSON.stringify(contrib.got).includes(B), "the other Page never reaches the contributor");
    assert.ok(!/where|Fan/.test(JSON.stringify(owner.got)), "no names or text");

    // Access taken away, then the sign-in ended, while connected.
    await q("DELETE FROM user_pages WHERE user_id = $1", [contributor]);
    await contrib.until((m) => m.type === "access");
    await contrib.until((m) => m.type === "counts" && m.full && !Object.keys(m.pages).length);
    await q("DELETE FROM sessions WHERE user_id = $1", [contributor]);
    assert.equal(await contrib.closed, 4001);
    await q("DELETE FROM pages WHERE id = $1", [B]);
    await owner.until((m) => m.type === "counts" && m.full && !(B in m.pages) && A in m.pages);
    owner.ws.close();
  });
});

import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import type { FastifyInstance } from "fastify";
import pg from "pg";
import { dropTestDatabase } from "../testDatabase.js";

/**
 * Instagram comments in the Inbox: reading, replying, hiding, who sees them and when they go. Against a stand-in Instagram. Nothing leaves this computer: any other address fails the
 * test. Needs TEST_DATABASE_URL (a throwaway local Postgres).
 */
const TEST_DB = process.env.TEST_DATABASE_URL;
if (TEST_DB && !/@?(localhost|127\.0\.0\.1)[:/]/.test(TEST_DB)) throw new Error("TEST_DATABASE_URL must be on this computer.");
const NAME = `instagram_comments_test_${process.pid}`;
const own = new URL(TEST_DB ?? "postgres://nobody@127.0.0.1:1/none");
own.pathname = `/${NAME}`;
Object.assign(process.env, {
  VERCEL: "",
  DATABASE_URL: own.href,
  TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString("base64"),
  CRON_SECRET: "cron",
  AI_GATEWAY_API_KEY: "test",
  APP_URL: "https://app.test",
  INSTAGRAM_SYNC: "on",
  INSTAGRAM_WORKSPACES: "all",
  PRIVACY_URL: "https://policies.test/privacy",
  TERMS_URL: "https://policies.test/terms",
});
const skip = !TEST_DB && "needs TEST_DATABASE_URL";
const db = await import("../db.js");
const { q, one } = db;
const { config } = await import("../config.js");
const { FIRST_WORKSPACE } = await import("../migrations/workspaces.js");

const OTHER_WORKSPACE = "bbbbbbbb-0000-4000-8000-000000000001";
const [OWNER, HELPER, STRANGER] = [1, 2, 3].map((n) => `aaaaaaaa-0000-4000-8000-00000000000${n}`) as [string, string, string];
const [PAGE, THEIRS] = ["7100000001", "7200000001"];
const IG = "17841400000000001";

// ---- The stand-in Instagram ----
interface Comment { id: string; by: string; name?: string; text: string; at: number; hidden?: boolean; replies?: Comment[] }
interface Post { id: string; comments: Comment[]; count?: number; off?: boolean }
type Refusal = { code: number; subcode?: number; message?: string } | null;
let insta: { posts: Post[]; scopes: string[]; more: boolean; repliesShown: number; error: Refusal; postError: Refusal; writeError: Refusal; loseAnswer: boolean; asked: string[]; writes: string[]; linked: { id: string; username: string } };
const realFetch = globalThis.fetch;
const refuse = (e: NonNullable<Refusal>) => Response.json({ error: { message: e.message ?? "no", code: e.code, error_subcode: e.subcode } }, { status: 400 });
/** Instagram's own spelling of a time, `at` minutes ago. */
const when = (at: number) => new Date(Date.now() - at * 60_000).toISOString().replace(/\.\d+Z$/, "+0000");
const raw = (c: Comment, parent?: string) => ({ id: c.id, text: c.text, timestamp: when(c.at), hidden: !!c.hidden, ...(c.name ? { username: c.name } : {}), ...(c.by ? { from: { id: c.by, username: c.name } } : {}), ...(parent ? { parent_id: parent } : {}) });
/** One page of a list, `size` long, from the place `after` names. */
function page<T>(all: T[], url: URL, size: number) {
  const from = Number(url.searchParams.get("after") ?? 0);
  const next = from + size < all.length;
  return { data: all.slice(from, from + size), ...(next ? { paging: { cursors: { after: String(from + size) }, next: "https://graph.facebook.com/next" } } : {}) };
}
async function standIn(input: unknown, init?: RequestInit): Promise<Response> {
  const url = new URL(String(input));
  assert.equal(url.hostname, "graph.facebook.com", `nothing but Facebook is asked: ${url.href}`);
  assert.equal(new Headers(init?.headers).get("authorization"), "Bearer page-token", "the Page's own token, in the header");
  const method = init?.method ?? "GET";
  const path = url.pathname.replace(/^\/v\d+\.\d+\//, "");
  if (path === "debug_token") return Response.json({ data: { scopes: insta.scopes } });
  insta.asked.push(`${method} ${path}`);
  if (method === "GET" && insta.error) return refuse(insta.error);
  if (path === PAGE) return Response.json({ instagram_business_account: insta.linked });
  if (path.endsWith("/content_publishing_limit")) return Response.json({ data: [] });
  if (path === `${IG}/media`) {
    return Response.json({ data: insta.posts.map((p) => ({ id: p.id, caption: `The Last Boat ${p.id}`, media_type: "VIDEO", thumbnail_url: `https://scontent.cdninstagram.com/${p.id}.jpg`, permalink: `https://www.instagram.com/reel/${p.id}/`, timestamp: when(9000), comments_count: p.count ?? p.comments.length, is_comment_enabled: !p.off })), ...(insta.more ? { paging: { cursors: { after: "50" }, next: "https://graph.facebook.com/next" } } : {}) });
  }
  const [id, edge] = path.split("/");
  const all = insta.posts.flatMap((p) => p.comments);
  if (method === "GET" && edge === "comments") {
    if (insta.postError) return refuse(insta.postError);
    const p = insta.posts.find((x) => x.id === id)!;
    return Response.json(page(p.comments.map((c) => ({ ...raw(c), ...(c.replies?.length ? { replies: page(c.replies.map((r) => raw(r, c.id)), new URL("https://x.test"), insta.repliesShown) } : {}) })), url, 50));
  }
  const c = all.find((x) => x.id === id);
  if (!c) return refuse({ code: 100, subcode: 33 });
  if (method === "GET" && edge === "replies") return Response.json(page((c.replies ?? []).map((r) => raw(r, c.id)), url, 50));
  assert.equal(method, "POST", `the stand-in doesn't know ${method} ${path}`);
  if (insta.writeError) return refuse(insta.writeError);
  const body = init?.body as URLSearchParams;
  insta.writes.push(`${path} ${body.toString()}`);
  if (insta.loseAnswer) throw new Error("network");
  if (edge === "replies") {
    (c.replies ??= []).push({ id: `${c.id}9`, by: IG, name: "skye.valencia", text: body.get("message")!, at: 0 });
    return Response.json({ id: `${c.id}9` });
  }
  c.hidden = body.get("hide") === "true";
  return Response.json({ success: true });
}

let app: FastifyInstance;
const cookies: Record<string, string> = {};
async function call(who: string | null, method: string, url: string, body?: object) {
  const r = await app.inject({ method: method as "GET", url, headers: who === "cron" ? { authorization: "Bearer cron" } : who ? { cookie: cookies[who]! } : {}, ...(body ? { payload: body } : {}) });
  return { status: r.statusCode, body: r.headers["content-type"]?.toString().includes("json") ? r.json() : null, text: r.body };
}
before(async () => {
  if (!TEST_DB) return;
  const admin = new pg.Client({ connectionString: TEST_DB });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${NAME}`);
  await admin.end();
  await db.ready();
  const { encryptSecret } = await import("../security.js");
  const { createSession, COOKIE } = await import("../auth.js");
  await q("INSERT INTO workspaces (id, name) VALUES ($1, 'Other')", [OTHER_WORKSPACE]);
  for (const [id, name, role, w] of [[OWNER, "owner", "owner", FIRST_WORKSPACE], [HELPER, "helper", "contributor", FIRST_WORKSPACE], [STRANGER, "stranger", "owner", OTHER_WORKSPACE]] as const) {
    await q("INSERT INTO users (id, email, name, role) VALUES ($1, $2, $3, 'contributor')", [id, `${name}@comments.test`, name]);
    await q("INSERT INTO workspace_members (workspace_id, user_id, role, status, uploads_per_day, ai_per_day, accepted_at) VALUES ($1, $2, $3, 'active', 9, 9, now())", [w, id, role]);
    cookies[name] = `${COOKIE}=${await createSession(id, w)}`;
  }
  for (const [p, w] of [[PAGE, FIRST_WORKSPACE], [THEIRS, OTHER_WORKSPACE]] as const) await q("INSERT INTO pages (id, name, token_enc, workspace_id) VALUES ($1, 'Page', $2, $3)", [p, encryptSecret("page-token"), w]);
  await q("INSERT INTO user_pages (user_id, page_id) VALUES ($1, $2)", [HELPER, PAGE]);
  globalThis.fetch = standIn as typeof fetch;
  const { buildApp } = await import("../app.js");
  app = await buildApp();
  await app.ready();
});
const INBOX = `/api/pages/${PAGE}/inbox`;
interface Listed { id: string; source: string; fbId: string; personName: string; needsReply: boolean; unread: boolean; hidden: boolean; snippet: string; permalink: string; post: { id: string; message: string; picture: string } }
const list = (who = "owner") => call(who, "GET", `${INBOX}?kind=comment`);
/** The list as the Refresh button gives it, with the wait between two readings over. */
const refresh = async () => {
  await q("UPDATE instagram_accounts SET comments_started_at = 'epoch'");
  const r = await call("owner", "POST", `${INBOX}/refresh`, { kind: "comment" });
  assert.equal(r.status, 200, r.text);
  return r.body as { threads: Listed[]; counts: Record<string, number>; instagram: { account: string; reconnect: boolean; canRead: boolean; syncedAt: string | null; error: string | null } | null };
};
const ig = (b: { threads: Listed[] }) => b.threads.filter((t) => t.source === "instagram");
const stored = async () => (await q<{ fb_id: string }>("SELECT fb_id FROM inbox_threads WHERE source = 'instagram' ORDER BY fb_id")).map((r) => r.fb_id);
const noted = async () => (await q<{ person_id: string }>("SELECT person_id FROM inbox_person_notes ORDER BY 1")).map((r) => r.person_id);
const reads = () => insta.asked.filter((a) => a.endsWith("/comments"));
/** Makes what is stored look older than the wait before a missing comment counts as deleted. */
const age = (minutes = 30) => q("UPDATE inbox_threads SET last_activity_at = last_activity_at - $1 * interval '1 minute'", [minutes]).then(() => q("UPDATE inbox_items SET created_at = created_at - $1 * interval '1 minute'", [minutes]));

beforeEach(async () => {
  insta = {
    posts: [
      { id: "1801", comments: [
        { id: "501", by: "31", name: "mara.films", text: "This ending! Is there a part two?", at: 2 },
        { id: "502", by: "32", name: "jon", text: "Where was this filmed?", at: 90, replies: [{ id: "5021", by: IG, name: "skye.valencia", text: "In Palawan.", at: 60 }] },
        { id: "503", by: IG, name: "skye.valencia", text: "Thanks for watching!", at: 200 },
      ] },
      { id: "1802", comments: [{ id: "504", by: "", text: "Lovely", at: 300 }] },
    ],
    scopes: ["instagram_basic", "instagram_manage_comments"], more: false, repliesShown: 25, error: null, postError: null, writeError: null, loseAnswer: false, asked: [], writes: [], linked: { id: IG, username: "skye.valencia" },
  };
  Object.assign(config.instagram, { on: true, workspaces: "all" });
  if (!TEST_DB) return;
  for (const t of ["inbox_threads", "inbox_person_notes", "instagram_accounts"]) await q(`DELETE FROM ${t}`);
  await q("INSERT INTO instagram_accounts (workspace_id, page_id, ig_id, username) VALUES ($1, $2, $3, 'skye.valencia')", [FIRST_WORKSPACE, PAGE, IG]);
});
after(async () => {
  globalThis.fetch = realFetch;
  await app?.close();
  await db.pool.end();
  if (!TEST_DB) return;
  const admin = new pg.Client({ connectionString: TEST_DB });
  await admin.connect();
  await dropTestDatabase(admin, NAME);
  await admin.end();
});

test("comments come into the Page's Inbox, newest first, without the account's own", { skip }, async () => {
  const b = await refresh();
  assert.deepEqual(ig(b).map((t) => t.fbId), ["501", "502", "504"]);
  const [fresh, done, nameless] = ig(b);
  assert.partialDeepStrictEqual(fresh, { personName: "@mara.films", needsReply: true, unread: true, hidden: false, snippet: "This ending! Is there a part two?", permalink: "https://www.instagram.com/reel/1801/", post: { id: "1801", message: "The Last Boat 1801", picture: "https://scontent.cdninstagram.com/1801.jpg" } });
  assert.partialDeepStrictEqual(done, { needsReply: false, unread: false });
  assert.equal(nameless!.personName, "", "the screen says Instagram user");
  assert.deepEqual(b.counts, { message: 0, comment: 0, youtube: 0, instagram: 2 });
  assert.partialDeepStrictEqual(b.instagram, { account: "skye.valencia", reconnect: false, canRead: true, error: null });
  assert.ok(b.instagram!.syncedAt);
});

test("only posts with news are read again, and nothing within a minute", { skip }, async () => {
  await refresh();
  assert.equal(reads().length, 2);
  await list();
  assert.equal(insta.asked.length, 3, "opening the list again at once asks nothing");
  await refresh();
  assert.equal(reads().length, 2, "no count moved");
  insta.posts[1]!.comments.unshift({ id: "505", by: "35", name: "new", text: "First!", at: 0 });
  assert.equal(ig(await refresh())[0]!.fbId, "505");
  assert.deepEqual(reads().slice(2), ["GET 1802/comments"]);
  // What a count doesn't show is seen within the hour: a comment hidden in Instagram's own app.
  insta.posts[0]!.comments[0]!.hidden = true;
  await q(`UPDATE instagram_accounts SET comments_seen = jsonb_set(comments_seen, '{1801,1}', '1')`);
  assert.equal(ig(await refresh()).find((t) => t.fbId === "501")!.hidden, true);
});

test("long lists are followed: 60 comments on a post, and more replies than the list shows", { skip }, async () => {
  insta.repliesShown = 1;
  const replies = [1, 2, 3].map((n) => ({ id: `70${n}`, by: `4${n}`, name: `r${n}`, text: `reply ${n}`, at: 10 - n }));
  insta.posts = [{ id: "1801", comments: Array.from({ length: 60 }, (_, n) => ({ id: String(600 + n), by: `9${n}`, name: `p${n}`, text: "hi", at: n + 20, ...(n === 0 ? { replies } : {}) })) }];
  const b = await refresh();
  assert.equal(ig(b).length, 60);
  assert.equal((await call("owner", "GET", `/api/inbox/threads/${ig(b)[0]!.id}`)).body.items.length, 4);
});

test("nobody but the super admin sees them: not in the list, by id, in the counts, nor may they act", { skip }, async () => {
  const t = ig(await refresh())[0]!;
  const item = (await call("owner", "GET", `/api/inbox/threads/${t.id}`)).body.items[0].id;
  const theirs = await list("helper");
  assert.equal(theirs.status, 200, theirs.text);
  assert.equal(theirs.body.instagram, null);
  assert.deepEqual([ig(theirs.body), theirs.body.counts.instagram], [[], 0]);
  assert.equal((await call("helper", "GET", "/api/inbox/counts")).body.pages[PAGE].instagram, 0);
  assert.equal((await call("owner", "GET", "/api/inbox/counts")).body.pages[PAGE].instagram, 2);
  for (const who of ["helper", "stranger"]) {
    for (const [method, url, body] of [["GET", `/api/inbox/threads/${t.id}`], ["POST", `/api/inbox/threads/${t.id}/send`, { text: "hi" }], ["POST", `/api/inbox/items/${item}/hide`, { hidden: true }]] as const) {
      assert.ok([403, 404].includes((await call(who, method, url, body)).status), `${who} ${url}`);
    }
  }
  assert.deepEqual(insta.writes, []);
});

test("a person's reply goes to Instagram once and the thread no longer waits", { skip }, async () => {
  const t = ig(await refresh())[0]!;
  const send = (text: string, more: object = {}) => call("owner", "POST", `/api/inbox/threads/${t.id}/send`, { text, ...more });
  for (const [error, why] of [[{ code: 10 }, /instagram_manage_comments/], [{ code: 4 }, /limit/], [{ code: 190 }, /reconnected/], [{ code: 100, subcode: 33 }, /no longer on Instagram/], [{ code: 2 }, /didn't confirm/]] as const) {
    insta.writeError = error;
    assert.match((await send("There is.")).body.error, why);
  }
  insta.writeError = null;
  assert.equal((await send("x".repeat(2201))).status, 400, "longer than a comment can be");
  assert.deepEqual(insta.writes, []);
  const sent = await send(" There is. It comes out Friday. ");
  assert.equal(sent.status, 200, sent.text);
  assert.deepEqual(insta.writes, ["501/replies message=There+is.+It+comes+out+Friday."]);
  assert.equal(sent.body.thread.needsReply, false);
  // Instagram then lists the reply itself: it is the same one, still marked as sent by that person.
  insta.posts[0]!.count = 4;
  assert.equal((await refresh()).counts.instagram, 1);
  const { items } = (await call("owner", "GET", `/api/inbox/threads/${t.id}`)).body;
  assert.deepEqual(items.map((i: { fromPage: boolean; text: string; sentByName: string | null }) => [i.fromPage, i.text, i.sentByName]), [[false, "This ending! Is there a part two?", null], [true, "There is. It comes out Friday.", "owner"]]);
});

test("a reply without an answer says to look first, and is not counted as sent", { skip }, async () => {
  const t = ig(await refresh())[0]!;
  insta.loseAnswer = true;
  const r = await call("owner", "POST", `/api/inbox/threads/${t.id}/send`, { text: "hi" });
  assert.equal(r.status, 502);
  assert.match(r.body.error, /Check the post before sending it again/);
  assert.equal((await call("owner", "GET", `/api/inbox/threads/${t.id}`)).body.items.length, 1);
});

test("hiding and unhiding reach Instagram; a hidden comment can't be answered, and it can't be liked", { skip }, async () => {
  const t = ig(await refresh())[0]!;
  const item = (await call("owner", "GET", `/api/inbox/threads/${t.id}`)).body.items[0].id;
  const hide = (hidden: boolean) => call("owner", "POST", `/api/inbox/items/${item}/hide`, { hidden });
  assert.equal((await hide(true)).status, 200);
  const hidden = (await call("owner", "GET", `/api/inbox/threads/${t.id}`)).body;
  assert.deepEqual([hidden.thread.hidden, hidden.items[0].hidden], [true, true]);
  const refused = await call("owner", "POST", `/api/inbox/threads/${t.id}/send`, { text: "hi" });
  assert.equal(refused.status, 409);
  assert.match(refused.body.error, /Unhide this comment/);
  // Left out of the list by Instagram while hidden, it stays here so it can be shown again.
  const [gone] = insta.posts[0]!.comments.splice(0, 1);
  await age();
  assert.ok(ig(await refresh()).some((x) => x.fbId === "501"));
  insta.posts[0]!.comments.unshift(gone!);
  assert.equal((await hide(false)).status, 200);
  assert.deepEqual(insta.writes, ["501 hide=true", "501 hide=false"]);
  assert.equal((await call("owner", "POST", `/api/inbox/items/${item}/like`)).status, 400);
  insta.writeError = { code: 10 };
  assert.equal((await hide(true)).status, 403);
  assert.equal((await call("owner", "GET", `/api/inbox/threads/${t.id}`)).body.thread.hidden, false, "a refusal changes nothing here");
});

test("a comment, a reply or a post deleted on Instagram leaves the Inbox, one just sent doesn't", { skip }, async () => {
  await refresh();
  insta.posts[0]!.comments[1]!.replies = [];
  insta.posts[0]!.comments.splice(0, 1);
  assert.deepEqual(await refresh().then(stored), ["501", "502", "504"], "too new to be called deleted");
  await age();
  await q("UPDATE instagram_accounts SET comments_seen = '{}'");
  const b = await refresh();
  assert.deepEqual(await stored(), ["502", "504"]);
  assert.equal((await call("owner", "GET", `/api/inbox/threads/${ig(b).find((t) => t.fbId === "502")!.id}`)).body.items.length, 1);
  insta.posts.pop();
  insta.more = true; // there are older posts: this one may just have moved out of the newest
  await refresh();
  assert.deepEqual(await stored(), ["502", "504"]);
  insta.more = false;
  await refresh();
  assert.deepEqual(await stored(), ["502"]);
});

test("a missing permission, a lost token and a failure each say so, and what was read stays", { skip }, async () => {
  insta.scopes = ["instagram_basic"];
  let b = await refresh();
  assert.partialDeepStrictEqual(b.instagram, { canRead: false, error: null, syncedAt: null });
  assert.deepEqual(insta.asked, [], "nothing is asked without it");
  insta.scopes.push("instagram_manage_comments");
  assert.equal(ig(await refresh()).length, 3);
  insta.error = { code: 4 };
  b = await refresh();
  assert.match(b.instagram!.error!, /limit/);
  assert.equal(ig(b).length, 3);
  // One post's fault doesn't keep the others.
  Object.assign(insta, { error: null, postError: { code: 100, message: "odd" } });
  insta.posts[0]!.count = 9;
  assert.match((await refresh()).instagram!.error!, /Couldn't load/);
  insta.postError = null;
  assert.equal((await refresh()).instagram!.error, null);
  insta.error = { code: 190 };
  await refresh();
  b = (await list()).body;
  assert.partialDeepStrictEqual(b.instagram, { reconnect: true, error: null });
  assert.equal(ig(b).length, 3);
});

test("switched off, Instagram isn't mentioned and nothing is asked", { skip }, async () => {
  await refresh();
  Object.assign(config.instagram, { on: false });
  insta.asked = [];
  const b = await refresh();
  assert.deepEqual([b.instagram, ig(b), insta.asked], [null, [], []]);
});

test("the timed job reads the accounts that are due, beside the posting", { skip }, async () => {
  const cron = () => call("cron", "GET", "/api/cron/instagram");
  const r = await cron();
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(r.body.comments, { read: 1 });
  assert.equal((await stored()).length, 3);
  assert.deepEqual((await cron()).body.comments, { read: 0 }, "read less than five minutes ago");
  insta.error = { code: 4 };
  await q("UPDATE instagram_accounts SET comments_started_at = 'epoch'");
  assert.equal((await cron()).status, 200, "Instagram's refusal isn't the job's failure");
});

test("notes stay with their comments, the AI never reads these people, and disconnecting takes it all", { skip }, async () => {
  // A person on Facebook with the same number as an Instagram one: nothing below may touch them.
  await q("INSERT INTO inbox_person_notes (page_id, person_id, notes) VALUES ($1, '31', 'From Facebook')", [PAGE]);
  const b = await refresh();
  for (const id of ["501", "502"]) {
    const t = ig(b).find((x) => x.fbId === id)!;
    assert.equal((await call("owner", "PUT", `/api/inbox/threads/${t.id}/notes`, { notes: "Likes boats" })).status, 200);
    const ai = await call("owner", "POST", `/api/inbox/threads/${t.id}/insight`, {});
    assert.equal(ai.status, 400);
    assert.match(ai.body.error, /doesn't read Instagram commenters/);
  }
  assert.deepEqual(await noted(), ["31", "ig:31", "ig:32"]);
  // 30 days after its last comment a thread goes, and its writer's notes with it.
  await q("UPDATE inbox_threads SET last_activity_at = now() - interval '31 days' WHERE fb_id = '502'");
  await refresh();
  assert.deepEqual([await stored(), await noted()], [["501", "504"], ["31", "ig:31"]]);
  assert.equal((await call("owner", "DELETE", `/api/pages/${PAGE}/instagram`)).status, 200);
  assert.deepEqual([await stored(), await noted()], [[], ["31"]]);
  assert.equal((await list()).body.instagram, null);
});

test("an account lost for 29 days, or replaced by another, takes its comments along", { skip }, async () => {
  const { accountUpkeep, link } = await import("./account.js");
  const { inWorkspace } = await import("../workspace.js");
  await refresh();
  await q("UPDATE instagram_accounts SET lost_at = now() - interval '30 days'");
  assert.equal((await accountUpkeep()).dropped, 1);
  assert.deepEqual(await stored(), []);
  await inWorkspace(FIRST_WORKSPACE, () => link(OWNER, PAGE, IG));
  await refresh();
  assert.equal((await stored()).length, 3);
  await inWorkspace(FIRST_WORKSPACE, () => link(OWNER, PAGE, IG));
  assert.equal((await stored()).length, 3, "the same account again keeps them");
  insta.linked = { id: "17841400000000002", username: "other" };
  await inWorkspace(FIRST_WORKSPACE, () => link(OWNER, PAGE, "17841400000000002"));
  assert.deepEqual(await stored(), []);
});

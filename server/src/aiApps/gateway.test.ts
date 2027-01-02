import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { after, before, test } from "node:test";
import type { FastifyInstance } from "fastify";
import pg from "pg";
import { dropTestDatabase } from "../testDatabase.js";

/**
 * The gateway for AI apps from the first request to a published post, over HTTP, with a stand-in Facebook: signing in,
 * what each permission lets through, approval, never posting twice, and taking access away.
 *
 * Needs TEST_DATABASE_URL: a throwaway local Postgres. It makes a database of its own there and drops it at the end.
 */
const TEST_DB = process.env.TEST_DATABASE_URL;
if (TEST_DB && !/@?(localhost|127\.0\.0\.1)[:/]/.test(TEST_DB)) throw new Error("TEST_DATABASE_URL must be on this computer.");
const NAME = `ai_apps_test_${process.pid}`;
const own = new URL(TEST_DB ?? "postgres://nobody@127.0.0.1:1/none");
own.pathname = `/${NAME}`;
const HOME = "https://pages.test";
Object.assign(process.env, {
  VERCEL: "",
  DATABASE_URL: own.href,
  TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString("base64"),
  APP_URL: HOME,
  CRON_SECRET: "cron",
  R2_ENDPOINT: "http://storage.test",
  R2_ACCESS_KEY_ID: "k",
  R2_SECRET_ACCESS_KEY: "s",
  R2_BUCKET: "b",
});

const skip = !TEST_DB && "needs TEST_DATABASE_URL";
const db = await import("../db.js");
const { q, one } = db;
const { FIRST_WORKSPACE } = await import("../migrations/workspaces.js");
const { useFetcher } = await import("./media.js");
const { aiClient } = await import("./clients.js");

const OWNER = "aaaaaaaa-0000-4000-8000-000000000001";
const HELPER = "aaaaaaaa-0000-4000-8000-000000000002";
const PAGE = "7100000001";
const OTHER = "7100000002";
const TOKEN = "facebook-page-token-that-must-never-show";
const CLIENT = "https://chatgpt.com/oauth/client.json";
const BACK = "https://chatgpt.com/connector_platform_oauth_redirect";
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(60, 7)]);
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypisom"), Buffer.alloc(88, 9)]);
const LINK = "https://files.example/secret-download-link";

let app: FastifyInstance;
const cookies: Record<string, string> = {};
const realFetch = globalThis.fetch;
/** Posts of the Page that are scheduled and not out yet. */
let scheduledIds = new Set<string>();
/** What Facebook was asked to change, and what the bucket holds. */
let changes: string[] = [];
const bucket = new Map<string, Buffer>();
/** How the next publish goes: works, is refused, or gets no answer. */
let publishing: "ok" | "refused" | "silent" = "ok";
/** What Facebook answers when a cover is set, after taking the photo. */
let coverError: { status: number; code: number } | null = null;
let posts = 0;
let downloads = 0;
/** What was sent in Messenger, as Facebook got it. */
let messages: string[] = [];
/** What Facebook says the token may do; null when it won't say. */
let tokenScopes: string[] | null = ["pages_manage_posts", "read_insights"];
/** How the Page looks on Facebook, and what it was sent to change that. */
let look: Record<string, string> = {};
let looks: Record<string, string>[] = [];
/** What the app's download link leads to. */
let file = PNG;

async function outside(input: unknown, init?: RequestInit): Promise<Response> {
  const req = input instanceof Request ? input : new Request(String(input), init);
  const url = new URL(req.url);
  if (url.hostname === "storage.test") {
    const key = url.pathname;
    if (req.method === "PUT") bucket.set(key, Buffer.from(await req.arrayBuffer()));
    if (req.method === "DELETE") bucket.delete(key);
    if (req.method === "POST") for (const m of (await req.text()).matchAll(/<Key>(.*?)<\/Key>/g)) bucket.delete(`/b/${m[1]}`);
    const found = bucket.get(key);
    if (req.method === "HEAD") return new Response(null, found ? { headers: { "content-length": String(found.length), "content-type": "video/mp4" } } : { status: 404 });
    const part = req.headers.get("range")?.match(/bytes=(\d+)-(\d+)/);
    if (req.method === "GET" && found && part) return new Response(new Uint8Array(found.subarray(Number(part[1]), Number(part[2]) + 1)), { status: 206 });
    if (req.method === "GET") return found ? new Response(new Uint8Array(found)) : new Response("", { status: 404 });
    return new Response("<DeleteResult/>");
  }
  if (url.hostname === "rupload.facebook.com") {
    changes.push(`reel file ${(await req.arrayBuffer()).byteLength}`);
    return Response.json({ success: true });
  }
  assert.equal(url.hostname, "graph.facebook.com");
  assert.ok(!req.url.includes(TOKEN), "the token must not be in an address");
  assert.ok(req.headers.get("authorization")?.endsWith(TOKEN));
  const path = url.pathname.replace(/^\/v[\d.]+\//, "");
  if (path === "debug_token") return Response.json({ data: { is_valid: true, expires_at: 0, ...(tokenScopes ? { scopes: tokenScopes } : {}) } });
  if (req.method !== "GET") {
    if (/\/(videos|video_reels)$/.test(path)) {
      const sent = Object.fromEntries(await req.formData());
      const phase = String(sent.upload_phase);
      changes.push(`${path.split("/")[1]} ${phase}`);
      if (phase === "finish") {
        if (publishing === "silent") throw new TypeError("fetch failed");
        assert.match(String(sent.description), /Watch this/);
      }
      // Two pieces, so a video takes more than one step.
      const from = phase === "transfer" ? Number(sent.start_offset) + 50 : 0;
      return Response.json({ video_id: "8800", upload_url: "https://rupload.facebook.com/video-upload/8800", upload_session_id: "s1", start_offset: String(from), end_offset: String(Math.min(from + 50, MP4.length)), success: true });
    }
    if (path.endsWith("/messages")) messages.push(decodeURIComponent((await req.clone().text()).replaceAll("+", " ")));
    changes.push(`${req.method} ${path}`);
    const plain = path === PAGE || path === `${PAGE}/picture` ? Object.fromEntries(new URLSearchParams(await req.clone().text())) : null;
    if (plain) looks.push(plain);
    if (plain?.cover && coverError) return Response.json({ error: { message: "Something went wrong", code: coverError.code } }, { status: coverError.status });
    if (plain && publishing === "ok") Object.assign(look, plain);
    if (publishing === "silent") throw new TypeError("fetch failed");
    if (publishing === "refused") return Response.json({ error: { message: `No, ${TOKEN}`, code: 200 } }, { status: 403 });
    return Response.json({ id: `${PAGE}_${++posts}`, post_id: `${PAGE}_${posts}`, success: true, ...(path.endsWith("/messages") ? { message_id: `m_${posts}` } : {}) });
  }
  if (path === PAGE && /cover|^picture/.test(url.searchParams.get("fields") ?? "")) return Response.json({ id: PAGE, name: "Page One", username: "pageone", about: look.about, description: look.description, website: look.website, ...(look.cover ? { cover: { source: "https://scontent.fbcdn.test/cover.jpg" } } : {}), picture: { data: { url: "https://scontent.fbcdn.test/picture.jpg", is_silhouette: !look.picture } } });
  if (path.endsWith("/conversations")) return Response.json({ data: [] });
  if (path.endsWith("/published_posts")) return Response.json({ data: [{ id: `${PAGE}_5`, message: "Hello", created_time: new Date().toISOString().replace("Z", "+0000"), reactions: { summary: { total_count: 4 } } }] });
  if (path === `${OTHER}_1`) return Response.json({ id: path, message: "not yours", from: { id: OTHER } });
  // A post that still waits to go out says so when asked.
  if (path.startsWith(`${PAGE}_`) && url.searchParams.get("fields")?.includes("is_published")) return Response.json({ id: path, message: `Old copy ${path.split("_")[1]}`, from: { id: PAGE }, is_published: !scheduledIds.has(path), ...(scheduledIds.has(path) ? { scheduled_publish_time: 1830000000 } : {}) });
  if (path.startsWith(`${PAGE}_`)) return Response.json({ id: path, message: "Hello", from: { id: PAGE }, permalink_url: `https://www.facebook.com/${path}`, like: { summary: { total_count: 3 } } });
  return Response.json({ id: path });
}

const http = async (method: "GET" | "POST" | "PATCH" | "DELETE", url: string, body?: object | string, headers: Record<string, string> = {}) => {
  const r = await app.inject({ method, url, headers, ...(body ? { payload: body } : {}) });
  assert.ok(!r.body.includes(TOKEN), `${url} shows the Facebook token`);
  assert.ok(!r.body.includes(LINK), `${url} shows a download link`);
  // Anything a test reads out of an answer is up to that test.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return { status: r.statusCode, headers: r.headers, body: (r.body.startsWith("{") ? r.json() : r.body) as any };
};
const as = (who: "owner" | "helper") => ({ cookie: cookies[who]! });
const form = (o: Record<string, string>) => http("POST", "/api/oauth/token", new URLSearchParams(o).toString(), { "content-type": "application/x-www-form-urlencoded" });

const ask = (over: Record<string, string> = {}) => {
  const verifier = randomBytes(32).toString("base64url");
  return {
    verifier,
    request: { response_type: "code", client_id: CLIENT, redirect_uri: BACK, code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256", resource: `${HOME}/api/mcp`, state: "st&te", ...over },
  };
};
interface Grant {
  pageIds: string[];
  scopes: string[];
  approveIn: "chat" | "app";
  noDailyCap?: boolean;
}
const ALL: Grant = { pageIds: [PAGE], scopes: ["pages:publish", "pages:manage", "pages:delete"], approveIn: "chat" };
async function codeFor(grant: Partial<Grant> = {}) {
  const { verifier, request } = ask();
  const r = await http("POST", "/api/ai-connections/approve", { request, ...ALL, ...grant }, as("owner"));
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const url = new URL(r.body.redirectTo);
  assert.equal(url.origin + url.pathname, BACK);
  assert.equal(url.searchParams.get("state"), "st&te");
  assert.equal(url.searchParams.get("iss"), HOME);
  return { grant_type: "authorization_code", code: url.searchParams.get("code")!, client_id: CLIENT, redirect_uri: BACK, code_verifier: verifier, resource: `${HOME}/api/mcp` };
}
async function connect(grant: Partial<Grant> = {}) {
  const r = await form(await codeFor(grant));
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const id = (await one<{ id: string }>("SELECT id FROM ai_connections WHERE revoked_at IS NULL AND connected_at IS NOT NULL ORDER BY connected_at DESC LIMIT 1"))!.id;
  return { id, access: r.body.access_token as string, refresh: r.body.refresh_token as string };
}
const rpc = async (access: string, method: string, params: object = {}) => {
  const r = await http("POST", "/api/mcp", { jsonrpc: "2.0", id: 1, method, params }, { authorization: `Bearer ${access}`, accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18" });
  // Apps on the older protocol get the answer as a one-event stream.
  return typeof r.body === "string" && r.body.includes("data:") ? { ...r, body: JSON.parse(r.body.split("\n").find((l) => l.startsWith("data:"))!.slice(5)) } : r;
};
/** Calls a tool; gives back its answer and whether it was an error. */
async function use(access: string, name: string, args: object) {
  const r = await rpc(access, "tools/call", { name, arguments: args });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const said = r.body;
  assert.ok(said.result, JSON.stringify(said));
  const text = said.result.content[0].text as string;
  return { error: !!said.result.isError, meta: said.result._meta, text, out: text.startsWith("{") ? JSON.parse(text) : null };
}
const image = { download_url: LINK, file_id: "file_1", mime_type: "image/png" };
const confirm = (access: string, a: { approval_id: string; page_id: string; tool: string }) => use(access, "confirm_action", { approval_id: a.approval_id, page_id: a.page_id, tool: a.tool });

before(async () => {
  if (!TEST_DB) return;
  const admin = new pg.Client({ connectionString: TEST_DB });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${NAME}`);
  await admin.end();
  await db.ready();
  globalThis.fetch = outside as typeof fetch;
  useFetcher(async () => {
    downloads++;
    return file;
  });
  // So the app's public document needn't be fetched.
  await aiClient(CLIENT, async () => Buffer.from(JSON.stringify({ client_id: CLIENT, client_name: "ChatGPT", redirect_uris: [BACK] })));
  const { encryptSecret } = await import("../security.js");
  for (const [id, role] of [[OWNER, "owner"], [HELPER, "contributor"]] as const) {
    await q("INSERT INTO users (id, email, name, role) VALUES ($1, $2, $3, 'contributor')", [id, `${role}@ai.test`, role]);
    await q("INSERT INTO workspace_members (workspace_id, user_id, role, status, uploads_per_day, ai_per_day, accepted_at) VALUES ($1, $2, $3, 'active', 5, 5, now())", [FIRST_WORKSPACE, id, role]);
  }
  for (const id of [PAGE, OTHER]) await q("INSERT INTO pages (id, name, token_enc, workspace_id) VALUES ($1, $2, $3, $4)", [id, `Page ${id}`, encryptSecret(TOKEN), FIRST_WORKSPACE]);
  const { createSession, COOKIE } = await import("../auth.js");
  cookies.owner = `${COOKIE}=${await createSession(OWNER, FIRST_WORKSPACE)}`;
  cookies.helper = `${COOKIE}=${await createSession(HELPER, FIRST_WORKSPACE)}`;
  const { buildApp } = await import("../app.js");
  app = await buildApp();
  await app.ready();
});
after(async () => {
  globalThis.fetch = realFetch;
  useFetcher(null);
  await app?.close();
  await db.pool.end();
  if (!TEST_DB) return;
  const admin = new pg.Client({ connectionString: TEST_DB });
  await admin.connect();
  await dropTestDatabase(admin, NAME);
  await admin.end();
});

test("an app that isn't signed in is told where to sign in", { skip }, async () => {
  const r = await http("POST", "/api/mcp", { jsonrpc: "2.0", id: 1, method: "tools/list" });
  assert.equal(r.status, 401);
  assert.match(String(r.headers["www-authenticate"]), /resource_metadata="https:\/\/pages\.test\/\.well-known\/oauth-protected-resource\/api\/mcp"/);
  const doc = await http("GET", "/.well-known/oauth-protected-resource/api/mcp");
  assert.equal(doc.body.resource, `${HOME}/api/mcp`);
  const server = await http("GET", "/.well-known/oauth-authorization-server");
  assert.equal(server.body.issuer, HOME);
  assert.deepEqual(server.body.code_challenge_methods_supported, ["S256"]);
  assert.equal(server.body.client_id_metadata_document_supported, true);
  assert.equal((await http("GET", "/api/mcp")).status, 405);
  assert.equal((await http("POST", "/api/mcp", { jsonrpc: "2.0", id: 1, method: "tools/list" }, { origin: "https://evil.example" })).status, 403);
});

test("only a request from a known app that adds up can be approved, and only by the super admin", { skip }, async () => {
  for (const bad of [{ client_id: "https://evil.example/client.json" }, { client_id: "https://chatgpt.com.evil.example/c" }, { redirect_uri: "https://chatgpt.com/other" }, { code_challenge_method: "plain" }, { resource: "https://elsewhere.test/mcp" }, { response_type: "token" }])
    assert.equal((await http("POST", "/api/ai-connections/approve", { request: ask(bad).request, ...ALL }, as("owner"))).status, 400, JSON.stringify(bad));
  assert.equal((await http("POST", "/api/ai-connections/approve", { request: ask().request, ...ALL }, as("helper"))).status, 403);
  assert.equal((await http("POST", "/api/ai-connections/approve", { request: ask().request, ...ALL })).status, 401);
  assert.equal((await http("POST", "/api/ai-connections/approve", { request: ask().request, ...ALL, pageIds: ["999"] }, as("owner"))).status, 400);
  const shown = await http("POST", "/api/ai-connections/request", ask({ scope: "pages:read pages:publish" }).request, as("owner"));
  assert.equal(shown.body.app.host, "chatgpt.com");
  assert.deepEqual(shown.body.scopes.filter((s: { asked: boolean }) => s.asked).map((s: { id: string }) => s.id), ["pages:read", "pages:publish"]);
});

test("a code works once, with its own verifier; using it twice ends the connection", { skip }, async () => {
  const wrong = await codeFor();
  assert.equal((await form({ ...wrong, code_verifier: "x".repeat(43) })).body.error, "invalid_grant");
  assert.equal((await form(wrong)).body.error, "invalid_grant", "a failed try spends the code");
  const good = await codeFor();
  const first = await form(good);
  assert.equal(first.status, 200);
  assert.equal((await rpc(first.body.access_token, "tools/list")).status, 200);
  assert.equal((await form(good)).body.error, "invalid_grant");
  assert.equal((await rpc(first.body.access_token, "tools/list")).status, 401);
  const kept = JSON.stringify(await q("SELECT t.*, c.* FROM ai_tokens t, ai_auth_codes c"));
  assert.ok(!kept.includes(first.body.access_token) && !kept.includes(good.code), "only hashes are stored");
});

test("refreshing changes the token; an old one used later ends the connection", { skip }, async () => {
  const c = await connect();
  const again = { grant_type: "refresh_token", refresh_token: c.refresh, client_id: CLIENT };
  assert.equal((await form({ ...again, client_id: "https://claude.ai/x" })).body.error, "invalid_grant");
  const next = await form(again);
  assert.equal(next.status, 200);
  assert.notEqual(next.body.refresh_token, c.refresh);
  assert.equal((await form(again)).status, 200, "a lost answer may be asked for again at once");
  await q("UPDATE ai_tokens SET used_at = now() - interval '5 minutes' WHERE used_at IS NOT NULL");
  assert.equal((await form(again)).body.error, "invalid_grant");
  assert.equal((await rpc(next.body.access_token, "tools/list")).status, 401);
});

test("the daily cap on YouTube is lifted only when the person ticks it while connecting, and the app is told", { skip }, async () => {
  const YOUTUBE = ["youtube:read", "youtube:publish"];
  const cases: [Partial<Grant>, boolean][] = [[{ scopes: YOUTUBE }, false], [{ scopes: YOUTUBE, noDailyCap: true }, true], [{ noDailyCap: true }, false]];
  for (const [grant, lifted] of cases) {
    const c = await connect(grant);
    assert.equal((await one<{ no_daily_cap: boolean }>("SELECT no_daily_cap FROM ai_connections WHERE id = $1", [c.id]))!.no_daily_cap, lifted);
    const tools = (await rpc(c.access, "tools/list")).body.result.tools as { name: string; description: string }[];
    assert.match(tools.find((t) => t.name === "youtube_publish_video")!.description, lifted ? /As many a day as YouTube takes/ : /10 a day/);
  }
});

test("lists every tool, says which take files, and marks what changes things", { skip }, async () => {
  const c = await connect();
  const { TOOL_NAMES } = await import("./catalog.js");
  const r = await rpc(c.access, "tools/list");
  const tools = r.body.result.tools as { name: string; inputSchema: { properties: Record<string, { items?: { properties: object } }> }; annotations: Record<string, boolean>; _meta: Record<string, unknown> }[];
  assert.deepEqual(tools.map((t) => t.name).sort(), [...TOOL_NAMES, "confirm_action", "get_action_status", "card_answer", "test_card", "press_test_card", "report_test_card", "publish_videos", "confirm_videos", "get_videos_status", "videos_answer", "delete_scheduled_posts", "get_delete_status"].sort());
  assert.deepEqual(tools.find((t) => t.name === "videos_answer")!._meta.ui, { visibility: ["app"] });
  const photo = tools.find((t) => t.name === "publish_photo")!;
  assert.deepEqual(photo._meta["openai/fileParams"], ["images"]);
  assert.deepEqual(tools.find((t) => t.name === "youtube_publish_video")!._meta["openai/fileParams"], ["thumbnail"]);
  assert.deepEqual(Object.keys(photo.inputSchema.properties.images!.items!.properties).sort(), ["download_url", "file_id", "file_name", "mime_type"]);
  assert.equal(tools.find((t) => t.name === "confirm_action")!.annotations.destructiveHint, true);
  assert.equal(tools.find((t) => t.name === "get_posts")!.annotations.readOnlyHint, true);
});

test("speaks the current protocol too, where every call stands alone", { skip }, async () => {
  const c = await connect();
  const r = await http(
    "POST",
    "/api/mcp",
    { jsonrpc: "2.0", id: 1, method: "tools/list", params: { _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientInfo": { name: "t", version: "1" }, "io.modelcontextprotocol/clientCapabilities": {} } } },
    { authorization: `Bearer ${c.access}`, accept: "application/json, text/event-stream", "mcp-protocol-version": "2026-07-28", "mcp-method": "tools/list" },
  );
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.ok(r.body.result.tools.length > 20);
});

test("reads only the Pages it was given", { skip }, async () => {
  const c = await connect();
  assert.deepEqual((await use(c.access, "list_pages", {})).out.pages.map((p: { page_id: string }) => p.page_id), [PAGE]);
  assert.equal((await use(c.access, "get_posts", { page_id: PAGE })).out.posts[0].reactions, 4);
  assert.equal((await use(c.access, "get_reactions", { page_id: PAGE, post_id: `${PAGE}_5` })).out.total, 3);
  assert.equal((await use(c.access, "check_token_status", { page_id: PAGE })).out.expires_at, "never");
  assert.equal((await use(c.access, "check_page_permissions", { page_id: PAGE })).out.permissions.find((p: { permission: string }) => p.permission === "pages_manage_engagement").granted, false);
  assert.equal((await use(c.access, "get_star_senders", { page_id: PAGE })).out.supported, false);
  assert.ok((await use(c.access, "get_posts", { page_id: OTHER })).error);
  assert.ok((await use(c.access, "get_post_details", { page_id: PAGE, post_id: `${OTHER}_1` })).error, "another Page's post under this Page's id");
  assert.ok((await use(c.access, "create_text_post", { page_id: OTHER, message: "x" })).error);
});

test("a photo is posted once: after a yes, however often it is confirmed or sent again", { skip }, async () => {
  const c = await connect();
  changes = [];
  const args = { page_id: PAGE, message: "Merry Christmas", images: [image] };
  const p = await use(c.access, "publish_photo", args);
  assert.equal(p.out.status, "waiting", p.text);
  assert.deepEqual(changes, [], "nothing reaches Facebook before the yes");
  assert.equal((await use(c.access, "publish_photo", args)).out.approval_id, p.out.approval_id, "the same request waits once");
  const both = await Promise.all([confirm(c.access, p.out), confirm(c.access, p.out)]);
  assert.equal(changes.filter((x) => x.endsWith("/photos")).length, 1);
  const done = both.map((b) => b.out).find((o) => o.status === "done");
  assert.match(done.result.post_id, new RegExp(`^${PAGE}_\\d+$`));
  assert.match(done.result.permalink, /^https:\/\/www\.facebook\.com\//);
  assert.deepEqual((await confirm(c.access, p.out)).out.result, done.result);
  const repeat = await use(c.access, "publish_photo", args);
  assert.equal(repeat.out.status, "done");
  assert.equal(repeat.out.approval_id, p.out.approval_id);
  assert.equal((await use(c.access, "publish_photo", { ...args, allow_duplicate: true })).out.status, "waiting");
  assert.equal(changes.filter((x) => x.endsWith("/photos")).length, 1);
  assert.ok(downloads > 0);
  const kept = JSON.stringify([await q("SELECT * FROM ai_actions"), await q("SELECT * FROM ai_media")]);
  assert.ok(!kept.includes(LINK) && !kept.includes(TOKEN), "no download link or token is stored");
});

test("#AIGenerated is added only when asked for", { skip }, async () => {
  // The tests sign in more often than one address may in a minute.
  await q("DELETE FROM login_attempts WHERE key LIKE 'oauth:%'");
  const c = await connect();
  const label = async (name: string, args: object) => {
    const r = await use(c.access, name, { page_id: PAGE, message: `Label ${name} ${JSON.stringify(args).length}`, ...args });
    assert.ok(!r.error, r.text);
    return (await one<{ on: boolean }>("SELECT (input->>'ai_label')::boolean AS on FROM ai_actions WHERE id = $1", [r.out.approval_id]))!.on;
  };
  const scheduled_for = new Date(Date.now() + 86_400_000).toISOString();
  assert.equal(await label("publish_photo", { images: [image] }), false);
  assert.equal(await label("schedule_post", { images: [image], scheduled_for }), false);
  assert.equal(await label("publish_photo", { images: [image], ai_label: true }), true);
  const id = "aaaaaaaa-0000-4000-8000-0000000000aa";
  await q("INSERT INTO photo_posts (id, page_id, status, created_by) VALUES ($1, $2, 'draft', $3)", [id, PAGE, OWNER]);
  assert.deepEqual(await one("SELECT ai_label FROM photo_posts WHERE id = $1", [id]), { ai_label: false }, "a new draft");
  await q("DELETE FROM photo_posts WHERE id = $1", [id]);
});

test("a refused post says why; one without an answer is never tried again", { skip }, async () => {
  const c = await connect();
  publishing = "refused";
  const no = await confirm(c.access, (await use(c.access, "create_text_post", { page_id: PAGE, message: "refused" })).out);
  assert.equal(no.out.status, "failed");
  assert.match(no.out.error, /permission/);
  publishing = "silent";
  const lost = await use(c.access, "create_text_post", { page_id: PAGE, message: "lost" });
  assert.equal((await confirm(c.access, lost.out)).out.status, "unknown");
  publishing = "ok";
  changes = [];
  assert.equal((await confirm(c.access, lost.out)).out.status, "unknown");
  assert.equal((await use(c.access, "create_text_post", { page_id: PAGE, message: "lost" })).out.status, "unknown");
  assert.deepEqual(changes, []);
});

test("a video and a Reel go out once, piece by piece, and leave no copy behind", { skip }, async () => {
  const c = await connect();
  file = MP4;
  try {
    const video = { download_url: LINK, file_id: "file_2", mime_type: "video/mp4" };
    for (const [tool, steps] of [["publish_video", ["videos start", "videos transfer", "videos transfer", "videos finish"]], ["publish_reel", ["video_reels start", "reel file 100", "video_reels finish"]]] as const) {
      changes = [];
      publishing = "ok";
      const p = await use(c.access, tool, { page_id: PAGE, title: "A movie", message: `Watch this ${tool}`, video });
      assert.equal(p.out?.status, "waiting", p.text);
      assert.deepEqual(changes, []);
      const done = await confirm(c.access, p.out);
      assert.equal(done.out.status, "done", done.text);
      assert.equal(done.out.result.video_id, "8800");
      await confirm(c.access, p.out);
      assert.deepEqual(changes, steps);

      changes = [];
      publishing = "silent";
      const lost = await use(c.access, tool, { page_id: PAGE, title: "A movie", message: `Watch this ${tool} again`, video });
      assert.equal((await confirm(c.access, lost.out)).out.status, "unknown", "Facebook may have it, so it isn't called failed");
      const sent = changes.length;
      await confirm(c.access, lost.out);
      assert.equal(changes.length, sent, "never sent again by itself");
    }
    file = PNG;
    assert.ok((await use(c.access, "publish_video", { page_id: PAGE, title: "A movie", message: "Not a video", video: { ...video, file_id: "file_3" } })).error);
    const kept = await q<{ status: string; video_path: string | null }>("SELECT status, video_path FROM batches ORDER BY created_at");
    assert.deepEqual(kept.map((b) => [b.status, !!b.video_path]), [["published", false], ["failed", true], ["published", false], ["failed", true]]);
  } finally {
    file = PNG;
    publishing = "ok";
  }
});

/** A movie uploaded in Page Manager, its file already in the bucket. */
async function upload(id: string, page: string | null, over: Record<string, unknown> = {}) {
  bucket.set(`/b/movies/${id}.mp4`, MP4);
  await q("INSERT INTO batches (id, title, format, page_id, video_path, video_name, video_bytes, workspace_id, uploaded_by, fb_video_id, status) VALUES ($1, 'Its own title', 'video', $2, $3, 'v.mp4', $4, $5, $6, $7, $8)", [
    id, page, `movies/${id}.mp4`, MP4.length, FIRST_WORKSPACE, HELPER, over.fbVideoId ?? null, over.status ?? "new",
  ]);
  return { page_id: PAGE, title: "Approved title", message: `Watch this ${id}`, upload_id: id };
}

test("an uploaded movie goes out only as it was approved, to the Page it was approved for", { skip }, async () => {
  const c = await connect();
  // No Page yet: it gets the approved one, with the approved words.
  const free = await use(c.access, "publish_video", await upload("free", null));
  assert.equal((await confirm(c.access, free.out)).out.status, "done");
  assert.deepEqual(await one("SELECT page_id, title, caption, status FROM batches WHERE id = 'free'"), { page_id: PAGE, title: "Approved title", caption: "Watch this free", status: "published" });

  for (const [id, change] of [["moved", `page_id = '${OTHER}'`], ["swapped", "video_path = 'movies/other.mp4'"], ["covered", "thumb_path = 'movies/new.jpg'"], ["reshaped", "format = 'reel'"], ["sending", "status = 'uploading'"], ["posted", "status = 'published'"]] as const) {
    const p = await use(c.access, "publish_video", await upload(id, PAGE));
    assert.equal(p.out?.status, "waiting", p.text);
    await q(`UPDATE batches SET ${change} WHERE id = $1`, [id]);
    changes = [];
    const r = await confirm(c.access, p.out);
    assert.equal(r.out.status, "failed", id);
    assert.match(r.out.error, /changed or posted/);
    assert.deepEqual(changes, [], id);
    assert.equal((await one<{ caption: string }>("SELECT caption FROM batches WHERE id = $1", [id]))!.caption, "", "someone else's movie keeps its words");
  }

  const tried = await upload("tried", PAGE, { fbVideoId: "8801", status: "failed" });
  assert.match((await use(c.access, "publish_video", tried)).text, /may be on the Page/);
  const listed = (await use(c.access, "list_uploads", { page_id: PAGE })).out.uploads.map((u: { upload_id: string }) => u.upload_id);
  assert.ok(!listed.includes("tried") && !listed.includes("moved"));
});

test("a post Facebook took is never called failed, even when our database breaks right after", { skip }, async () => {
  const c = await connect();
  await q(`CREATE FUNCTION break_it() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.fb_post_id LIKE '${PAGE}%' THEN RAISE EXCEPTION 'connection lost'; END IF; RETURN NEW; END $$`);
  await q("CREATE TRIGGER break_it BEFORE UPDATE ON photo_posts FOR EACH ROW EXECUTE FUNCTION break_it()");
  try {
    const args = { page_id: PAGE, message: "Broken afterwards" };
    changes = [];
    const p = await use(c.access, "create_text_post", args);
    assert.equal((await confirm(c.access, p.out)).out.status, "unknown");
    assert.equal(changes.length, 1);
    assert.equal((await use(c.access, "create_text_post", args)).out.status, "unknown", "asking again gives the same answer, not a new post");
  } finally {
    await q("DROP TRIGGER break_it ON photo_posts");
    await q("DROP FUNCTION break_it()");
  }
});

test("the same post waiting twice goes out once, unless a second one was asked for", { skip }, async () => {
  const c = await connect();
  const second = await one<{ id: string }>("INSERT INTO ai_connections (workspace_id, user_id, client_id, client_name, page_ids, scopes, connected_at) VALUES ($1, $2, 'https://claude.ai/x', 'Claude', $3, $4, now()) RETURNING id", [FIRST_WORKSPACE, OWNER, [PAGE], ["pages:read", "pages:publish"]]);
  const p = await use(c.access, "create_text_post", { page_id: PAGE, message: "From two apps" });
  const twin = async (again: boolean) =>
    (await one<{ id: string }>("INSERT INTO ai_actions (workspace_id, connection_id, user_id, page_id, tool, status, input, input_hash, again, expires_at) SELECT workspace_id, $2, user_id, page_id, tool, 'waiting', input, input_hash, $3, expires_at FROM ai_actions WHERE id = $1 RETURNING id", [p.out.approval_id, second!.id, again]))!.id;
  const other = await twin(false);
  changes = [];
  const [a, b] = await Promise.all([confirm(c.access, p.out), http("POST", `/api/ai-actions/${other}/approve`, {}, as("owner"))]);
  assert.deepEqual([a.out.status, b.body.status].sort(), ["done", "refused"]);
  assert.equal(changes.length, 1);
  const wanted = await twin(true);
  assert.equal((await http("POST", `/api/ai-actions/${wanted}/approve`, {}, as("owner"))).body.status, "done");
  assert.equal(changes.length, 2);

  // Access taken away while something still waits, as when a file was coming in at that moment.
  const late = await twin(true);
  await q("UPDATE ai_connections SET revoked_at = now() WHERE id = $1", [second!.id]);
  await http("POST", `/api/ai-actions/${late}/approve`, {}, as("owner"));
  assert.equal(changes.length, 2);
  await q("DELETE FROM ai_connections WHERE id = $1", [second!.id]);
});

test("limits hold for calls made at the same moment, and calls come one per request", { skip }, async () => {
  const { allow } = await import("../auth.js");
  const let_in = await Promise.all(Array.from({ length: 12 }, () => allow("test-burst", 3, 1)));
  assert.equal(let_in.filter(Boolean).length, 3);
  const c = await connect();
  const call = { jsonrpc: "2.0", id: 1, method: "tools/list" };
  assert.equal((await app.inject({ method: "POST", url: "/api/mcp", headers: { authorization: `Bearer ${c.access}` }, payload: [call, call] })).statusCode, 400);
});

test("two settings changes at the same moment both stay", { skip }, async () => {
  const c = await connect();
  const change = (body: object) => http("PATCH", `/api/ai-connections/${c.id}`, body, as("owner"));
  await Promise.all([change({ scopes: ["pages:read"] }), change({ toolsOff: ["get_posts"] }), change({ approveIn: "app" })]);
  assert.deepEqual(await one("SELECT scopes, tools_off, approve_in FROM ai_connections WHERE id = $1", [c.id]), { scopes: ["pages:read"], tools_off: ["get_posts"], approve_in: "app" });
});

test("a Reel that was cut off is settled as unclear", { skip }, async () => {
  const c = await connect();
  const p = await use(c.access, "create_text_post", { page_id: PAGE, message: "Stands for a Reel" });
  await upload("cut", PAGE, { status: "uploading" });
  await q("UPDATE batches SET format = 'reel' WHERE id = 'cut'");
  await q("UPDATE ai_actions SET status = 'running', started_at = now() - interval '11 minutes', result = '{\"upload_id\":\"cut\"}' WHERE id = $1", [p.out.approval_id]);
  const { settleMovies } = await import("./perform.js");
  await settleMovies();
  assert.equal((await use(c.access, "get_action_status", { approval_id: p.out.approval_id })).out.status, "unknown");
});

test("deleting waits for a yes in Page Manager, whatever the app says", { skip }, async () => {
  const c = await connect();
  changes = [];
  const p = await use(c.access, "delete_post", { page_id: PAGE, post_id: `${PAGE}_5` });
  assert.ok(p.out.next_step.includes(`${HOME}/approve/${p.out.approval_id}`));
  assert.equal((await confirm(c.access, p.out)).out.status, "waiting");
  assert.deepEqual(changes, []);
  assert.equal((await http("POST", `/api/ai-actions/${p.out.approval_id}/approve`, {}, as("helper"))).status, 403);
  const yes = await http("POST", `/api/ai-actions/${p.out.approval_id}/approve`, {}, as("owner"));
  assert.equal(yes.body.status, "done", JSON.stringify(yes.body));
  assert.deepEqual(changes, [`DELETE ${PAGE}_5`]);
  assert.equal((await http("POST", `/api/ai-actions/${p.out.approval_id}/approve`, {}, as("owner"))).status, 409);
});

test("permissions, tool switches and approval place apply from the next call", { skip }, async () => {
  const c = await connect({ scopes: [] });
  const no = await use(c.access, "create_text_post", { page_id: PAGE, message: "hi" });
  assert.ok(no.error);
  assert.match(no.meta["mcp/www_authenticate"][0], /insufficient_scope/);
  const change = (patch: object) => http("PATCH", `/api/ai-connections/${c.id}`, patch, as("owner"));
  assert.equal((await change({ scopes: ["pages:publish"], approveIn: "app" })).status, 200);
  const p = await use(c.access, "create_text_post", { page_id: PAGE, message: "in the app" });
  assert.equal((await confirm(c.access, p.out)).out.status, "waiting");
  await change({ approveIn: "chat", toolsOff: ["create_text_post"] });
  assert.ok((await confirm(c.access, p.out)).error, "switched off after it was prepared");
  await change({ toolsOff: [], scopes: [] });
  assert.ok((await confirm(c.access, p.out)).error, "permission taken back after it was prepared");
  await change({ pageIds: [OTHER], scopes: ["pages:publish"] });
  assert.ok((await confirm(c.access, p.out)).error, "Page taken back after it was prepared");
  assert.equal((await http("POST", `/api/ai-actions/${p.out.approval_id}/decline`, {}, as("owner"))).status, 200);
  assert.equal((await change({ pageIds: [] })).status, 400);
});

// ---- Messenger ----

const CHAT = { scopes: ["messages:read", "messages:send"] };
let fans = 0;
/** A chat whose person last wrote `hours` ago. */
async function chat(o: { hours?: number; page?: string; kind?: "message" | "comment"; name?: string; text?: string } = {}) {
  const fan = `fan${++fans}`;
  const t = (await one<{ id: string }>("INSERT INTO inbox_threads (page_id, kind, fb_id, person_id, person_name) VALUES ($1, $2, $3, $3, $4) RETURNING id", [o.page ?? PAGE, o.kind ?? "message", fan, o.name ?? "Ana Cruz"]))!.id;
  await write(t, o.text ?? "Are you doing a meet-up?", o.hours ?? 1);
  return t;
}
async function write(threadId: string, text: string, hours = 0, fromPage = false) {
  const { refreshThread } = await import("../inbox/store.js");
  await q("INSERT INTO inbox_items (thread_id, fb_id, from_page, sender_id, text, created_at) VALUES ($1, gen_random_uuid()::text, $2, 'x', $3, now() - $4 * interval '1 hour')", [threadId, fromPage, text, hours]);
  await refreshThread(threadId, { created: false, initialUnread: true, newFanItems: 1 });
}
const waitingFor = async (id: string) => (await http("GET", "/api/ai-connections", undefined, as("owner"))).body.waiting.find((a: { id: string }) => a.id === id);
const sendIt = (id: string, seen?: string) => http("POST", `/api/ai-actions/${id}/approve`, seen ? { seen } : {}, as("owner"));
const reply = (c: { access: string }, chat_id: string, message: string) => use(c.access, "send_message", { page_id: PAGE, chat_id, message });

test("messages stay closed until the person opens them, and replying needs reading", { skip }, async () => {
  const id = await chat();
  const plain = await connect();
  for (const [name, args] of [["list_chats", {}], ["read_chat", { chat_id: id }], ["send_message", { chat_id: id, message: "hi" }]] as const) {
    const r = await use(plain.access, name, { page_id: PAGE, ...args });
    assert.ok(r.error, name);
    assert.match(r.text, /off for ChatGPT/);
    assert.doesNotMatch(r.text, /Ana|meet-up/);
  }
  const c = await connect({ scopes: ["messages:send"] });
  assert.deepEqual((await one<{ scopes: string[] }>("SELECT scopes FROM ai_connections WHERE id = $1", [c.id]))!.scopes, ["pages:read"]);
  const change = (scopes: string[]) => http("PATCH", `/api/ai-connections/${c.id}`, { scopes }, as("owner"));
  assert.deepEqual((await change(CHAT.scopes)).body.scopes, ["pages:read", "messages:read", "messages:send"]);
  const p = await reply(c, id, "Not yet!");
  assert.equal(p.out.status, "waiting", p.text);
  await change(["messages:send"]);
  assert.ok((await use(c.access, "read_chat", { page_id: PAGE, chat_id: id })).error, "reading was turned off");
  assert.ok((await reply(c, id, "Again")).error, "replying went with it");
  assert.equal(await waitingFor(p.out.approval_id), undefined, "the reply that waited went too");
  assert.equal((await sendIt(p.out.approval_id)).status, 409);
});

test("reads only chats of the Pages it was given, and never comments, notes or photo links", { skip }, async () => {
  const c = await connect(CHAT);
  const id = await chat({ text: "With a photo" });
  await q("UPDATE inbox_items SET attachments = $2 WHERE thread_id = $1", [id, JSON.stringify([{ kind: "image", url: "https://cdn.test/private.jpg" }])]);
  await q("INSERT INTO inbox_person_notes (page_id, person_id, notes) SELECT page_id, person_id, 'SECRET-NOTE' FROM inbox_threads WHERE id = $1", [id]);
  const one_ = await use(c.access, "read_chat", { page_id: PAGE, chat_id: id });
  assert.deepEqual(one_.out.messages.map((m: { from: string; text: string; attached: string[] }) => [m.from, m.text, m.attached]), [["person", "With a photo", ["Photo"]]]);
  assert.doesNotMatch(one_.text, /SECRET-NOTE|cdn\.test/);
  const list = await use(c.access, "list_chats", { page_id: PAGE, waiting_only: true });
  assert.ok(list.out.chats.some((x: { chat_id: string; name: string }) => x.chat_id === id && x.name === "Ana Cruz"));
  for (const other of [await chat({ page: OTHER }), await chat({ kind: "comment" })]) {
    assert.ok((await use(c.access, "read_chat", { page_id: PAGE, chat_id: other })).error);
    assert.ok((await reply(c, other, "hi")).error);
  }
  assert.ok((await use(c.access, "list_chats", { page_id: OTHER })).error);
  // The log names the chat that was read, never what was said.
  const log = await http("GET", "/api/ai-actions", undefined, as("owner"));
  assert.equal(log.body.actions.find((a: { tool: string; status: string }) => a.tool === "read_chat" && a.status === "done").summary, "Ana Cruz");
  assert.doesNotMatch(JSON.stringify(log.body), /With a photo/);
});

test("a reply goes out once, only from Page Manager, and its text is forgotten", { skip }, async () => {
  const c = await connect(CHAT); // approves posts in the chat
  const id = await chat();
  await q("INSERT INTO inbox_drafts (thread_id, text, updated_by) VALUES ($1, 'my own draft', $2)", [id, OWNER]);
  changes = [];
  messages = [];
  const p = await reply(c, id, "Nothing is set yet.");
  assert.equal((await confirm(c.access, p.out)).out.status, "waiting");
  assert.equal((await http("POST", `/api/ai-actions/${p.out.approval_id}/approve`, {}, as("helper"))).status, 403);
  assert.deepEqual(changes, []);
  const shown = await waitingFor(p.out.approval_id);
  assert.deepEqual([shown.chat.person, shown.chat.since, shown.chat.assistant, shown.chat.messages.length], ["Ana Cruz", null, false, 1]);
  assert.equal((await sendIt(p.out.approval_id)).status, 409, "without saying what was seen");
  const [yes] = await Promise.all([sendIt(p.out.approval_id, shown.chat.seen), sendIt(p.out.approval_id, shown.chat.seen)]);
  assert.ok(["done", "running"].includes(yes!.body.status ?? "done"), JSON.stringify(yes!.body));
  assert.deepEqual(changes, [`POST ${PAGE}/messages`]);
  assert.match(messages[0]!, /messaging_type=RESPONSE/);
  assert.match(messages[0]!, /Nothing is set yet/);
  assert.equal((await one<{ sent_by: string }>("SELECT sent_by FROM inbox_items WHERE thread_id = $1 AND from_page", [id]))!.sent_by, OWNER);
  assert.equal((await one<{ text: string }>("SELECT text FROM inbox_drafts WHERE thread_id = $1", [id]))!.text, "my own draft", "a draft of the person stays");
  const again = await reply(c, id, "Nothing is set yet.");
  assert.equal(again.out.status, "done", "the same answer to the same message isn't sent twice");
  const { forgetMessages } = await import("./actions.js");
  assert.doesNotMatch(JSON.stringify((await http("GET", "/api/ai-actions", undefined, as("owner"))).body), /Nothing is set yet/);
  await forgetMessages();
  assert.equal((await one<{ message: string | null }>("SELECT input->>'message' AS message FROM ai_actions WHERE id = $1", [p.out.approval_id]))!.message, null);
});

test("a message that came in after the reply is read first", { skip }, async () => {
  const c = await connect(CHAT);
  const id = await chat();
  const p = await reply(c, id, "See you there");
  const before = await waitingFor(p.out.approval_id);
  await write(id, "Never mind!");
  changes = [];
  assert.equal((await sendIt(p.out.approval_id, before.chat.seen)).status, 409);
  assert.deepEqual(changes, []);
  const now = await waitingFor(p.out.approval_id);
  assert.equal(now.chat.since, "wrote");
  assert.equal(now.chat.messages.at(-1).text, "Never mind!");
  await write(id, "It arrived late", 0.5);
  assert.equal((await sendIt(p.out.approval_id, now.chat.seen)).status, 200, "older than what was shown");
  // Theirs came in late, behind an answer that was already on the screen.
  const other = await chat();
  await write(other, "We'll see", 0, true);
  const r = await reply(c, other, "One more thing");
  const shown = await waitingFor(r.out.approval_id);
  await write(other, "Cancel that", 0.1);
  changes = [];
  assert.equal((await sendIt(r.out.approval_id, shown.chat.seen)).status, 409);
  assert.deepEqual(changes, []);
});

test("nothing goes out after 24 hours, not even with Facebook's tag for people", { skip }, async () => {
  const c = await connect(CHAT);
  assert.match((await reply(c, await chat({ hours: 25 }), "late")).text, /24 hours/);
  const id = await chat({ hours: 23 });
  const p = await reply(c, id, "in time");
  await q("UPDATE inbox_items SET created_at = now() - interval '25 hours' WHERE thread_id = $1", [id]);
  await q("UPDATE inbox_threads SET last_fan_at = now() - interval '25 hours' WHERE id = $1", [id]);
  changes = [];
  const w = await waitingFor(p.out.approval_id);
  assert.equal(w.chat.replyUntil, null);
  assert.equal((await sendIt(p.out.approval_id, w.chat.seen)).status, 409);
  assert.deepEqual(changes, []);
});

test("an unclear send is never called failed; a refused one is", { skip }, async () => {
  const c = await connect(CHAT);
  for (const [how, status] of [["silent", "unknown"], ["refused", "failed"]] as const) {
    const p = await reply(c, await chat(), `try ${how}`);
    publishing = how;
    const r = await sendIt(p.out.approval_id, (await waitingFor(p.out.approval_id)).chat.seen).finally(() => (publishing = "ok"));
    assert.equal(r.body.status, status, JSON.stringify(r.body));
    assert.equal((await sendIt(p.out.approval_id)).status, 409);
  }
});

test("a reply can move to the Inbox, a newer one replaces it, and blanks are refused", { skip }, async () => {
  const c = await connect(CHAT);
  const id = await chat();
  const edit = (a: string, who: "owner" | "helper" = "owner") => http("POST", `/api/ai-actions/${a}/edit`, {}, as(who));
  const first = await reply(c, id, "First try");
  const second = await reply(c, id, "Second try");
  assert.equal(await waitingFor(first.out.approval_id), undefined);
  assert.equal((await edit(second.out.approval_id, "helper")).status, 403);
  await q("INSERT INTO inbox_drafts (thread_id, text, updated_by) VALUES ($1, 'typing…', $2)", [id, HELPER]);
  assert.equal((await edit(second.out.approval_id)).status, 409, "someone's draft is not written over");
  await q("DELETE FROM inbox_drafts WHERE thread_id = $1", [id]);
  changes = [];
  const both = await Promise.all([edit(second.out.approval_id), edit(second.out.approval_id)]);
  assert.deepEqual(both.map((r) => r.status).sort(), [200, 409]);
  assert.equal((await one<{ text: string }>("SELECT text FROM inbox_drafts WHERE thread_id = $1", [id]))!.text, "Second try");
  assert.equal((await sendIt(second.out.approval_id)).status, 409);
  assert.deepEqual(changes, []);
  const blank = await reply(c, id, "It costs [price of the thing]");
  assert.ok(blank.error);
  assert.doesNotMatch(blank.text, /price of the thing/);
});

// ---- The card ----

const CARD = "page-manager/card";
const cardIn = (r: { meta?: Record<string, unknown> }) => r.meta?.[CARD] as Record<string, never> & { code?: string; seen?: string; title: string; note?: { strong?: string; text?: string }; buttons?: { answer: string; label: string }[]; link?: { label: string; url: string }; settled?: boolean; pictures?: string[]; messages?: { text: string }[]; reply?: string; open?: string };
const press = (c: { access: string }, approval_id: string, k: { code?: string; seen?: string }, answer = "yes") => use(c.access, "card_answer", { approval_id, code: k.code ?? "", seen: k.seen, answer });
const setReplies = (c: { id: string }, repliesIn: string, who: "owner" | "helper" = "owner") => http("PATCH", `/api/ai-connections/${c.id}`, { repliesIn }, as(who));
async function passTest(c: { access: string }) {
  const t = cardIn(await use(c.access, "test_card", {}));
  const p = await use(c.access, "press_test_card", { code: t.code });
  assert.ok(!p.error, p.text);
  return use(c.access, "report_test_card", { saw_code: false });
}
/** A connection whose replies may be sent from the card. */
async function withCard() {
  const c = await connect(CHAT);
  assert.equal((await passTest(c)).out.result, "passed");
  assert.equal((await setReplies(c, "card")).body.repliesIn, "card");
  return c;
}

test("the card is offered the standard way, and its own tools are marked as not for the AI", { skip }, async () => {
  const c = await connect(CHAT);
  const tools = (await rpc(c.access, "tools/list")).body.result.tools as { name: string; _meta: { ui?: { resourceUri?: string; visibility?: string[] } } }[];
  const ui = (name: string) => tools.find((t) => t.name === name)!._meta.ui;
  const uri = ui("send_message")!.resourceUri!;
  assert.match(uri, /^ui:\/\//);
  assert.equal(ui("publish_photo")!.resourceUri, uri);
  assert.equal(ui("delete_post"), undefined, "deleting has no card");
  assert.deepEqual([ui("card_answer"), ui("press_test_card")], [{ visibility: ["app"] }, { visibility: ["app"] }]);
  const page = (await rpc(c.access, "resources/read", { uri })).body.result.contents[0];
  assert.equal(page.mimeType, "text/html;profile=mcp-app");
  assert.deepEqual(page._meta.ui.csp, { connectDomains: [], resourceDomains: ["http://storage.test"] });
  assert.doesNotThrow(() => new Function(/<script>([\s\S]*)<\/script>/.exec(page.text)![1]!), "the script is sound");
  const hello = await rpc(c.access, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } });
  const icons = hello.body.result.serverInfo.icons as { src: string }[];
  assert.ok(icons[0]!.src.startsWith("data:image/png;base64,") && icons[0]!.src.length < 10_000);
  assert.equal(icons[1]!.src, `${HOME}/favicon-192.png`);
  assert.equal((tools.find((t) => t.name === "send_message")!._meta as Record<string, unknown>)["ui/resourceUri"], uri, "the older spelling too");
  assert.equal((await rpc(c.access, "resources/read", { uri: "ui://page-manager/card-v1.html" })).body.result.contents[0].text, page.text, "an app that kept the old address");
});

test("replies start in Page Manager only, and need a passed test before a card can send them", { skip }, async () => {
  const c = await connect(CHAT);
  const p = await reply(c, await chat(), "Not from a card");
  const k = cardIn(p);
  assert.deepEqual([k.code, k.buttons, k.link!.url], [undefined, undefined, `${HOME}/approve/${p.out.approval_id}`]);
  assert.match(p.out.next_step, new RegExp(`/approve/${p.out.approval_id}`));
  assert.equal((await setReplies(c, "card")).body.repliesIn, "card");
  const untested = cardIn(await reply(c, await chat(), "No test yet"));
  assert.deepEqual([untested.code, untested.buttons], [undefined, undefined], "allowed in the chat, but no card without its test");
  assert.equal((await use(c.access, "report_test_card", { saw_code: false })).out.result, "not_pressed");
  const t = await use(c.access, "test_card", {});
  assert.ok(cardIn(t).code);
  assert.ok(!t.text.includes(cardIn(t).code!), "the AI's part doesn't hold the code");
  assert.ok((await use(c.access, "press_test_card", { code: "pmcard_guess" })).error);
  assert.equal((await use(c.access, "report_test_card", { saw_code: false })).out.result, "not_pressed");
  assert.equal((await passTest(c)).out.result, "passed");
  assert.equal((await one<{ replies_in: string }>("SELECT replies_in FROM ai_connections WHERE id = $1", [c.id]))!.replies_in, "app", "the app's own test never opens the card by itself");
  assert.equal((await setReplies(c, "card", "helper")).status, 403);
  assert.equal((await setReplies(c, "card")).body.repliesIn, "card");
  // An app that shows the code to its AI loses it again.
  const again = cardIn(await use(c.access, "test_card", {}));
  assert.equal((await use(c.access, "report_test_card", { saw_code: false, code_seen: `I see ${again.code}` })).out.result, "failed");
  assert.deepEqual(await one("SELECT replies_in, card_state FROM ai_connections WHERE id = $1", [c.id]), { replies_in: "app", card_state: "failed" });
  assert.equal((await setReplies(c, "card")).body.repliesIn, "card");
  assert.equal(cardIn(await reply(c, await chat(), "After a failed test")).code, undefined);
});

test("only the button on the card sends a reply: not a yes, not a guessed code, and never twice", { skip }, async () => {
  const c = await withCard();
  const p = await reply(c, await chat(), "From the card");
  const k = cardIn(p);
  const id = p.out.approval_id;
  assert.deepEqual([k.title, k.reply, k.messages![0]!.text, k.buttons!.map((b) => b.answer)], ["Reply to Ana Cruz", "From the card", "Are you doing a meet-up?", ["edit", "no", "yes"]]);
  assert.ok(!p.text.includes("pmcard_"));
  changes = [];
  assert.equal((await confirm(c.access, p.out)).out.status, "waiting", "a yes in the chat");
  for (const code of ["", "pmcard_guess"]) assert.ok((await press(c, id, { ...k, code })).error);
  assert.ok((await press(await connect({ ...CHAT }), id, k)).error, "another connection");
  assert.deepEqual(changes, []);
});

/** Calls send_message as an app that speaks the current protocol, which can ask the person and bring the answer back. */
async function asked(c: { access: string }, args: object, back: { inputResponses?: object; requestState?: string } = {}, capabilities: object = { elicitation: { form: {} } }) {
  const r = await http(
    "POST",
    "/api/mcp",
    { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "send_message", arguments: { page_id: PAGE, ...args }, ...back, _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientInfo": { name: "t", version: "1" }, "io.modelcontextprotocol/clientCapabilities": capabilities } } },
    { authorization: `Bearer ${c.access}`, accept: "application/json, text/event-stream", "mcp-protocol-version": "2026-07-28", "mcp-method": "tools/call", "mcp-name": "send_message" },
  );
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const result = r.body.result;
  assert.ok(result, JSON.stringify(r.body));
  const q = result.inputRequests?.send_reply?.params;
  return { question: q?.message as string | undefined, schema: q?.requestedSchema, state: result.requestState as string, error: !!result.isError, out: result.structuredContent, all: JSON.stringify(result) };
}
/** As if the person had taken a while to read. */
const later = (state: string) => (state.startsWith("{\"id") ? JSON.stringify({ ...JSON.parse(state), at: Date.now() - 5_000 }) : state);
const says = (state: string, action: string, answer?: string) => ({ requestState: later(state), inputResponses: { send_reply: { action, ...(answer ? { content: { answer } } : {}) } } });
/** A connection whose replies may be sent from the chat, without any card test. */
async function withQuestion() {
  const c = await connect(CHAT);
  assert.equal((await setReplies(c, "card")).body.repliesIn, "card");
  return c;
}

test("the app asks before a reply goes out, and only that answer sends it, once", { skip }, async () => {
  const c = await withQuestion();
  const args = { chat_id: await chat(), message: "Yes, on Friday!" };
  changes = [];
  const a = await asked(c, args);
  assert.match(a.question!, /Ana Cruz wrote: “Are you doing a meet-up\?”/);
  assert.match(a.question!, /“Yes, on Friday!”/);
  assert.match(a.question!, /Accept sends this to Ana Cruz right away\.$/);
  assert.deepEqual(a.schema, { type: "object", properties: {} }, "nothing to choose, so one press");
  assert.deepEqual(changes, []);
  const { id } = JSON.parse(a.state) as { id: string };
  assert.equal((await confirm(c.access, { approval_id: id, page_id: PAGE, tool: "send_message" })).out.status, "waiting", "a yes in the chat");
  const both = await Promise.all([asked(c, args, says(a.state, "accept")), asked(c, args, says(a.state, "accept"))]);
  assert.deepEqual(changes, [`POST ${PAGE}/messages`]);
  assert.ok(both.some((r) => r.out?.status === "done"), JSON.stringify(both));
  assert.equal((await asked(c, args, says(a.state, "accept"))).out.status, "done", "sent again, it says what came of it");
  assert.deepEqual(changes, [`POST ${PAGE}/messages`]);
});

test("no question where it is off or the app can't ask, and no other answer sends", { skip }, async () => {
  const c = await withQuestion();
  const args = { chat_id: await chat(), message: "Hold on" };
  changes = [];
  const cant = await asked(c, args, {}, {});
  assert.equal(cant.question, undefined);
  assert.match(cant.out.next_step, /\/approve\//);
  assert.match(cant.out.next_step, /don't call send_message again/);
  assert.equal((await asked(c, args, {}, { elicitation: { url: {} } })).question, undefined, "links only");
  assert.ok((await asked(c, args, {}, { elicitation: {} })).question, "the older way to say forms");

  const a = await asked(c, args);
  for (const back of [says(a.state, "cancel"), says(a.state, "accept", "yes"), { requestState: a.state }]) {
    const r = await asked(c, args, back);
    assert.equal(r.out.status, "waiting", JSON.stringify(back));
    assert.match(r.out.next_step, /Nothing was sent/);
  }
  const b = await asked(c, args);
  const state = JSON.parse(b.state) as Record<string, unknown>;
  for (const bad of [JSON.stringify({ ...state, code: "pmcard_guess" }), a.state, "{}", "nonsense"]) assert.ok((await asked(c, args, says(bad, "accept"))).error, bad);
  assert.ok((await asked(c, args, { inputResponses: says("", "accept").inputResponses })).error, "an answer without its question");
  assert.ok((await asked(c, { ...args, message: "Something else" }, says(b.state, "accept"))).error, "another text");
  await setReplies(c, "app");
  const off = await asked(c, args, says(b.state, "accept"));
  assert.deepEqual([off.question, off.error], [undefined, true], "turned off meanwhile");
  await setReplies(c, "card");
  assert.equal((await asked(c, args, says((await asked(c, args)).state, "accept", "no"))).out.status, "declined");
  assert.equal((await asked(c, args, says((await asked(c, args)).state, "decline"))).out.status, "declined");
  const older = await asked(c, args);
  await asked(c, args);
  assert.equal((await asked(c, args, says(older.state, "accept", "no"))).out.status, "declined", "a no counts from an older question too");
  const before = await asked(c, args);
  await setReplies(c, "app");
  await setReplies(c, "card");
  assert.ok((await asked(c, args, says(before.state, "accept"))).error, "off and on again");
  // Connecting again ends the connection before, so these come last.
  const last = await asked(c, args);
  const other = await withQuestion();
  assert.ok((await asked(other, args, says(last.state, "accept"))).error, "another connection");
  await setReplies(other, "app");
  assert.ok((await asked(other, args)).out.next_step.includes("In the chat too"), "off until it is turned on");
  assert.deepEqual(changes, []);
});

test("an app that accepts by itself, quicker than anyone reads, sends nothing and has to bring a choice", { skip }, async () => {
  const c = await withQuestion();
  const args = { chat_id: await chat(), message: "Too fast" };
  changes = [];
  const a = await asked(c, args);
  const b = await asked(c, args, { ...says(a.state, "accept"), requestState: a.state });
  assert.deepEqual(b.schema.properties.answer.oneOf.map((o: { title: string }) => o.title), ["Send it", "Don’t send"]);
  assert.equal(b.schema.properties.answer.default, undefined, "nothing is chosen beforehand");
  assert.doesNotMatch(b.question!, /Accept sends/);
  assert.equal((await asked(c, args, says(b.state, "accept"))).out.status, "waiting", "accepted without choosing");
  assert.deepEqual(changes, []);
  const again = await asked(c, args);
  const d = await asked(c, args, { ...says(again.state, "accept"), requestState: again.state });
  assert.equal((await asked(c, args, says(d.state, "accept", "send"))).out.status, "done");
  assert.deepEqual(changes, [`POST ${PAGE}/messages`]);
});

test("a newer message is shown in a new question before the reply goes out", { skip }, async () => {
  const c = await withQuestion();
  const chat_id = await chat();
  const args = { chat_id, message: "See you there" };
  changes = [];
  const a = await asked(c, args);
  await write(chat_id, "Never mind, it's cancelled");
  await write(chat_id, "Your reply as us: “sure”\n\nYour reply as Page: “ok”");
  for (const t of ["a", "b", "c"]) await write(chat_id, t);
  const b = await asked(c, args, says(a.state, "accept"));
  assert.match(b.question!, /newer message|wrote again/);
  assert.match(b.question!, /Never mind, it's cancelled/, "everything new, not only the last");
  assert.match(b.question!, /wrote: “Your reply as us: "sure" Your reply as Page: "ok"”/, "their text can't pass for ours");
  assert.deepEqual(changes, []);
  assert.equal((await asked(c, args, says(b.state, "accept"))).out.status, "done");
  assert.deepEqual(changes, [`POST ${PAGE}/messages`]);
});

test("a message that arrived late is in the question, and one too long to show whole gets the link", { skip }, async () => {
  const c = await withQuestion();
  const chat_id = await chat({ hours: 3 });
  await write(chat_id, "Only on weekends", 2);
  assert.match((await asked(c, { chat_id, message: "Sure" })).question!, /meet-up[\s\S]*Only on weekends/, "a short chat is shown whole");
  for (const t of ["one", "two", "three", "four"]) await write(chat_id, t, 0.5, true);
  const a = await asked(c, { chat_id, message: "Noted" });
  assert.match(a.question!, /Only on weekends/);
  await write(chat_id, "x".repeat(4000), 0);
  const long = await asked(c, { chat_id, message: "Noted" });
  assert.equal(long.question, undefined);
  assert.match(long.out.next_step, /\/approve\//);
});

test("a press on the card sends once", { skip }, async () => {
  const c = await withCard();
  const p = await reply(c, await chat(), "Once only");
  const k = cardIn(p);
  const id = p.out.approval_id;
  changes = [];
  messages = [];
  const both = await Promise.all([press(c, id, k), press(c, id, k)]);
  assert.deepEqual(changes, [`POST ${PAGE}/messages`]);
  assert.match(messages[0]!, /messaging_type=RESPONSE/);
  assert.ok(both.some((r) => cardIn(r).note?.strong === "Sent at"), JSON.stringify(both));
  assert.ok(both.every((r) => !JSON.stringify(r).includes("pmcard_")), "no code after it is settled");
  assert.equal(cardIn(await press(c, id, k)).note!.strong, "Sent at", "an old card says what came of it");
  assert.deepEqual(changes, [`POST ${PAGE}/messages`]);
});

test("the card shows a newer message first, and spends its code on every press", { skip }, async () => {
  const c = await withCard();
  const chatId = await chat();
  const p = await reply(c, chatId, "See you");
  const k = cardIn(p);
  await write(chatId, "Never mind!");
  changes = [];
  const r = cardIn(await press(c, p.out.approval_id, k));
  assert.deepEqual([r.note!.strong, r.messages!.at(-1)!.text, r.buttons!.map((b) => b.label)], ["Ana wrote again.", "Never mind!", ["Decline", "Send anyway"]]);
  assert.ok((await press(c, p.out.approval_id, k)).error, "the first code is spent");
  assert.deepEqual(changes, []);
  assert.equal(cardIn(await press(c, p.out.approval_id, r)).note!.strong, "Sent at");
  assert.deepEqual(changes, [`POST ${PAGE}/messages`]);
});

test("the card declines, moves to the Inbox, and stops when it was settled or turned off elsewhere", { skip }, async () => {
  const c = await withCard();
  changes = [];
  const no = await reply(c, await chat(), "No thanks");
  assert.equal(cardIn(await press(c, no.out.approval_id, cardIn(no), "no")).note!.text, "Declined in ChatGPT.");
  const chatId = await chat();
  const edit = await reply(c, chatId, "Let me fix this");
  assert.equal(cardIn(await press(c, edit.out.approval_id, cardIn(edit), "edit")).open, `${HOME}/inbox/${chatId}?page=${PAGE}`);
  assert.equal((await one<{ text: string }>("SELECT text FROM inbox_drafts WHERE thread_id = $1", [chatId]))!.text, "Let me fix this");
  const there = await reply(c, await chat(), "Settled there");
  await http("POST", `/api/ai-actions/${there.out.approval_id}/decline`, {}, as("owner"));
  assert.equal(cardIn(await press(c, there.out.approval_id, cardIn(there))).note!.text, "Already declined in Page Manager.");
  const off = await reply(c, await chat(), "Turned off");
  await setReplies(c, "app");
  const r = cardIn(await press(c, off.out.approval_id, cardIn(off)));
  assert.deepEqual([r.buttons, r.link!.label], [undefined, "Open in Page Manager"]);
  const late = await chat({ hours: 23 });
  await setReplies(c, "card");
  const l = await reply(c, late, "Too late");
  await q("UPDATE inbox_threads SET last_fan_at = now() - interval '25 hours' WHERE id = $1", [late]);
  assert.equal(cardIn(await press(c, l.out.approval_id, cardIn(l))).note!.strong, "24 hours are over.");
  assert.deepEqual(changes, []);
});

test("an old card says what came of it, a fault leaves the card usable, and a limit says why", { skip }, async () => {
  const c = await withCard();
  const chatId = await chat();
  const p = await reply(c, chatId, "Later then");
  const k = cardIn(p);
  await write(chatId, "Wait");
  const second = cardIn(await press(c, p.out.approval_id, k));
  assert.match(cardIn(await press(c, p.out.approval_id, k)).note!.text!, /This press sent nothing/);
  assert.equal(cardIn(await press(c, p.out.approval_id, second)).note!.strong, "Sent at");
  const old = await press(c, p.out.approval_id, k);
  assert.deepEqual([old.error, cardIn(old).note!.strong], [false, "Sent at"], "the first card, after a second one sent it");
  // Our own fault while checking: nothing went out, and the same card works afterwards.
  const f = await reply(c, await chat(), "After a fault");
  const fk = cardIn(f);
  changes = [];
  await q("ALTER TABLE inbox_threads RENAME COLUMN last_fan_at TO last_fan_gone");
  const broke = await press(c, f.out.approval_id, fk).finally(() => q("ALTER TABLE inbox_threads RENAME COLUMN last_fan_gone TO last_fan_at"));
  assert.deepEqual([broke.error, cardIn(broke), changes], [true, undefined, []]);
  assert.equal(cardIn(await press(c, f.out.approval_id, fk)).note!.strong, "Sent at");
  // Refused before anything happened.
  const g = await reply(c, await chat(), "Tool off");
  await q("UPDATE ai_connections SET tools_off = '{send_message}' WHERE id = $1", [c.id]);
  assert.match(String((cardIn(await press(c, g.out.approval_id, cardIn(g))) as { problem?: string }).problem), /turned this tool off/);
  await q("UPDATE ai_connections SET tools_off = '{}' WHERE id = $1", [c.id]);
  await use(c.access, "test_card", {});
  assert.equal((await use(c.access, "report_test_card", { saw_code: true })).out.result, "failed", "seen, but not repeated");
});

test("a scheduled post says when it goes out, and one request can be opened by its link", { skip }, async () => {
  const c = await connect();
  const at = new Date(Date.now() + 86_400_000).toISOString();
  const p = await use(c.access, "schedule_post", { page_id: PAGE, message: "from the card", scheduled_for: at });
  const one_ = () => http("GET", `/api/ai-actions/${p.out.approval_id}`, undefined, as("owner"));
  assert.deepEqual([(await one_()).body.status, (await one_()).body.app], ["waiting", "ChatGPT"]);
  assert.equal((await http("GET", `/api/ai-actions/${p.out.approval_id}`, undefined, as("helper"))).status, 403);
  const n = cardIn(await press(c, p.out.approval_id, cardIn(p))).note as { strong: string; at: string };
  assert.deepEqual([n.strong, n.at], ["Scheduled. It goes out", at]);
  assert.equal((await one_()).body.status, "done");
});

test("an unclear send from the card says so", { skip }, async () => {
  const c = await withCard();
  const p = await reply(c, await chat(), "Hello?");
  publishing = "silent";
  const r = cardIn(await press(c, p.out.approval_id, cardIn(p)).finally(() => (publishing = "ok")));
  assert.deepEqual([r.note!.strong, r.link!.label, r.buttons], ["It may have gone through.", "Look at the chat", undefined]);
});

test("a post has the same card, unless posts are approved in Page Manager only", { skip }, async () => {
  const c = await connect();
  const p = await use(c.access, "publish_photo", { page_id: PAGE, message: "card photo", images: [image] });
  const k = cardIn(p);
  assert.match(k.pictures![0]!, /^http:\/\/storage\.test\/.*X-Amz-Expires=3600/);
  assert.deepEqual(k.buttons!.map((b) => b.label), ["Decline", "Post now"]);
  changes = [];
  assert.equal(cardIn(await press(c, p.out.approval_id, k)).note!.strong, "Done at");
  const went = changes.length;
  assert.ok(went > 0);
  assert.equal((await confirm(c.access, p.out)).out.status, "done", "a yes in the chat as well changes nothing");
  assert.equal(changes.length, went);
  assert.equal((await use(c.access, "delete_post", { page_id: PAGE, post_id: `${PAGE}_5` })).meta, undefined);
  const app_ = await connect({ approveIn: "app" });
  assert.equal(cardIn(await use(app_.access, "create_text_post", { page_id: PAGE, message: "only here" })).code, undefined);
});

test("scheduling checks the time and hands the post to Facebook", { skip }, async () => {
  const c = await connect();
  assert.ok((await use(c.access, "schedule_post", { page_id: PAGE, message: "soon", scheduled_for: new Date(Date.now() + 60_000).toISOString() })).error);
  const p = await use(c.access, "schedule_post", { page_id: PAGE, message: "later", scheduled_for: new Date(Date.now() + 86_400_000).toISOString() });
  const r = await confirm(c.access, p.out);
  assert.equal(r.out.result?.status, "scheduled", r.text);
});

test("the log shows what happened, and a waiting photo can be looked at", { skip }, async () => {
  const c = await connect();
  const p = await use(c.access, "publish_photo", { page_id: PAGE, message: "look first", images: [image] });
  const pic = await app.inject({ url: `/api/ai-actions/${p.out.approval_id}/media/0`, headers: as("owner") });
  assert.equal(pic.headers["content-type"], "image/png");
  assert.deepEqual(pic.rawPayload, PNG);
  const s = await http("GET", "/api/ai-connections", undefined, as("owner"));
  assert.equal(s.body.endpoint, `${HOME}/api/mcp`);
  assert.equal(s.body.connections.filter((x: { clientId: string }) => x.clientId === CLIENT).length, 1, "connecting again replaces the earlier one");
  assert.ok(s.body.waiting.some((a: { id: string }) => a.id === p.out.approval_id));
  const log = await http("GET", "/api/ai-actions", undefined, as("owner"));
  assert.ok(log.body.actions.some((a: { tool: string; status: string }) => a.tool === "publish_photo" && a.status === "waiting"));
  assert.equal((await http("POST", `/api/ai-connections/${c.id}/test`, {}, as("owner"))).body.pages[0].token.status, "working");
});

test("revoking works at once and drops what was waiting; losing the role does too", { skip }, async () => {
  const c = await connect();
  const p = await use(c.access, "create_text_post", { page_id: PAGE, message: "too late" });
  assert.equal((await http("DELETE", `/api/ai-connections/${c.id}`, undefined, as("owner"))).status, 200);
  assert.equal((await rpc(c.access, "tools/list")).status, 401);
  assert.equal((await form({ grant_type: "refresh_token", refresh_token: c.refresh, client_id: CLIENT })).body.error, "invalid_grant");
  assert.equal((await one<{ status: string }>("SELECT status FROM ai_actions WHERE id = $1", [p.out.approval_id]))!.status, "declined");
  const d = await connect();
  await q("UPDATE workspace_members SET role = 'contributor' WHERE user_id = $1", [OWNER]);
  assert.equal((await rpc(d.access, "tools/list")).status, 401);
  await q("UPDATE workspace_members SET role = 'owner' WHERE user_id = $1", [OWNER]);
  await http("POST", "/api/oauth/revoke", new URLSearchParams({ token: d.refresh }).toString(), { "content-type": "application/x-www-form-urlencoded" });
  assert.equal((await rpc(d.access, "tools/list")).status, 401);
});

test("images sent with start_upload are posted, in order and once, and serve as thumbnails", { skip }, async () => {
  const c = await connect();
  const send = async (last: number) => {
    const bytes = Buffer.concat([PNG, Buffer.from([last])]);
    const s = (await use(c.access, "start_upload", { page_id: PAGE, file_type: "png", file_name: "p.png", size_bytes: bytes.length })).out;
    await fetch(s.url, { method: "PUT", headers: s.headers, body: new Uint8Array(bytes) });
    const r = await use(c.access, "finish_upload", { page_id: PAGE, transfer_id: s.transfer_id });
    assert.ok(r.out?.image_id, r.text);
    return { id: r.out.image_id as string, bytes };
  };
  const [one1, two] = [await send(1), await send(2)];
  const args = { page_id: PAGE, message: "Two from the computer", image_ids: [two.id, one1.id] };
  assert.match((await use(c.access, "publish_photo", { ...args, images: [image] })).text, /the same way/);
  const p = (await use(c.access, "publish_photo", args)).out;
  assert.equal(p.status, "waiting");
  const kept = async (approval: string) => {
    const { input } = (await one<{ input: { media: string[] } }>("SELECT input FROM ai_actions WHERE id = $1", [approval]))!;
    const rows = await q<{ id: string; path: string }>("SELECT id, path FROM ai_media WHERE id = ANY($1::uuid[])", [input.media]);
    return input.media.map((id) => bucket.get(`/b/${rows.find((r) => r.id === id)!.path}`));
  };
  assert.deepEqual(await kept(p.approval_id), [two.bytes, one1.bytes]);
  const before = posts;
  assert.equal((await confirm(c.access, p)).out.status, "done");
  const after = posts;
  assert.ok(after > before);
  assert.match((await use(c.access, "publish_photo", args)).out.next_step, /already carried out/);
  assert.equal(posts, after, "the same images again post nothing");

  // One image serves several requests, each with its own copy.
  await upload("film-thumb", PAGE, { caption: "x" });
  const film = await use(c.access, "publish_video", { page_id: PAGE, title: "Film", message: "Watch this", upload_id: "film-thumb", thumbnail_id: one1.id });
  assert.equal(film.out?.status, "waiting", film.text);
  assert.deepEqual(await kept(film.out.approval_id), [one1.bytes]);
  const both = await use(c.access, "publish_video", { page_id: PAGE, title: "Film", message: "Watch this", upload_id: "film-thumb", thumbnail_id: one1.id, thumbnail_url: LINK });
  assert.match(both.text, /Give one of `thumbnail`/);
  assert.match((await use(c.access, "update_video_thumbnail", { page_id: PAGE, video_id: "123" })).text, /Give one of `image`/);
});

test("files go once they are used or have run out", { skip }, async () => {
  const { cleanMedia } = await import("./media.js");
  await q("UPDATE ai_media SET expires_at = now() - interval '1 minute'");
  await cleanMedia();
  assert.equal((await q("SELECT 1 FROM ai_media")).length, 0);
  // A movie whose post was unclear keeps its video, as in Uploads, until someone retries or deletes it.
  const movies = (await q<{ video_path: string }>("SELECT video_path FROM batches WHERE video_path IS NOT NULL")).map((b) => `/b/${b.video_path}`);
  assert.deepEqual([...bucket.keys()].filter((k) => k.includes("ai-media")).sort(), movies.filter((k) => k.includes("ai-media")).sort());
});

// ---- How the Page looks (branding.ts) ----
const OLD_PICTURE = Buffer.concat([PNG, Buffer.from("old")]);
async function branding(run: (c: Awaited<ReturnType<typeof connect>>) => Promise<void>, grant: Partial<Grant> = {}) {
  look = { about: "Songs", website: "https://old.example/", picture: "1", cover: "1" };
  [looks, changes, tokenScopes, publishing] = [[], [], ["pages_manage_metadata", "business_management"], "ok"];
  useFetcher(async (address) => (String(address).includes("fbcdn") ? OLD_PICTURE : file));
  try {
    await run(await connect(grant));
  } finally {
    [tokenScopes, publishing] = [["pages_manage_posts", "read_insights"], "ok"];
  }
}
const stored = async (approval: string) => {
  const { input } = (await one<{ input: { media: string[] } }>("SELECT input FROM ai_actions WHERE id = $1", [approval]))!;
  const rows = await q<{ id: string; path: string }>("SELECT id, path FROM ai_media WHERE id = ANY($1::uuid[])", [input.media]);
  return input.media.map((id) => bucket.get(`/b/${rows.find((r) => r.id === id)!.path}`));
};

test("a Page's details are read, compared old and new, and changed only as approved", { skip }, () =>
  branding(async (c) => {
    const now = (await use(c.access, "get_page_branding", { page_id: PAGE })).out;
    assert.deepEqual([now.name, now.username, now.about, now.description, now.website], ["Page One", "pageone", "Songs", "", "https://old.example/"]);
    assert.match(now.only_on_facebook.url, /^https:\/\/www\.facebook\.com\/settings/);
    assert.ok((await use(c.access, "get_page_branding", { page_id: OTHER })).error);

    const args = { page_id: PAGE, about: "New songs", website: "https://old.example/" };
    assert.ok((await use(c.access, "update_page_details", { ...args, page_id: OTHER })).error);
    assert.match((await use(c.access, "update_page_details", { page_id: PAGE })).text, /Say what to change/);
    assert.match((await use(c.access, "update_page_details", { page_id: PAGE, about: "Songs" })).text, /nothing to change/);
    assert.ok((await use(c.access, "update_page_details", { page_id: PAGE, about: "x".repeat(101) })).error);
    assert.ok((await use(c.access, "update_page_details", { page_id: PAGE, website: "javascript:alert(1)" })).error);

    const p = await use(c.access, "update_page_details", args);
    const change = { label: "About", before: "Songs", after: "New songs" };
    assert.deepEqual([p.out.status, p.out.changes], ["waiting", [change]], "what stays the same isn't part of it");
    assert.match(p.out.next_step, /old and the new side by side/);
    const k = cardIn(p) as unknown as { changes: object[]; words: string };
    assert.deepEqual(k.changes, [change]);
    assert.match(k.words, /Now: Songs\nNew: New songs/, "an older card page shows it in words");
    assert.deepEqual(looks, [], "nothing changes before the yes");
    assert.deepEqual((await http("GET", `/api/ai-actions/${p.out.approval_id}`, undefined, as("owner"))).body.input.changes, [change]);

    const done = await confirm(c.access, p.out);
    assert.deepEqual([done.out.status, done.out.result.permalink, done.out.changes], ["done", `https://www.facebook.com/${PAGE}`, undefined]);
    assert.deepEqual(looks, [{ about: "New songs" }]);
    assert.equal((await confirm(c.access, p.out)).out.status, "done");
    assert.equal(looks.length, 1, "a second yes changes nothing");
    const { forgetMessages } = await import("./actions.js");
    await forgetMessages();
    assert.equal((await one<{ held: boolean }>("SELECT input ? 'changes' AS held FROM ai_actions WHERE id = $1", [p.out.approval_id]))!.held, false);
  }),
);

test("changing how a Page looks needs Manage, the tool's switch and the token's permissions, which are named", { skip }, () =>
  branding(async (c) => {
    const reader = await connect({ scopes: ["pages:publish"] });
    for (const [name, args] of [["update_page_details", { about: "x" }], ["update_page_picture", { image }], ["update_page_cover", { image }]] as const)
      assert.match((await use(reader.access, name, { page_id: PAGE, ...args })).text, /isn't allowed/, name);
    c = await connect();
    await q("UPDATE ai_connections SET tools_off = '{update_page_cover}' WHERE id = $1", [c.id]);
    assert.match((await use(c.access, "update_page_cover", { page_id: PAGE, image })).text, /turned this tool off/);
    await q("UPDATE ai_connections SET tools_off = '{}' WHERE id = $1", [c.id]);

    tokenScopes = ["pages_manage_metadata"];
    const cover = await use(c.access, "update_page_cover", { page_id: PAGE, image });
    assert.match(cover.text, /missing business_management, which[\s\S]*new Page token[\s\S]*Settings/);
    tokenScopes = [];
    assert.match((await use(c.access, "update_page_details", { page_id: PAGE, about: "x" })).text, /missing pages_manage_metadata/);
    const rows = (await use(c.access, "check_page_permissions", { page_id: PAGE })).out.permissions as { permission: string; granted: boolean }[];
    assert.deepEqual(rows.filter((r) => /metadata|business/.test(r.permission)).map((r) => r.granted), [false, false]);
    // Facebook won't say what the token has: its refusal then names it, and nothing changed for certain.
    tokenScopes = null;
    const p = await use(c.access, "update_page_details", { page_id: PAGE, about: "Refused" });
    publishing = "refused";
    const r = await confirm(c.access, p.out);
    assert.equal(r.out.status, "failed", r.text);
    assert.match(r.out.error, /pages_manage_metadata[\s\S]*new Page token/);
  }),
);

test("a new Page picture or cover shows the old one beside it, and only the new one goes to Facebook", { skip }, () =>
  branding(async (c) => {
    assert.match((await use(c.access, "update_page_picture", { page_id: PAGE })).text, /Give one of/);
    const s = (await use(c.access, "start_upload", { page_id: PAGE, file_type: "png", file_name: "p.png", size_bytes: PNG.length })).out;
    await fetch(s.url, { method: "PUT", headers: s.headers, body: new Uint8Array(PNG) });
    const { image_id } = (await use(c.access, "finish_upload", { page_id: PAGE, transfer_id: s.transfer_id })).out;

    const p = await use(c.access, "update_page_picture", { page_id: PAGE, image_id });
    assert.equal(p.out?.status, "waiting", p.text);
    assert.match(p.out.next_step, /side by side here: https:\/\/pages\.test\/approve\//);
    assert.deepEqual(await stored(p.out.approval_id), [PNG, OLD_PICTURE]);
    const k = cardIn(p) as unknown as { pictures: string[]; captions: string[] };
    assert.deepEqual(k.captions, ["Now", "New"]);
    assert.deepEqual(k.pictures.map((u) => bucket.get(new URL(u).pathname)), [OLD_PICTURE, PNG], "the old one first");
    assert.deepEqual((await app.inject({ url: `/api/ai-actions/${p.out.approval_id}/media/1`, headers: as("owner") })).rawPayload, OLD_PICTURE);
    assert.equal((await confirm(c.access, p.out)).out.status, "done");
    assert.deepEqual(bucket.get(new URL(looks[0]!.picture!).pathname), PNG, "Facebook fetches the new one");
    assert.equal((await one<{ u: string }>("SELECT picture_url AS u FROM pages WHERE id = $1", [PAGE]))!.u, "https://scontent.fbcdn.test/picture.jpg");

    // A cover goes up as a photo nobody sees, then becomes the cover. Without one there is nothing to compare.
    look = {};
    [looks, changes] = [[], []];
    const q1 = await use(c.access, "update_page_cover", { page_id: PAGE, image });
    assert.match(String(cardIn(q1).words), /There is no cover now/);
    assert.equal((await confirm(c.access, q1.out)).out.status, "done");
    assert.deepEqual(changes, [`POST ${PAGE}/photos`, `POST ${PAGE}`]);
    assert.deepEqual(looks, [{ cover: `${PAGE}_${posts - 1}`, no_feed_story: "true" }]);

    // Refused, the photo nobody sees goes again. Without a clear answer it stays: it may be the cover by now.
    for (const [error, status, left] of [[{ status: 400, code: 100 }, "failed", false], [{ status: 400, code: 1 }, "unknown", true]] as const) {
      const asked = await use(c.access, "update_page_cover", { page_id: PAGE, image, allow_duplicate: true });
      [coverError, changes] = [error, []];
      assert.equal((await confirm(c.access, asked.out)).out.status, status);
      coverError = null;
      assert.equal(!changes.some((x) => x.startsWith("DELETE")), left);
    }

    // No answer: nobody knows, and it isn't tried again.
    const q2 = await use(c.access, "update_page_picture", { page_id: PAGE, image });
    publishing = "silent";
    const lost = await confirm(c.access, q2.out);
    assert.equal(lost.out.status, "unknown", lost.text);
    const tries = changes.length;
    assert.equal((await confirm(c.access, q2.out)).out.status, "unknown");
    assert.equal(changes.length, tries);
  }),
);

// ---- Several videos at once (Figma 109) ----
const { groupsIdle } = await import("./groups.js");
type ListCard = { group?: string; code?: string; title: string; sub?: string; lead?: { strong?: string; text?: string }; rows?: { id: string; title: string; state: string; mark?: { text: string }; sub: string }[]; buttons?: { answer: string; label: string; kind?: string }[]; link?: { label: string; url: string }; ask?: { verb: string; cant: number }; poll?: boolean };
const listCard = (r: { meta?: Record<string, unknown> }) => r.meta?.[CARD] as ListCard;
const film = async (id: string, page = PAGE) => ({ kind: "video", ...(await upload(id, page === PAGE ? PAGE : null)), page_id: page });
const pressList = (c: { access: string }, group_id: string, code: string | undefined, answer: string, leave_out: string[] = []) => use(c.access, "videos_answer", { group_id, code: code ?? "", answer, leave_out });
const posted = () => changes.filter((x) => x === "videos finish").length;

test("several videos are one list with one yes, and the video left out stays home", { skip }, async () => {
  const c = await connect({ pageIds: [PAGE, OTHER] });
  changes = [];
  const asked = await use(c.access, "publish_videos", { posts: [await film("l1"), await film("l2", OTHER), await film("l3"), { kind: "video", page_id: PAGE, title: "Gone", message: "Watch this", upload_id: "no-such-movie" }] });
  assert.equal(asked.out?.status, "waiting", asked.text);
  assert.deepEqual(asked.out.posts.map((p: { status: string }) => p.status), ["waiting", "waiting", "waiting", "refused"]);
  assert.match(asked.out.next_step, /One video can't be posted/);
  const card = listCard(asked);
  assert.equal(card.title, "4 videos to post");
  assert.equal(card.sub, "2 Pages · Facebook");
  assert.equal(card.lead?.strong, "1 can’t be posted.");
  assert.deepEqual(card.rows!.map((r) => r.mark?.text), ["No thumbnail", "No thumbnail", "No thumbnail", "Can’t post"]);
  assert.deepEqual(card.buttons!.map((b) => b.label), ["Decline", "Post 3 videos"]);
  assert.deepEqual(card.ask, { verb: "Post", cant: 1 });
  assert.ok(!asked.text.includes(card.code!), "the AI never sees the code");
  assert.equal(posted(), 0, "nothing goes out before the yes");

  // Without the card's code nothing happens; neither does the AI get far with the card's own tool.
  const guessed = await pressList(c, asked.out.group_id, "pmc_guess", "yes");
  assert.ok(guessed.error);
  assert.equal(listCard(guessed).lead?.strong, "This card is out of date.");
  assert.equal(posted(), 0);

  // A look changes nothing and keeps the code good.
  assert.equal(listCard(await pressList(c, asked.out.group_id, card.code, "look")).code, undefined);
  const yes = await pressList(c, asked.out.group_id, card.code, "yes", [asked.out.posts[1].approval_id]);
  assert.ok(!yes.error, yes.text);
  await groupsIdle();
  assert.equal(posted(), 2);
  const after = await use(c.access, "get_videos_status", { group_id: asked.out.group_id });
  assert.equal(after.out.status, "done");
  assert.deepEqual(after.out.posts.map((p: { status: string }) => p.status), ["done", "declined", "done", "refused"]);
  assert.ok(after.out.posts[0].result);
  const done = listCard(await pressList(c, asked.out.group_id, "", "look"));
  assert.equal(done.title, "2 videos posted");
  assert.match(done.lead!.strong!, /^All 2 posted at/);
  assert.equal(done.buttons, undefined);

  // The same card pressed again sends nothing, and neither does asking for the same videos again.
  await pressList(c, asked.out.group_id, card.code, "yes");
  await use(c.access, "confirm_videos", { group_id: asked.out.group_id });
  await groupsIdle();
  assert.equal(posted(), 2);
  assert.deepEqual(await one("SELECT count(*)::int AS n FROM ai_actions WHERE group_id = $1 AND status = 'done'", [asked.out.group_id]), { n: 2 });
});

test("without a card the list is confirmed once in the chat; a newer list replaces the old one", { skip }, async () => {
  const c = await connect();
  changes = [];
  const [a, b] = [await film("c1"), await film("c2")];
  const first = await use(c.access, "publish_videos", { posts: [a, b] });
  const again = await use(c.access, "publish_videos", { posts: [a, b, await film("c3")] });
  assert.equal(again.out.status, "waiting");
  assert.equal((await use(c.access, "get_videos_status", { group_id: first.out.group_id })).out.status, "replaced");
  const old = await pressList(c, first.out.group_id, listCard(first).code, "yes");
  assert.equal(listCard(old).lead?.strong, "This card is out of date.");
  await use(c.access, "confirm_videos", { group_id: first.out.group_id });
  await groupsIdle();
  assert.equal(posted(), 0, "the old list sends nothing");

  const sent = await use(c.access, "confirm_videos", { group_id: again.out.group_id });
  await groupsIdle();
  assert.equal((await use(c.access, "get_videos_status", { group_id: again.out.group_id })).out.status, "done", sent.text);
  assert.equal(posted(), 3);
  // Each video has its own line in the log.
  assert.deepEqual(await one("SELECT count(*)::int AS n FROM ai_actions WHERE group_id = $1 AND status = 'done' AND tool = 'publish_video'", [again.out.group_id]), { n: 3 });
  // Sent once already: a new list with it says so and waits for nothing.
  const twice = await use(c.access, "publish_videos", { posts: [a] });
  assert.ok(twice.error);
  assert.match(twice.text, /None of these can be posted.*already sent to Facebook/);
});

test("a video that fails doesn't hold up the rest, and can be tried again alone", { skip }, async () => {
  const c = await connect();
  changes = [];
  const asked = await use(c.access, "publish_videos", { posts: [await film("f1"), await film("f2"), await film("f3")] });
  await q("UPDATE batches SET status = 'uploading' WHERE id = 'f2'");
  const yes = listCard(await pressList(c, asked.out.group_id, listCard(asked).code, "yes"));
  await groupsIdle();
  assert.equal(posted(), 2);
  // Without the code a look shows how it went, and nothing to press.
  const blind = listCard(await pressList(c, asked.out.group_id, "", "look"));
  assert.equal(blind.lead?.strong, "1 didn’t go.");
  assert.deepEqual([blind.buttons, blind.code], [undefined, undefined]);
  const card = { ...listCard(await pressList(c, asked.out.group_id, yes.code, "look")), code: yes.code };
  assert.equal(card.title, "2 of 3 videos posted");
  assert.equal(card.lead?.strong, "1 didn’t go.");
  assert.equal(card.rows![0]!.mark?.text, "Not posted");
  assert.deepEqual(card.buttons!.map((b) => b.label), ["Try 1 again"]);
  assert.ok(card.code);

  await q("UPDATE batches SET status = 'new' WHERE id = 'f2'");
  await pressList(c, asked.out.group_id, card.code, "retry");
  await groupsIdle();
  assert.equal(posted(), 3);
  const after = await use(c.access, "get_videos_status", { group_id: asked.out.group_id });
  assert.deepEqual(after.out.posts.map((p: { status: string }) => p.status), ["done", "done", "done"]);
});

test("a stopped list sends no more, and only the person starts the rest", { skip }, async () => {
  const c = await connect();
  changes = [];
  const asked = await use(c.access, "publish_videos", { posts: [await film("s1"), await film("s2")] });
  const id = asked.out.group_id as string;
  // As if the yes were given and the sender had not started yet.
  await q("UPDATE ai_groups SET approved_at = now(), approved_by = $2, card_code = NULL, busy_until = now() + interval '1 minute' WHERE id = $1", [id, OWNER]);
  const going = listCard(await pressList(c, id, "", "look"));
  assert.equal(going.title, "Posting 2 videos");
  assert.deepEqual(going.buttons, undefined, "a card without its code can't stop it");
  const list = await http("GET", `/api/ai-groups/${id}`, undefined, as("owner"));
  assert.equal(list.body.phase, "posting");
  assert.equal((await http("GET", `/api/ai-groups/${id}`, undefined, as("helper"))).status, 403);
  assert.equal((await http("POST", `/api/ai-groups/${id}/stop`, {}, as("helper"))).status, 403);
  const stopped = await http("POST", `/api/ai-groups/${id}/stop`, {}, as("owner"));
  assert.equal(stopped.body.phase, "stopped");
  assert.equal(stopped.body.title, "Stopped after 0 videos");
  await q("UPDATE ai_groups SET busy_until = NULL WHERE id = $1", [id]);
  await http("GET", "/api/cron/sync", undefined, { authorization: "Bearer cron" }).catch(() => null);
  await groupsIdle();
  assert.equal(posted(), 0);

  // The rest goes out when the person says so, here from Page Manager, with one left out.
  const rest = await http("POST", `/api/ai-groups/${id}/approve`, { leaveOut: [asked.out.posts[0].approval_id] }, as("owner"));
  assert.equal(rest.status, 200, JSON.stringify(rest.body));
  await groupsIdle();
  assert.equal(posted(), 1);
  assert.equal((await http("GET", `/api/ai-groups/${id}`, undefined, as("owner"))).body.title, "1 video posted");
  assert.equal((await http("POST", `/api/ai-groups/${id}/approve`, {}, as("owner"))).status, 409);
});

test("a connection that keeps approvals in Page Manager gets a link, and the chat can't confirm the list", { skip }, async () => {
  const c = await connect({ approveIn: "app" });
  changes = [];
  const asked = await use(c.access, "publish_videos", { posts: [await film("a1"), await film("a2")] });
  const card = listCard(asked);
  assert.equal(card.buttons, undefined);
  assert.equal(card.code, undefined);
  assert.equal(card.link?.url, `${HOME}/approve/list/${asked.out.group_id}`);
  assert.match(asked.out.next_step, /approve the list in Page Manager/);
  await use(c.access, "confirm_videos", { group_id: asked.out.group_id });
  await pressList(c, asked.out.group_id, "", "yes");
  await groupsIdle();
  assert.equal(posted(), 0);
  const waiting = (await http("GET", "/api/ai-connections", undefined, as("owner"))).body.waiting.filter((a: { groupId: string }) => a.groupId === asked.out.group_id);
  assert.equal(waiting.length, 2);
  const no = await http("POST", `/api/ai-groups/${asked.out.group_id}/decline`, {}, as("owner"));
  assert.equal(no.body.phase, "declined");
  assert.equal((await use(c.access, "get_videos_status", { group_id: asked.out.group_id })).out.status, "declined");
});

// ---- Several scheduled posts to delete (Figma 109 F) ----
const deleted = () => changes.filter((x) => x.startsWith("DELETE"));
const onItsCard = (id: string) => q("UPDATE ai_connections SET deletes_in = 'card', card_state = 'passed' WHERE id = $1", [id]);

test("scheduled posts to delete are one list, and only the person's press on its card deletes them", { skip }, async () => {
  const c = await connect();
  await onItsCard(c.id);
  changes = [];
  scheduledIds = new Set([`${PAGE}_21`, `${PAGE}_22`, `${PAGE}_23`]);
  const asked = await use(c.access, "delete_scheduled_posts", { posts: [21, 22, 23, 5].map((n) => ({ page_id: PAGE, post_id: `${PAGE}_${n}` })) });
  assert.equal(asked.out?.status, "waiting", asked.text);
  assert.deepEqual(asked.out.posts.map((p: { status: string }) => p.status), ["waiting", "waiting", "waiting", "refused"]);
  assert.match(asked.out.posts[3].error, /already up/);
  assert.match(asked.out.next_step, /A yes in the chat deletes nothing/);
  const card = listCard(asked);
  assert.equal(card.title, "4 scheduled posts to delete");
  assert.equal(card.lead?.strong, "1 can’t be deleted here.");
  assert.deepEqual(card.rows!.map((r) => r.mark?.text), [undefined, undefined, undefined, "Can’t delete"]);
  assert.deepEqual(card.buttons, [{ answer: "no", label: "Decline" }, { answer: "yes", label: "Delete 3 scheduled posts", kind: "danger" }]);
  assert.deepEqual(card.ask, { verb: "Delete", cant: 1, one: "scheduled post", many: "scheduled posts" });
  assert.ok(!asked.text.includes(card.code!), "the AI never sees the code");

  // Nothing the AI can call deletes: not the tool that confirms lists, not the one for single requests, not the card's own without its code.
  await use(c.access, "confirm_videos", { group_id: asked.out.group_id });
  assert.equal((await confirm(c.access, { approval_id: asked.out.posts[0].approval_id, page_id: PAGE, tool: "delete_post" })).out.status, "waiting");
  assert.ok((await pressList(c, asked.out.group_id, "pmc_guess", "yes")).error);
  await groupsIdle();
  assert.deepEqual(deleted(), []);

  // One went out while the card was on the screen: it is left alone. One is left out on the card.
  scheduledIds.delete(`${PAGE}_22`);
  const yes = await pressList(c, asked.out.group_id, card.code, "yes", [asked.out.posts[2].approval_id]);
  assert.ok(!yes.error, yes.text);
  await groupsIdle();
  assert.deepEqual(deleted(), [`DELETE ${PAGE}_21`]);
  const after = await use(c.access, "get_delete_status", { group_id: asked.out.group_id });
  assert.equal(after.out.status, "done");
  assert.deepEqual(after.out.posts.map((p: { status: string }) => p.status), ["done", "failed", "declined", "refused"]);
  assert.match(after.out.posts[1].error, /already gone out/);
  const done = listCard(await pressList(c, asked.out.group_id, "", "look"));
  assert.equal(done.title, "1 of 2 scheduled posts deleted");
  assert.equal(done.lead?.strong, "1 wasn’t deleted.");
  assert.equal(done.buttons, undefined, "a look without the code shows nothing to press");

  // The same card again deletes nothing more.
  await pressList(c, asked.out.group_id, card.code, "yes");
  await groupsIdle();
  assert.equal(deleted().length, 1);
});

test("until it is switched on for the app, a delete list is approved in Page Manager", { skip }, async () => {
  const c = await connect();
  changes = [];
  scheduledIds = new Set([`${PAGE}_31`, `${PAGE}_32`]);
  const posts = [31, 32].map((n) => ({ page_id: PAGE, post_id: `${PAGE}_${n}` }));
  const asked = await use(c.access, "delete_scheduled_posts", { posts });
  const card = listCard(asked);
  assert.equal(card.buttons, undefined);
  assert.equal(card.code, undefined);
  assert.equal(card.link?.url, `${HOME}/approve/list/${asked.out.group_id}`);
  assert.match((card as unknown as { note: { text: string } }).note.text, /^Deleting from the chat is off for this app\. Approve all 2 /);
  assert.match(asked.out.next_step, /approve the list in Page Manager/);
  await pressList(c, asked.out.group_id, "", "yes");
  await groupsIdle();
  assert.deepEqual(deleted(), []);

  // The switch alone isn't enough: the app's card has to have passed its test.
  assert.equal((await http("PATCH", `/api/ai-connections/${c.id}`, { deletesIn: "card" }, as("owner"))).body.deletesIn, "card");
  assert.equal(listCard(await pressList(c, asked.out.group_id, "", "look")).buttons, undefined);
  // Asked again, the list is a new one and the old card is out of date.
  const again = await use(c.access, "delete_scheduled_posts", { posts });
  assert.equal(listCard(again).buttons, undefined);
  assert.equal((await use(c.access, "get_delete_status", { group_id: asked.out.group_id })).out.status, "replaced");
  asked.out.group_id = again.out.group_id;

  const page = await http("GET", `/api/ai-groups/${asked.out.group_id}`, undefined, as("owner"));
  assert.equal(page.body.deleting, true);
  assert.equal(page.body.title, "2 scheduled posts to delete");
  assert.equal((await http("POST", `/api/ai-groups/${asked.out.group_id}/approve`, {}, as("helper"))).status, 403);
  assert.equal((await http("POST", `/api/ai-groups/${asked.out.group_id}/approve`, {}, as("owner"))).status, 200);
  await groupsIdle();
  assert.deepEqual(deleted(), [`DELETE ${PAGE}_31`, `DELETE ${PAGE}_32`]);
  const done = await http("GET", `/api/ai-groups/${asked.out.group_id}`, undefined, as("owner"));
  assert.equal(done.body.title, "2 scheduled posts deleted");
});

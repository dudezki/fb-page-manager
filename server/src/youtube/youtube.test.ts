import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import type { FastifyInstance } from "fastify";
import pg from "pg";
import { dropTestDatabase } from "../testDatabase.js";

/**
 * A Page's YouTube twin, end to end against a stand-in Google, YouTube, Facebook and storage. Nothing leaves this
 * computer: any other address fails the test. Needs TEST_DATABASE_URL (a throwaway local Postgres).
 */
const TEST_DB = process.env.TEST_DATABASE_URL;
if (TEST_DB && !/@?(localhost|127\.0\.0\.1)[:/]/.test(TEST_DB)) throw new Error("TEST_DATABASE_URL must be on this computer.");
const NAME = `youtube_test_${process.pid}`;
const own = new URL(TEST_DB ?? "postgres://nobody@127.0.0.1:1/none");
own.pathname = `/${NAME}`;
const PART = 256 * 1024;
Object.assign(process.env, {
  VERCEL: "",
  DATABASE_URL: own.href,
  TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString("base64"),
  CRON_SECRET: "cron",
  AI_GATEWAY_API_KEY: "test",
  APP_URL: "https://app.test",
  R2_ENDPOINT: "http://storage.test",
  R2_ACCESS_KEY_ID: "k",
  R2_SECRET_ACCESS_KEY: "s",
  R2_BUCKET: "b",
  GOOGLE_CLIENT_ID: "client-id",
  GOOGLE_CLIENT_SECRET: "client-secret",
  YOUTUBE_SYNC: "on",
  YOUTUBE_WORKSPACES: "aaaa-mistyped, AAAAAAAA-0000-4000-8000-00000000FFFF",
  PRIVACY_URL: "https://policies.test/privacy",
  TERMS_URL: "https://policies.test/terms",
  YOUTUBE_PART_BYTES: String(PART),
});
const skip = !TEST_DB && "needs TEST_DATABASE_URL";
const db = await import("../db.js");
const { q, one } = db;
const { config } = await import("../config.js");
const { FIRST_WORKSPACE } = await import("../migrations/workspaces.js");
const { inWorkspace } = await import("../workspace.js");
const { publish, releasePostedVideos } = await import("../facebook/publish.js");
const { removeChannel } = await import("./remove.js");
const { youtubeNotesMigration } = await import("../migrations/youtubeNotes.js");
const CONFIGURED = config.youtube.workspaces;
const { APP_UPLOADS_PER_DAY, WORKSPACE_UPLOADS_PER_DAY } = await import("./quota.js");

const OTHER_WORKSPACE = "bbbbbbbb-0000-4000-8000-000000000001";
const [OWNER, HELPER, SECOND, STRANGER] = [1, 2, 3, 4].map((n) => `aaaaaaaa-0000-4000-8000-00000000000${n}`) as [string, string, string, string];
const [PAGE, PAGE2, THEIRS] = ["7100000001", "7100000002", "7200000001"];
const VIDEO = Buffer.alloc(PART * 2 + 1000, 7);
const SCOPES = "https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.readonly";

// ---- The stand-ins ----
interface Session { notify: string | null; meta: { snippet: { title: string; description: string; tags?: string[] }; status: Record<string, unknown> }; received: number; total: number; videoId: string | null; gone: boolean; by: string }
let files: Map<string, { bytes: Buffer; type: string }>;
let sessions: Session[];
type FakeChannel = { id: string; title: string; /** Its settings and banner. */ branding?: Record<string, string>; banner?: string; subscribers?: string; hidesCount?: boolean };
let google: {
  scope: string; /** Google can't take a withdrawal just now. */ busy: boolean; refresh: string | null; channel: FakeChannel | null; lost: boolean; /** Tokens Google no longer takes. */ dead: string[]; /** Whose channel a token is for, when there are several. */ owners: Record<string, FakeChannel>; revoked: string[]; exchanged: URLSearchParams[]; thumbnails: string[]; /** The pictures themselves, in the same order. */ pictures: Buffer[]; thumbnailStatus: number;
  /** Called for each part before it is taken: throw, or answer something else. */
  onPart: ((s: Session, from: number) => Response | void) | null;
  /** The part arrives, but its answer is lost. */
  loseAnswer: boolean;
  /** What is on the channel, newest first, and what a read answers instead. */
  library: { id: string; title?: string; privacy?: string; publishAt?: string; upload?: string; views?: string; likes?: string; comments?: string; duration?: string; size?: [number, number]; description?: string; embeddable?: boolean; owner?: string; tags?: string[]; kids?: boolean }[]; readError: { status: number; reason: string } | null; reads: string[];
  /** The channel's days as YouTube Analytics reports them: [day, views, minutes watched, gained, lost]. `dayAsks` counts the requests. */
  days: [string, number, number, number, number][]; dayAsks: URLSearchParams[]; dayError: { status: number; reason: string } | null;
  /** What reading the channel with its totals answers instead. */
  totalsError: { status: number; reason: string } | null;
  /** Comment threads on the channel, newest first (the first comment is the top one), every reply under a comment, and replies sent. */
  threads: { video: string; total?: number; comments: { id: string; by: string; name?: string; text: string; at: string }[] }[]; replies: Record<string, { id: string; by: string; text: string; at: string }[]>; sent: { parentId: string; text: string }[]; commentError: { status: number; reason: string } | null;
  /** Changes and deletions YouTube was asked for, and what it answers instead of doing them. */
  changes: { id: string; snippet: Record<string, unknown>; status: Record<string, unknown> }[]; deleted: string[]; changeError: { status: number; reason: string } | null;
  /** What the channel was asked to become, banners included, and what YouTube answers instead. */
  settings: { id: string; brandingSettings: { channel: Record<string, string> } }[]; banners: Buffer[]; brandingError: { status: number; reason: string } | null;
  openError: { status: number; reason: string } | null; state: { uploadStatus: string; failureReason?: string; rejectionReason?: string };
};
let facebook: { fail: boolean; posts: string[]; onFinish: (() => void) | null; /** The file Facebook gives for a published video; null for none. */ file: Buffer | null; owner: string; reads: number };
const realFetch = globalThis.fetch;
const no = (status: number, reason: string) => Response.json({ error: { code: status, message: `stand-in: ${reason}`, errors: [{ reason }] } }, { status });

async function standIn(input: unknown, init?: RequestInit): Promise<Response> {
  const req = input instanceof Request ? input : null;
  const url = new URL(req ? req.url : String(input));
  const method = req?.method ?? init?.method ?? "GET";
  const headers = req?.headers ?? new Headers(init?.headers);
  if (url.hostname === "storage.test") {
    const key = decodeURIComponent(url.pathname.slice(3));
    const f = files.get(key);
    if (method === "POST" && url.searchParams.has("uploads")) return new Response("<UploadId>up-1</UploadId>");
    if (method === "POST") return files.set(key, { bytes: VIDEO, type: "video/mp4" }), new Response("<ok/>");
    if (method === "DELETE") return files.delete(key), new Response(null, { status: 204 });
    if (method === "PUT") return files.set(key, { bytes: Buffer.from(req ? await req.arrayBuffer() : await new Response(init!.body).arrayBuffer()), type: headers.get("content-type") ?? "" }), new Response(null);
    if (!f) return new Response(null, { status: 404 });
    if (method === "HEAD") return new Response(null, { headers: { "content-length": String(f.bytes.length), "content-type": f.type } });
    const m = /bytes=(\d+)-(\d+)/.exec(headers.get("range") ?? "");
    return new Response(new Uint8Array(m ? f.bytes.subarray(Number(m[1]), Number(m[2]) + 1) : f.bytes), { status: m ? 206 : 200, headers: { "content-type": f.type } });
  }
  if (url.hostname === "video.fbcdn.net") {
    facebook.reads++;
    if (!facebook.file) return new Response(null, { status: 404 });
    const [, from, to] = /^bytes=(\d+)-(\d+)$/.exec(headers.get("range")!)!.map(Number) as [number, number, number];
    const part = facebook.file!.subarray(from, to + 1);
    return new Response(new Uint8Array(part), { status: 206, headers: { "content-type": "video/mp4", "content-range": `bytes ${from}-${from + part.length - 1}/${facebook.file!.length}` } });
  }
  if (url.hostname === "graph.facebook.com" && url.searchParams.get("fields") === "source,from") return Response.json({ from: { id: facebook.owner }, ...(facebook.file ? { source: "https://video.fbcdn.net/v.mp4" } : {}) });
  if (url.hostname === "graph.facebook.com" || url.hostname === "rupload.test") {
    if (method === "GET") return Response.json({ permalink_url: "/reel/1" });
    const body = init?.body instanceof URLSearchParams ? init.body : new URLSearchParams();
    if (body.get("upload_phase") === "start") return Response.json({ video_id: "900", upload_url: "https://rupload.test/x" });
    if (body.get("upload_phase") === "finish") {
      facebook.onFinish?.();
      if (facebook.fail) return Response.json({ error: { message: "no", code: 1 } }, { status: 400 });
      facebook.posts.push(body.get("video_state")!);
    }
    return Response.json({ success: true });
  }
  if (url.href === "https://oauth2.googleapis.com/token") {
    const f = new URLSearchParams(String(init!.body));
    if (f.get("grant_type") === "refresh_token") return google.lost || google.dead.includes(f.get("refresh_token")!) ? Response.json({ error: "invalid_grant" }, { status: 400 }) : Response.json({ access_token: `access ${f.get("refresh_token")}` });
    google.exchanged.push(f);
    return Response.json({ access_token: `access ${google.refresh ?? "only"}`, refresh_token: google.refresh ?? undefined, scope: google.scope });
  }
  if (url.href === "https://oauth2.googleapis.com/revoke" && google.busy) return new Response("{}", { status: 503 });
  if (url.href === "https://oauth2.googleapis.com/revoke") return google.revoked.push(new URLSearchParams(String(init!.body)).get("token")!), new Response("{}");
  if (url.hostname === "ai-gateway.vercel.sh" && url.pathname === "/v1/models")
    return Response.json({ data: [{ id: "test/writer", type: "language", tags: ["structured-output"], modalities: { input: ["text"], output: ["text"] }, reasoning_options: [{ type: "effort", values: ["none", "low"] }] }] });
  if (url.hostname === "ai-gateway.vercel.sh" && method === "POST") {
    if (ai.late) throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
    ai.thinking.push(JSON.parse(String(init!.body)).reasoning);
    // The writer, then the painter. Both are paid for, so both are counted.
    if (url.pathname.endsWith("/chat/completions")) return ai.asked.push(JSON.parse(String(init!.body)).messages.at(-1).content), Response.json({ id: "gen-1", usage: { prompt_tokens: 900, completion_tokens: 200, cost: 0.004 }, choices: [{ message: { content: JSON.stringify(ai.words ?? { prompt: "A singer under a street lamp.", title: "Night Song" }) } }] });
    return ai.painted++, Response.json({ data: [{ b64_json: PAINTED.toString("base64") }] });
  }
  if (url.hostname === "youtubeanalytics.googleapis.com") {
    assert.equal(url.pathname, "/v2/reports");
    google.dayAsks.push(url.searchParams);
    if (google.dayError) return Response.json({ error: { errors: [{ reason: google.dayError.reason }] } }, { status: google.dayError.status });
    // Dimensions first, then metrics in an order of YouTube's choosing; a day with nothing is left out.
    return Response.json({ kind: "youtubeAnalytics#resultTable", columnHeaders: ["day", "subscribersLost", "views", "estimatedMinutesWatched", "subscribersGained"].map((name) => ({ name })), ...(google.days.length ? { rows: google.days.map(([d, v, m, g, l]) => [d, l, v, m, g]) } : {}) });
  }
  if (url.hostname !== "www.googleapis.com") throw new Error(`The app called ${url.href}`);
  if (url.pathname === "/session") {
    const s = sessions[Number(url.searchParams.get("n"))]!;
    if (method === "DELETE") return (s.gone = true), new Response(null, { status: 499 });
    if (s.gone) return new Response(null, { status: 404 });
    const answer = () => (s.videoId ? Response.json({ id: s.videoId }, { status: 201 }) : new Response(null, { status: 308, headers: s.received ? { range: `bytes=0-${s.received - 1}` } : {} }));
    const m = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(headers.get("content-range")!);
    if (!m) return answer();
    const early = google.onPart?.(s, Number(m[1]));
    if (early) return early;
    assert.equal(Number(m[1]), s.received, "a part starts where YouTube stopped");
    const size = (init!.body as Blob).size;
    assert.equal(size, Number(m[2]) - Number(m[1]) + 1);
    s.received += size;
    if (s.received === s.total) s.videoId = `vid${sessions.indexOf(s)}`;
    else assert.equal(size % PART, 0, "parts are multiples of 256 KB");
    if (google.loseAnswer) throw new Error("connection lost");
    return answer();
  }
  const by = /^Bearer access (.+)$/.exec(headers.get("authorization") ?? "")?.[1];
  assert.ok(by);
  const channel = google.owners[by] ?? google.channel;
  if (url.pathname === "/upload/youtube/v3/channelBanners/insert") {
    if (google.brandingError) return no(google.brandingError.status, google.brandingError.reason);
    google.banners.push(Buffer.from(await (init!.body as Blob).arrayBuffer()));
    channel!.banner = `https://yt3.test/banner-${google.banners.length}`;
    return Response.json({ url: channel!.banner });
  }
  if (url.pathname === "/youtube/v3/channels" && method === "PUT") {
    assert.equal(url.searchParams.get("part"), "brandingSettings");
    if (google.brandingError) return no(google.brandingError.status, google.brandingError.reason);
    const body = JSON.parse(String(init!.body));
    google.settings.push(body);
    channel!.branding = body.brandingSettings.channel; // what was left out is gone
    return Response.json(body);
  }
  if (url.pathname === "/youtube/v3/channels" && url.searchParams.get("part") === "snippet,brandingSettings")
    return Response.json({ items: channel ? [{ id: channel.id, snippet: { title: channel.title, customUrl: "@twin", thumbnails: { high: { url: "https://yt3.test/p.jpg" } } }, brandingSettings: { channel: { title: channel.title, ...channel.branding }, ...(channel.banner ? { image: { bannerExternalUrl: channel.banner } } : {}) } }] : [] });
  if (url.pathname.endsWith("/channels") && google.totalsError) return no(google.totalsError.status, google.totalsError.reason);
  if (url.pathname.endsWith("/channels"))
    return channel
      ? Response.json({ items: [{ id: channel.id, snippet: { title: channel.title, customUrl: "@twin", thumbnails: { default: { url: "https://yt3.test/p.jpg" } } }, statistics: { ...(channel.hidesCount ? { hiddenSubscriberCount: true, subscriberCount: "0" } : { subscriberCount: channel.subscribers ?? "12400" }), viewCount: "1200000", videoCount: String(google.library.length) }, contentDetails: { relatedPlaylists: { uploads: `UU-${channel.id}` } } }] })
      : no(401, "youtubeSignupRequired");
  if (url.pathname.endsWith("/playlistItems")) {
    google.reads.push(url.search);
    if (google.readError) return no(google.readError.status, google.readError.reason);
    assert.equal(url.searchParams.get("playlistId"), `UU-${channel!.id}`, "only the channel's own uploads are listed");
    const from = Number((url.searchParams.get("pageToken") ?? "p0").slice(1));
    const size = Number(url.searchParams.get("maxResults"));
    return Response.json({ items: google.library.slice(from, from + size).map((v) => ({ contentDetails: { videoId: v.id } })), ...(from + size < google.library.length ? { nextPageToken: `p${from + size}` } : {}) });
  }
  const asComment = (c: { id: string; by: string; name?: string; text: string; at: string }) => ({ id: c.id, snippet: { authorDisplayName: c.name ?? `@${c.by}`, authorProfileImageUrl: `https://yt3.test/${c.by}.jpg`, authorChannelId: { value: c.by }, textOriginal: c.text, textDisplay: c.text, publishedAt: c.at } });
  if (url.pathname === "/youtube/v3/commentThreads") {
    google.reads.push(url.search);
    if (google.commentError) return no(google.commentError.status, google.commentError.reason);
    assert.equal(url.searchParams.get("allThreadsRelatedToChannelId"), channel!.id);
    assert.equal(url.searchParams.get("textFormat"), "plainText");
    return Response.json({ items: google.threads.map((t) => ({ id: t.comments[0]!.id, snippet: { videoId: t.video, totalReplyCount: t.total ?? t.comments.length - 1, topLevelComment: asComment(t.comments[0]!) }, replies: { comments: t.comments.slice(1, 6).map(asComment) } })) });
  }
  if (url.pathname === "/youtube/v3/comments" && method === "POST") {
    if (google.commentError) return no(google.commentError.status, google.commentError.reason);
    const body = JSON.parse(String(init!.body));
    google.sent.push({ parentId: body.snippet.parentId, text: body.snippet.textOriginal });
    return Response.json({ id: `${body.snippet.parentId}.r${google.sent.length}`, snippet: body.snippet });
  }
  if (url.pathname === "/youtube/v3/comments") {
    google.reads.push(url.search);
    return Response.json({ items: (google.replies[url.searchParams.get("parentId")!] ?? []).map(asComment) });
  }
  if (url.pathname === "/youtube/v3/videos" && method === "DELETE") {
    if (google.changeError) return no(google.changeError.status, google.changeError.reason);
    google.deleted.push(url.searchParams.get("id")!);
    google.library = google.library.filter((v) => v.id !== url.searchParams.get("id"));
    return new Response(null, { status: 204 });
  }
  if (url.pathname === "/youtube/v3/videos" && method === "PUT") {
    assert.equal(url.searchParams.get("part"), "snippet,status");
    if (google.changeError) return no(google.changeError.status, google.changeError.reason);
    const body = JSON.parse(String(init!.body));
    google.changes.push(body);
    const v = google.library.find((x) => x.id === body.id)!;
    Object.assign(v, { title: body.snippet.title, description: body.snippet.description, privacy: body.status.privacyStatus, publishAt: body.status.publishAt, kids: body.status.selfDeclaredMadeForKids });
    return Response.json(body);
  }
  if (url.pathname === "/youtube/v3/videos" && url.searchParams.get("part") === "snippet,status") {
    const v = google.library.find((x) => x.id === url.searchParams.get("id"));
    return Response.json({
      items: v
        ? [{
            snippet: { channelId: v.owner ?? "UC1", title: v.title ?? "A video", description: v.description ?? "", categoryId: "10", publishedAt: "2026-12-20T10:00:00Z", defaultAudioLanguage: "tl", ...(v.tags ? { tags: v.tags } : {}) },
            status: { uploadStatus: v.upload ?? "processed", privacyStatus: v.privacy ?? "public", ...(v.publishAt ? { publishAt: v.publishAt } : {}), embeddable: v.embeddable !== false, license: "youtube", publicStatsViewable: true, madeForKids: !!v.kids, selfDeclaredMadeForKids: !!v.kids, containsSyntheticMedia: true },
          }]
        : [],
    });
  }
  if (url.pathname === "/youtube/v3/videos" && url.searchParams.get("part") === "snippet") {
    const v = google.library.find((x) => x.id === url.searchParams.get("id"));
    return Response.json({ items: v ? [{ snippet: { channelId: v.owner ?? "UC1", title: v.title ?? "A video", description: v.description ?? "" } }] : [] });
  }
  if (url.pathname === "/youtube/v3/videos" && url.searchParams.get("part")!.includes("snippet")) {
    assert.ok(url.searchParams.get("part")!.includes("player") && url.searchParams.get("maxHeight"), "the shape is asked for");
    const ids = url.searchParams.get("id")!.split(",");
    return Response.json({
      // In YouTube's order, not the one asked for.
      items: google.library.filter((v) => ids.includes(v.id)).reverse().map((v) => ({
        id: v.id,
        snippet: { title: v.title ?? `Video ${v.id}`, description: v.description ?? "", publishedAt: "2026-12-20T10:00:00Z", thumbnails: { medium: { url: `https://i.ytimg.test/${v.id}.jpg` }, ...(v.size ? { maxres: { url: `https://i.ytimg.test/${v.id}-big.jpg` } } : {}) } },
        status: { uploadStatus: v.upload ?? "processed", privacyStatus: v.privacy ?? "public", ...(v.publishAt ? { publishAt: v.publishAt } : {}), ...(v.embeddable === false ? { embeddable: false } : {}) },
        ...(v.size ? { player: { embedWidth: String(v.size[0]), embedHeight: String(v.size[1]) } } : {}),
        statistics: { ...(v.views ? { viewCount: v.views } : {}), ...(v.likes ? { likeCount: v.likes } : {}), ...(v.comments ? { commentCount: v.comments } : {}) },
        contentDetails: { duration: v.duration ?? "PT41S" },
      })),
    });
  }
  if (url.pathname === "/upload/youtube/v3/videos") {
    if (google.openError) return no(google.openError.status, google.openError.reason);
    sessions.push({ notify: url.searchParams.get("notifySubscribers"), meta: JSON.parse(String(init!.body)), received: 0, total: Number(headers.get("x-upload-content-length")), videoId: null, gone: false, by });
    return new Response(null, { headers: { location: `https://www.googleapis.com/session?n=${sessions.length - 1}` } });
  }
  if (url.pathname.endsWith("/thumbnails/set")) google.pictures.push(Buffer.from(await new Response(init!.body).arrayBuffer()));
  if (url.pathname.endsWith("/thumbnails/set")) return google.thumbnails.push(url.searchParams.get("videoId")!), google.thumbnailStatus === 200 ? Response.json({}) : no(google.thumbnailStatus, google.thumbnailStatus === 429 ? "uploadRateLimitExceeded" : "forbidden");
  if (url.pathname === "/youtube/v3/videos") return Response.json({ items: [{ status: google.state }] });
  throw new Error(`Unknown Google address ${url.href}`);
}

const PAINTED = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(300, 9), Buffer.from([0xff, 0xd9])]);
const ai = { asked: [] as string[], thinking: [] as unknown[], late: false, painted: 0, words: null as object | null };

// ---- Helpers ----
let app: FastifyInstance;
const cookies: Record<string, string> = {};
async function call(who: string | null, method: string, url: string, body?: object) {
  const r = await app.inject({ method: method as "GET", url, headers: who === "cron" ? { authorization: "Bearer cron" } : who ? { cookie: cookies[who]! } : {}, ...(body ? { payload: body } : {}) });
  return { status: r.statusCode, body: r.headers["content-type"]?.toString().includes("json") ? r.json() : null, to: r.headers.location as string | undefined, text: r.body };
}
/** Signs in at Google and comes back. Returns where the browser lands. */
async function toGoogleAndBack(who = "owner", page = PAGE, answer: Record<string, string> = { code: "the-code" }) {
  const { body } = await call(who, "POST", `/api/pages/${page}/youtube/connect`, { agreed: true });
  const state = new URL(body.url).searchParams.get("state")!;
  return { url: new URL(body.url), state, landed: (await call(who, "GET", `/api/youtube/callback?${new URLSearchParams({ state, ...answer })}`)).to };
}
async function connect(who = "owner", page = PAGE) {
  await toGoogleAndBack(who, page);
  const r = await call(who, "POST", `/api/pages/${page}/youtube/confirm`, { channelId: google.channel!.id });
  assert.equal(r.status, 200, r.text);
}
let made = 0;
async function movie(o: { page?: string; workspace?: string; thumb?: string } = {}) {
  const id = `movie-${++made}`;
  files.set(`batches/${id}/v.mp4`, { bytes: VIDEO, type: "video/mp4" });
  if (o.thumb) files.set(`batches/${id}/t`, { bytes: Buffer.alloc(500, 1), type: o.thumb });
  await q("INSERT INTO batches (id, title, description, caption, hashtags, page_id, workspace_id, format, video_path, video_bytes, thumb_path) VALUES ($1, 'A title', '', 'A caption', '[\"#tag\"]', $2, $3, 'reel', $4, $5, $6)", [
    id, o.page ?? PAGE, o.workspace ?? FIRST_WORKSPACE, `batches/${id}/v.mp4`, VIDEO.length, o.thumb ? `batches/${id}/t` : null,
  ]);
  return id;
}
const ask = (o: object = {}) => ({ channelId: "UC1", title: "On YouTube", description: "Hello", visibility: "public", madeForKids: false, syntheticMedia: true, ...o });
const post = (id: string, youtube?: object | null, scheduledFor?: string) =>
  call("owner", "POST", `/api/batches/${id}/publish`, { mode: scheduledFor ? "schedule" : "now", ...(scheduledFor ? { scheduledFor } : {}), ...(youtube === undefined ? {} : { youtube }) });
const cron = async () => {
  await q("UPDATE youtube_uploads SET next_try_at = now() WHERE next_try_at < now() + interval '3 hours'");
  const r = await call("cron", "GET", "/api/cron/youtube");
  assert.equal(r.status, 200, r.text);
  return r.body;
};
const copy = async (id: string) => (await call("owner", "GET", `/api/batches/${id}/youtube`)).body.copy;
const stored = (id: string) => files.has(`batches/${id}/v.mp4`);
const inHours = (h: number) => new Date(Date.now() + h * 3600_000).toISOString();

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
  for (const [id, name, role, w] of [[OWNER, "owner", "owner", FIRST_WORKSPACE], [HELPER, "helper", "contributor", FIRST_WORKSPACE], [STRANGER, "stranger", "owner", OTHER_WORKSPACE], [SECOND, "second", "contributor", FIRST_WORKSPACE]] as const) {
    await q("INSERT INTO users (id, email, name, role) VALUES ($1, $2, $3, 'contributor')", [id, `${name}@youtube.test`, name]);
    await q("INSERT INTO workspace_members (workspace_id, user_id, role, status, uploads_per_day, ai_per_day, accepted_at) VALUES ($1, $2, $3, 'active', 9, 9, now())", [w, id, role]);
    cookies[name] = `${COOKIE}=${await createSession(id, w)}`;
  }
  for (const [p, w] of [[PAGE, FIRST_WORKSPACE], [PAGE2, FIRST_WORKSPACE], [THEIRS, OTHER_WORKSPACE]] as const) await q("INSERT INTO pages (id, name, token_enc, workspace_id) VALUES ($1, 'Page', $2, $3)", [p, encryptSecret("t"), w]);
  await q("INSERT INTO user_pages (user_id, page_id) VALUES ($1, $2)", [HELPER, PAGE]);
  globalThis.fetch = standIn as typeof fetch;
  const { buildApp } = await import("../app.js");
  app = await buildApp();
  await app.ready();
});
beforeEach(async () => {
  files = new Map();
  sessions = [];
  google = { scope: SCOPES, busy: false, refresh: "refresh-token", channel: { id: "UC1", title: "Twin" }, lost: false, dead: [], owners: {}, revoked: [], exchanged: [], thumbnails: [], pictures: [], thumbnailStatus: 200, onPart: null, loseAnswer: false, library: [], readError: null, reads: [], changes: [], deleted: [], changeError: null, threads: [], replies: {}, sent: [], commentError: null, days: [], dayAsks: [], dayError: null, totalsError: null, openError: null, settings: [], banners: [], brandingError: null, state: { uploadStatus: "processed" } };
  facebook = { fail: false, posts: [], onFinish: null, file: Buffer.alloc(PART * 2 + 77, 3), owner: PAGE, reads: 0 };
  Object.assign(config.youtube, { on: true, workspaces: [FIRST_WORKSPACE, OTHER_WORKSPACE], fullAccess: false });
  if (TEST_DB) for (const t of ["youtube_channels", "youtube_connect_attempts", "youtube_daily_use", "youtube_files", "batches", "login_attempts"]) await q(`DELETE FROM ${t}`);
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

// ---- Connecting ----
test("with the wider access switched on, a channel gives what it chooses and the app keeps Google's own list", { skip }, async () => {
  const [MANAGE, NUMBERS] = ["https://www.googleapis.com/auth/youtube.force-ssl", "https://www.googleapis.com/auth/yt-analytics.readonly"];
  const at = `/api/pages/${PAGE}/youtube`;
  const channel = async () => (await call("owner", "GET", at)).body.channel;
  const scopes = async () => (await one<{ scopes: string[] }>("SELECT scopes FROM youtube_channels"))!.scopes;

  // Connected before: only the two it had to give. Nothing more is offered while the wider access is off.
  await connect();
  assert.deepEqual([(await channel()).access, (await channel()).canGiveMore], [{ manage: false, analytics: false }, false]);
  await q("UPDATE youtube_channels SET scopes = '{}', visibility = 'unlisted'");
  Object.assign(config.youtube, { fullAccess: true });
  assert.equal((await channel()).canGiveMore, true, "an earlier connection can now give more");

  // Reconnecting asks for all four. They tick everything; something this app never asked for isn't kept.
  google.scope = `${SCOPES} ${MANAGE} ${NUMBERS} https://www.googleapis.com/auth/userinfo.email`;
  const { url } = await toGoogleAndBack();
  assert.equal(url.searchParams.get("scope"), `${SCOPES} ${MANAGE} ${NUMBERS}`);
  const waiting = (await call("owner", "GET", at)).body;
  assert.deepEqual([waiting.pending.access, waiting.channel.access], [{ manage: true, analytics: true }, { manage: false, analytics: false }], "nothing changes until they confirm");
  assert.equal((await call("owner", "POST", `${at}/confirm`, { channelId: "UC1" })).status, 200);
  const c = await channel();
  assert.deepEqual([c.access, c.canGiveMore, c.visibility], [{ manage: true, analytics: true }, false, "unlisted"], "its settings are kept");
  assert.deepEqual(await scopes(), [...SCOPES.split(" "), MANAGE, NUMBERS]);

  // Unticking the extras still connects; unticking one of the first two doesn't.
  google.scope = `${SCOPES} ${NUMBERS}`;
  await connect();
  assert.deepEqual([(await channel()).access, (await channel()).canGiveMore], [{ manage: false, analytics: true }, true]);
  google.scope = `${SCOPES.split(" ")[1]} ${MANAGE} ${NUMBERS}`;
  assert.equal((await toGoogleAndBack()).landed, `/settings/pages/${PAGE}?youtube=permissions`);
  assert.deepEqual((await channel()).access, { manage: false, analytics: true }, "a refused attempt leaves the connection as it was");
});

test("connecting asks Google for two permissions only, and links nothing until the channel is confirmed", { skip }, async () => {
  const { url, landed } = await toGoogleAndBack();
  assert.equal(url.origin + url.pathname, "https://accounts.google.com/o/oauth2/v2/auth");
  assert.equal(url.searchParams.get("scope"), SCOPES);
  assert.equal(url.searchParams.get("redirect_uri"), "https://app.test/api/youtube/callback");
  assert.equal(url.searchParams.get("access_type"), "offline");
  assert.equal(url.searchParams.get("code_challenge_method"), "S256");
  assert.ok(!url.href.includes("client-secret"));
  const { createHash } = await import("node:crypto");
  assert.equal(createHash("sha256").update(google.exchanged[0]!.get("code_verifier")!).digest("base64url"), url.searchParams.get("code_challenge"));
  assert.equal(landed, `/settings/pages/${PAGE}?youtube=confirm`);

  let s = await call("owner", "GET", `/api/pages/${PAGE}/youtube`);
  assert.equal(s.body.channel, null);
  assert.equal(s.body.pending.title, "Twin");
  assert.equal((await call("owner", "POST", `/api/pages/${PAGE}/youtube/confirm`, { channelId: "UC-other" })).status, 409, "a yes to another channel links nothing");
  s = await call("owner", "POST", `/api/pages/${PAGE}/youtube/confirm`, { channelId: "UC1" });
  assert.equal(s.status, 200);
  assert.deepEqual([s.body.channel.id, s.body.channel.visibility, s.body.channel.madeForKids, s.body.channel.syntheticMedia, s.body.channel.autoSync, s.body.pending], ["UC1", "private", null, null, false, null], "safe defaults");
  assert.ok(!s.text.includes("refresh-token"));
  const row = await one<{ x: string }>("SELECT c::text AS x FROM youtube_channels c");
  assert.ok(!row!.x.includes("refresh-token"), "the token is encrypted");
});

test("Google's answer counts once, in time, and only for the person who started", { skip }, async () => {
  const start = async () => new URL((await call("owner", "POST", `/api/pages/${PAGE}/youtube/connect`, { agreed: true })).body.url).searchParams.get("state")!;
  const back = async (who: string | null, state: string) => (await call(who, "GET", `/api/youtube/callback?code=c&state=${state}`)).to;
  const state = await start();
  for (const who of [null, "helper", "stranger"]) assert.equal(await back(who, state), "/settings?youtube=expired", String(who));
  assert.equal(await back("owner", "made-up"), "/settings?youtube=expired");
  assert.equal(google.exchanged.length, 0);
  assert.equal(await back("owner", state), `/settings/pages/${PAGE}?youtube=confirm`);
  assert.equal(await back("owner", state), "/settings?youtube=expired", "used twice");
  const late = await start();
  await q("UPDATE youtube_connect_attempts SET expires_at = now() - interval '1 second'");
  assert.equal(await back("owner", late), "/settings?youtube=expired");
  assert.equal(google.exchanged.length, 1);
});

test("a refusal, a missing permission and an account without a channel each say so and keep nothing", { skip }, async () => {
  assert.equal((await toGoogleAndBack("owner", PAGE, { error: "access_denied" })).landed, `/settings/pages/${PAGE}?youtube=denied`);
  google.scope = SCOPES.split(" ")[0]!;
  assert.equal((await toGoogleAndBack()).landed, `/settings/pages/${PAGE}?youtube=permissions`);
  google.scope = SCOPES;
  google.refresh = null;
  assert.equal((await toGoogleAndBack()).landed, `/settings/pages/${PAGE}?youtube=permissions`);
  google.refresh = "refresh-token";
  google.channel = null;
  assert.equal((await toGoogleAndBack()).landed, `/settings/pages/${PAGE}?youtube=no-channel`);
  assert.deepEqual(google.revoked, ["refresh-token", "access only", "refresh-token"], "what Google handed over is given back");
  assert.deepEqual(await q("SELECT 1 FROM youtube_connect_attempts"), []);
});

test("only the super admin of the Page's own workspace gets anywhere", { skip }, async () => {
  await connect();
  const id = await movie();
  const at = `/api/pages/${PAGE}/youtube`;
  const calls: [string, string, object?][] = [
    ["GET", at], ["POST", `${at}/connect`], ["POST", `${at}/confirm`, { channelId: "UC1" }], ["DELETE", `${at}/pending`], ["DELETE", at],
    ["PUT", at, { channelId: "UC1", visibility: "public", madeForKids: false, syntheticMedia: false, autoSync: false }],
    ["GET", `/api/batches/${id}/youtube`], ["POST", `/api/batches/${id}/youtube/retry`], ["DELETE", `/api/batches/${id}/youtube`],
  ];
  for (const [method, url, body] of calls) {
    assert.equal((await call("helper", method, url, body)).status, 403, `helper ${method} ${url}`);
    assert.equal((await call("stranger", method, url, body)).status, 404, `stranger ${method} ${url}`);
    assert.equal((await call(null, method, url, body)).status, 401, `nobody ${method} ${url}`);
  }
  assert.equal((await call("owner", "GET", at)).body.channel.visibility, "private");
  assert.equal((await call(null, "GET", "/api/cron/youtube")).status, 401);
});

test("a channel belongs to one Page, and a Page to one channel", { skip }, async () => {
  await connect();
  for (const [who, page] of [["owner", PAGE2], ["stranger", THEIRS]] as const) {
    await toGoogleAndBack(who, page);
    const r = await call(who, "POST", `/api/pages/${page}/youtube/confirm`, { channelId: "UC1" });
    assert.equal(r.status, 409);
    assert.match(r.text, /already connected to another Page/);
    await call(who, "DELETE", `/api/pages/${page}/youtube/pending`);
  }
  assert.deepEqual(google.revoked, [], "giving that permission back would cut off the connected channel");
  google.channel = { id: "UC2", title: "Second" };
  await toGoogleAndBack();
  assert.match((await call("owner", "POST", `/api/pages/${PAGE}/youtube/confirm`, { channelId: "UC2" })).text, /already has another channel/);
  assert.equal((await call("owner", "GET", `/api/pages/${PAGE}/youtube`)).body.channel.id, "UC1");
});

test("two Pages keep their own channel, settings and uploads, and disconnecting one leaves the other", { skip }, async () => {
  const at = (page: string) => `/api/pages/${page}/youtube`;
  const see = async (page: string) => (await call("owner", "GET", at(page))).body;
  google.owners = { "token-1": { id: "UC1", title: "One" }, "token-2": { id: "UC2", title: "Two" } };
  // Both sign-ins at once, in two tabs, coming back in the other order.
  const start = async (page: string) => new URL((await call("owner", "POST", `${at(page)}/connect`, { agreed: true })).body.url).searchParams.get("state")!;
  const [first, second] = [await start(PAGE), await start(PAGE2)];
  for (const [state, token, page] of [[second, "token-2", PAGE2], [first, "token-1", PAGE]] as const) {
    google.refresh = token;
    assert.equal((await call("owner", "GET", `/api/youtube/callback?state=${state}&code=c`)).to, `/settings/pages/${page}?youtube=confirm`);
  }
  assert.deepEqual([(await see(PAGE)).pending.id, (await see(PAGE2)).pending.id], ["UC1", "UC2"]);
  assert.equal((await call("owner", "POST", `${at(PAGE)}/confirm`, { channelId: "UC2" })).status, 409, "the other Page's channel");
  await call("owner", "POST", `${at(PAGE)}/confirm`, { channelId: "UC1" });
  let two = await see(PAGE2);
  assert.deepEqual([two.channel, two.pending.id, two.others], [null, "UC2", ["Page"]], "connecting one Page leaves the other waiting");
  await call("owner", "POST", `${at(PAGE2)}/confirm`, { channelId: "UC2" });

  const s = { visibility: "public", madeForKids: false, syntheticMedia: true, autoSync: true, agreed: true };
  assert.equal((await call("owner", "PUT", at(PAGE), { channelId: "UC2", ...s })).status, 409);
  assert.equal((await call("owner", "PUT", at(PAGE), { channelId: "UC1", ...s })).status, 200);
  two = await see(PAGE2);
  assert.deepEqual([two.channel.id, two.channel.visibility, two.channel.madeForKids, two.channel.autoSync], ["UC2", "private", null, false]);

  const [a, b] = [await movie(), await movie({ page: PAGE2 })];
  assert.equal((await post(b, ask())).status, 409, "a movie can't go to another Page's channel");
  await post(a, ask({ title: "For one" }));
  await post(b, ask({ title: "For two", channelId: "UC2" }));
  await cron();
  assert.deepEqual(sessions.map((x) => [x.meta.snippet.title, x.by]).sort(), [["For one", "token-1"], ["For two", "token-2"]]);

  const waiting = await movie({ page: PAGE2 });
  await post(waiting, ask({ channelId: "UC2" }));
  const gone = await call("owner", "DELETE", at(PAGE));
  assert.deepEqual([gone.body.channel, google.revoked], [null, ["token-1"]]);
  await cron();
  two = await see(PAGE2);
  assert.deepEqual([two.channel.id, two.channel.needsReconnect, two.others], ["UC2", false, []]);
  assert.equal(sessions[2]!.by, "token-2");
  assert.equal(await copy(a), null);
  assert.ok(await copy(b));
});

test("disconnecting names the other Pages, and one cut off with it says so after the next round", { skip }, async () => {
  google.owners = { "token-1": { id: "UC1", title: "One" }, "token-2": { id: "UC2", title: "Two" } };
  google.refresh = "token-1";
  await connect();
  google.refresh = "token-2";
  google.channel = { id: "UC2", title: "Two" };
  await connect("owner", PAGE2);
  assert.deepEqual((await call("owner", "GET", `/api/pages/${PAGE}/youtube`)).body.others, ["Page"]);
  await call("owner", "DELETE", `/api/pages/${PAGE}/youtube`);
  google.dead = ["token-1", "token-2"]; // both channels were under one Google account
  await cron();
  const two = (await call("owner", "GET", `/api/pages/${PAGE2}/youtube`)).body.channel;
  assert.deepEqual([two.id, two.needsReconnect], ["UC2", true]);
});

// ---- Consent ----
test("automatic sync needs both answers and an express yes, and what was agreed is kept", { skip }, async () => {
  await connect();
  const put = (o: object) => call("owner", "PUT", `/api/pages/${PAGE}/youtube`, { channelId: "UC1", visibility: "public", madeForKids: false, syntheticMedia: true, autoSync: true, ...o });
  assert.equal((await put({})).status, 400, "no yes");
  assert.equal((await put({ agreed: true, madeForKids: null })).status, 400, "an answer is missing");
  assert.equal((await put({ agreed: true, channelId: "UC9" })).status, 409, "a yes for another channel");
  assert.equal((await put({ agreed: true })).body.channel.autoSync, true);
  const kept = (await one<{ auto_consent: Record<string, unknown> }>("SELECT auto_consent FROM youtube_channels"))!.auto_consent;
  assert.deepEqual({ ...kept, at: typeof kept.at }, { by: OWNER, at: "string", channelId: "UC1", visibility: "public", madeForKids: false, syntheticMedia: true });
  assert.equal((await put({ autoSync: false })).body.channel.autoSync, false);
  assert.equal((await one<{ auto_consent: unknown }>("SELECT auto_consent FROM youtube_channels"))!.auto_consent, null);
});

test("a video goes to YouTube only with the details confirmed for that very post, automatic sync or not", { skip }, async () => {
  await connect();
  await call("owner", "PUT", `/api/pages/${PAGE}/youtube`, { channelId: "UC1", visibility: "public", madeForKids: false, syntheticMedia: true, autoSync: true, agreed: true });
  const [confirmed, scheduled, declined, unsaid, byAi] = [await movie(), await movie(), await movie(), await movie(), await movie()];
  assert.equal((await post(confirmed, ask({ title: "Seen", description: "Read", visibility: "unlisted" }))).status, 200);
  assert.equal((await post(scheduled, ask({ title: "Later" }), inHours(5))).status, 200);
  assert.equal((await post(declined, null)).status, 200);
  assert.equal((await post(unsaid)).status, 200, "a tab from before this version doesn't mention YouTube");
  await inWorkspace(FIRST_WORKSPACE, () => publish(byAi, null)); // as aiApps/perform.ts calls it
  assert.equal(facebook.posts.length, 5, "Facebook gets them all");
  // The yes was given at scheduling time: later changes in Settings don't touch it, and nothing is asked or added later.
  await call("owner", "PUT", `/api/pages/${PAGE}/youtube`, { channelId: "UC1", visibility: "private", madeForKids: true, syntheticMedia: false, autoSync: false });
  for (const id of [declined, unsaid, byAi]) assert.equal(await copy(id), null);
  const kept = await q("SELECT batch_id, approved_by FROM youtube_uploads ORDER BY title");
  assert.deepEqual(kept, [{ batch_id: scheduled, approved_by: OWNER }, { batch_id: confirmed, approved_by: OWNER }]);
  await cron();
  assert.deepEqual(sessions.map((x) => x.meta.snippet).sort((x, y) => x.title.localeCompare(y.title)), [{ title: "Later", description: "Hello" }, { title: "Seen", description: "Read" }]);
  const later = sessions.find((x) => x.meta.snippet.title === "Later")!.meta.status;
  assert.deepEqual([later.privacyStatus, typeof later.publishAt, later.selfDeclaredMadeForKids, later.containsSyntheticMedia], ["private", "string", false, true]);
  assert.equal(sessions.find((x) => x.meta.snippet.title === "Seen")!.meta.status.privacyStatus, "unlisted", "as confirmed, not as in Settings");
});

test("a copy needs every answer and text YouTube accepts, before anything goes to Facebook", { skip }, async () => {
  await connect();
  const id = await movie();
  const { madeForKids: _, ...unanswered } = ask();
  for (const bad of [unanswered, ask({ syntheticMedia: null }), ask({ title: "" }), ask({ title: "x".repeat(101) }), ask({ title: "<b>" }), ask({ description: "é".repeat(2501) }), ask({ visibility: "secret" }), ask({ tags: ["<b>"] }), ask({ tags: ["x".repeat(101)] }), ask({ tags: Array.from({ length: 6 }, (_, i) => `${i}${"x".repeat(89)}`) })]) assert.equal((await post(id, bad)).status, 400, JSON.stringify(bad).slice(0, 90));
  assert.equal((await post(id, ask({ channelId: "UC9" }))).status, 409);
  (config.youtube as { on: boolean }).on = false;
  assert.equal((await post(id, ask())).status, 409);
  assert.deepEqual(facebook.posts, []);
  assert.equal((await one<{ status: string }>("SELECT status FROM batches WHERE id = $1", [id]))!.status, "new");
});

// ---- Sending ----
test("a post goes to Facebook first, then to YouTube in parts, and the file goes once YouTube is done", { skip }, async () => {
  await connect();
  const id = await movie({ thumb: "image/jpeg" });
  facebook.onFinish = () => assert.equal(sessions.length, 0);
  const r = await post(id, ask());
  assert.equal(r.body.batch.status, "published", r.text);
  assert.equal((await copy(id)).status, "waiting");
  assert.ok(stored(id), "kept for YouTube");
  assert.equal(await releasePostedVideos(), 0, "the daily clean-up leaves it alone");
  await cron();
  assert.equal((await copy(id)).status, "processing");
  assert.equal(sessions[0]!.received, VIDEO.length);
  assert.ok(stored(id));
  await cron();
  const c = await copy(id);
  assert.deepEqual([c.status, c.url, c.note, c.channel], ["done", "https://www.youtube.com/watch?v=vid0", null, "Twin"]);
  assert.deepEqual(google.thumbnails, ["vid0"]);
  assert.ok(!stored(id), "the stored video is deleted");
  assert.ok(files.has(`batches/${id}/t`), "the thumbnail stays");
  await cron();
  assert.equal(sessions.length, 1);
});

test("nothing goes to YouTube when Facebook refuses, and a second try sends the newer details once", { skip }, async () => {
  await connect();
  const id = await movie();
  facebook.fail = true;
  assert.equal((await post(id, ask())).body.batch.status, "failed");
  await cron();
  assert.equal(sessions.length, 0);
  facebook.fail = false;
  await post(id, ask({ title: "Second try" }));
  await cron();
  assert.deepEqual(sessions.map((s) => s.meta.snippet.title), ["Second try"]);
  const other = await movie();
  facebook.fail = true;
  await post(other, ask());
  facebook.fail = false;
  await post(other, null);
  assert.equal(await copy(other), null, "changed their mind");
});

test("a round that is cut off goes on where YouTube stopped", { skip }, async () => {
  await connect();
  const id = await movie();
  await post(id, ask());
  google.onPart = (_s, from) => {
    if (from === PART) throw new Error("connection lost");
  };
  await cron();
  assert.deepEqual([(await copy(id)).status, sessions[0]!.received], ["uploading", PART]);
  google.onPart = null;
  await cron();
  assert.deepEqual([(await copy(id)).status, sessions.length], ["processing", 1]);
});

test("a lost last answer never makes a second video", { skip }, async () => {
  await connect();
  const id = await movie();
  await post(id, ask());
  google.onPart = (s) => void (google.loseAnswer = s.total - s.received <= PART);
  await cron();
  assert.equal((await copy(id)).status, "uploading");
  google.loseAnswer = false;
  await cron();
  assert.deepEqual([(await copy(id)).url, sessions.length], ["https://www.youtube.com/watch?v=vid0", 1]);

  // The same, but YouTube has forgotten the upload by the time it is asked: the person decides, not the app.
  const two = await movie();
  await post(two, ask());
  await cron();
  sessions[1]!.gone = true;
  google.loseAnswer = false;
  google.onPart = null;
  await cron();
  const c = await copy(two);
  assert.equal(c.status, "failed");
  assert.match(c.error, /Look in YouTube Studio before trying again/);
  await cron();
  assert.equal(sessions.length, 2);
});

test("a part that always fails is given up after ten tries, not sent for days", { skip }, async () => {
  await connect();
  const id = await movie();
  await post(id, ask());
  let sent = 0;
  google.onPart = (_s, from) => {
    if (from === PART) {
      sent++;
      throw new Error("connection lost");
    }
  };
  for (let i = 0; i < 14; i++) await cron();
  assert.equal((await copy(id)).status, "failed");
  assert.equal(sent, 10);
});

test("an end YouTube never confirms can't be stopped, and is never called unsent", { skip }, async () => {
  await connect();
  const id = await movie();
  await post(id, ask());
  google.onPart = (s) => void (google.loseAnswer = s.total - s.received <= PART);
  await cron();
  assert.equal((await copy(id)).canStop, false);
  assert.equal((await call("owner", "DELETE", `/api/batches/${id}/youtube`)).status, 409);
  await q("UPDATE youtube_uploads SET keep_until = now() - interval '1 second', next_try_at = now() + interval '1 day'");
  await cron();
  assert.match((await copy(id)).error, /may be there/);
  assert.ok(!stored(id));
});

test("an upload address that ran out before the end starts over", { skip }, async () => {
  await connect();
  const id = await movie();
  await post(id, ask());
  google.onPart = (s, from) => (from === PART ? ((s.gone = true), new Response(null, { status: 404 })) : undefined);
  await cron();
  google.onPart = null;
  await cron();
  assert.deepEqual([(await copy(id)).status, sessions.length, sessions[1]!.received], ["processing", 2, VIDEO.length]);
});

test("two rounds at once send one video", { skip }, async () => {
  await connect();
  const id = await movie();
  await post(id, ask());
  await Promise.all([cron(), cron(), cron()]);
  assert.equal(sessions.length, 1);
});

test("a scheduled movie goes up privately with the same time; only a public one gets a time", { skip }, async () => {
  await connect();
  const time = inHours(5);
  const ids = [await movie(), await movie(), await movie()];
  await post(ids[0]!, ask({ title: "public" }), time);
  await post(ids[1]!, ask({ title: "unlisted", visibility: "unlisted" }), time);
  await post(ids[2]!, ask({ title: "late" }), time);
  await q("UPDATE youtube_uploads SET publish_at = now() - interval '1 minute' WHERE batch_id = $1", [ids[2]]);
  await cron();
  const by = Object.fromEntries(sessions.map((s) => [s.meta.snippet.title, s.meta.status]));
  assert.deepEqual([by.public!.privacyStatus, by.public!.publishAt], ["private", time]);
  assert.deepEqual([by.unlisted!.privacyStatus, by.unlisted!.publishAt], ["unlisted", undefined]);
  assert.deepEqual([by.late!.privacyStatus, by.late!.publishAt], ["public", undefined], "the time passed while it waited");
  assert.equal((await one<{ status: string }>("SELECT status FROM batches WHERE id = $1", [ids[0]]))!.status, "scheduled");
});

test("a post taken off Facebook before its turn isn't sent", { skip }, async () => {
  await connect();
  const id = await movie();
  await post(id, ask());
  await q("UPDATE batches SET status = 'removed' WHERE id = $1", [id]);
  await cron();
  assert.equal((await copy(id)).status, "refused");
  assert.equal(sessions.length, 0);
  assert.ok(!stored(id));
});

// ---- Limits ----
test("each workspace has its share of the day, and the rest waits for tomorrow", { skip }, async () => {
  await connect();
  const day = "(now() AT TIME ZONE 'America/Los_Angeles')::date";
  await q(`INSERT INTO youtube_daily_use VALUES (${day}, $1, $2)`, [FIRST_WORKSPACE, WORKSPACE_UPLOADS_PER_DAY - 1]);
  const ids = [await movie(), await movie()];
  for (const id of ids) await post(id, ask());
  await cron();
  assert.equal(sessions.length, 1);
  const waits = (await Promise.all(ids.map(copy))).find((c) => c.status === "queued");
  assert.match(waits.note, /tomorrow/);
  const next = (await one<{ h: number }>("SELECT extract(epoch FROM next_try_at - now()) / 3600 AS h FROM youtube_uploads WHERE status = 'queued'"))!.h;
  assert.ok(next > 0 && next < 25.2, String(next));

  await q("DELETE FROM youtube_uploads");
  await q("UPDATE youtube_daily_use SET uploads = 0");
  await q(`INSERT INTO youtube_daily_use VALUES (${day}, $1, $2)`, [OTHER_WORKSPACE, APP_UPLOADS_PER_DAY]);
  const id = await movie();
  await post(id, ask());
  await cron();
  assert.match((await copy(id)).note, /in this app/);
  assert.equal(sessions.length, 1);
});

test("YouTube's own limit waits a day, a passing fault is tried again without using the share, a refusal ends it", { skip }, async () => {
  await connect();
  const id = await movie();
  await post(id, ask());
  google.openError = { status: 503, reason: "backendError" };
  await cron();
  assert.equal((await copy(id)).status, "waiting");
  assert.equal((await one<{ uploads: number }>("SELECT uploads FROM youtube_daily_use"))!.uploads, 0);
  google.openError = { status: 403, reason: "quotaExceeded" };
  await cron();
  assert.match((await copy(id)).note, /tomorrow/);
  await q("UPDATE youtube_uploads SET next_try_at = now()");
  google.openError = { status: 400, reason: "invalidTitle" };
  await cron();
  assert.equal((await copy(id)).status, "failed");
  assert.equal((await one<{ status: string }>("SELECT status FROM batches WHERE id = $1", [id]))!.status, "published", "Facebook's post is untouched");
  assert.ok(stored(id));
  google.openError = null;
  assert.equal((await call("owner", "POST", `/api/batches/${id}/youtube/retry`)).body.copy.status, "queued");
  await cron();
  assert.equal((await copy(id)).status, "processing");
  assert.equal((await call("owner", "POST", `/api/batches/${id}/youtube/retry`)).status, 409, "only after a failure");
});

test("a rejected video is final, and thumbnail problems are only noted", { skip }, async () => {
  await connect();
  const [bad, webp, unverified] = [await movie(), await movie({ thumb: "image/webp" }), await movie({ thumb: "image/png" })];
  await post(bad, ask());
  await cron();
  google.state = { uploadStatus: "rejected", rejectionReason: "length" };
  await cron();
  const c = await copy(bad);
  assert.equal(c.status, "refused");
  assert.match(c.error, /15 minutes/);
  assert.ok(!stored(bad));
  google.state = { uploadStatus: "processed" };
  google.thumbnailStatus = 403;
  for (const id of [webp, unverified]) await post(id, ask());
  await cron();
  await cron();
  assert.match((await copy(webp)).note, /only JPG and PNG/);
  assert.match((await copy(unverified)).note, /phone number/);
  assert.equal((await copy(unverified)).status, "done");
});

// ---- Keeping and deleting ----
test("the stored video is kept 7 days at most, also while YouTube is switched off", { skip }, async () => {
  await connect();
  const id = await movie();
  await post(id, ask());
  (config.youtube as { on: boolean }).on = false;
  await cron();
  assert.equal(sessions.length, 0, "the switch stops sending");
  assert.ok(stored(id));
  await q("UPDATE youtube_uploads SET keep_until = now() - interval '1 second'");
  await cron();
  assert.ok(!stored(id));
  assert.match((await copy(id)).error, /within 7 days/);
  assert.equal((await call("owner", "POST", `/api/batches/${id}/youtube/retry`)).status, 503);
});

test("a movie without a YouTube copy is released as before", { skip }, async () => {
  const id = await movie();
  await post(id);
  assert.ok(!stored(id));
});

test("stopping a copy mid-way leaves no video and frees the file", { skip }, async () => {
  await connect();
  const id = await movie();
  await post(id, ask());
  let stopped = 0;
  google.onPart = (_s, from) => {
    if (from === 0 && !stopped++) void call("owner", "DELETE", `/api/batches/${id}/youtube`).then((r) => (stopped = r.status));
  };
  const realRead = files.get(`batches/${id}/v.mp4`)!;
  await cron();
  await new Promise((r) => setTimeout(r, 200));
  // Either it was stopped in time, or it had already arrived and the person is told so.
  const c = await copy(id);
  if (stopped === 200) {
    assert.equal(c.status, "cancelled");
    assert.equal(sessions[0]!.videoId, null);
    assert.ok(!stored(id));
  } else assert.equal(stopped, 409);
  assert.ok(realRead);

  // Before it starts.
  const two = await movie();
  await post(two, ask());
  assert.equal((await call("owner", "DELETE", `/api/batches/${two}/youtube`)).body.copy.status, "cancelled");
  assert.ok(!stored(two));
  const n = sessions.length;
  await cron();
  assert.equal(sessions.length, n);
});

test("disconnecting tells Google, deletes all that was stored, stops a running upload and frees its file", { skip }, async () => {
  await connect();
  const [done, half] = [await movie(), await movie()];
  await post(done, ask());
  await cron();
  await cron();
  await post(half, ask());
  let gone: Promise<unknown> | null = null;
  google.onPart = (_s, from) => {
    if (from === 0) gone = q("DELETE FROM youtube_channels"); // as disconnecting does, in the middle of a part
    else throw new Error("sent after disconnecting");
  };
  await cron();
  await gone;
  google.onPart = null;
  assert.equal(sessions[1]!.videoId, null);
  assert.equal(await releasePostedVideos(), 0, "already freed when the round stopped");
  assert.ok(!stored(half));

  await connect();
  const last = await movie();
  await post(last, ask());
  const r = await call("owner", "DELETE", `/api/pages/${PAGE}/youtube`);
  assert.deepEqual([r.status, r.body.channel, r.body.toldGoogle], [200, null, true]);
  assert.deepEqual(google.revoked, ["refresh-token"]);
  for (const t of ["youtube_channels", "youtube_uploads", "youtube_connect_attempts"]) assert.deepEqual(await q(`SELECT 1 FROM ${t}`), [], t);
  assert.ok(!stored(last), "its file goes at once");
  assert.equal((await call("owner", "DELETE", `/api/pages/${PAGE}/youtube`)).status, 404);
});

test("access withdrawn at Google: uploads wait, reconnecting the same channel resumes them, and after a week it is all deleted", { skip }, async () => {
  await connect();
  await call("owner", "PUT", `/api/pages/${PAGE}/youtube`, { channelId: "UC1", visibility: "public", madeForKids: false, syntheticMedia: true, autoSync: true, agreed: true });
  const id = await movie();
  await post(id, ask());
  google.lost = true;
  await cron();
  assert.equal((await call("owner", "GET", `/api/pages/${PAGE}/youtube`)).body.channel.needsReconnect, true);
  assert.equal((await one<{ t: string | null }>("SELECT refresh_token_enc AS t FROM youtube_channels"))!.t, null, "the dead token isn't kept");
  const meanwhile = await movie();
  await post(meanwhile);
  assert.equal(await copy(meanwhile), null, "automatic sync pauses");
  assert.equal((await copy(id)).hold, "reconnect", "the movie says why it waits");
  google.lost = false;
  await connect();
  assert.equal((await copy(id)).hold, null);
  assert.equal((await call("owner", "GET", `/api/pages/${PAGE}/youtube`)).body.channel.autoSync, true);
  await cron();
  assert.equal((await copy(id)).status, "processing");

  google.lost = true;
  await q("UPDATE youtube_channels SET tried_at = now() - interval '1 day'");
  await cron(); // the daily check notices
  await q("UPDATE youtube_channels SET lost_at = now() - interval '8 days'");
  await cron();
  assert.deepEqual(await q("SELECT 1 FROM youtube_channels"), []);
  assert.deepEqual(await q("SELECT 1 FROM youtube_uploads"), []);
});

test("channel details are refreshed daily, and deleted when they couldn't be confirmed for 29 days", { skip }, async () => {
  await connect();
  google.channel = { id: "UC1", title: "Renamed" };
  await cron();
  assert.equal((await call("owner", "GET", `/api/pages/${PAGE}/youtube`)).body.channel.title, "Twin", "not before a day has passed");
  await q("UPDATE youtube_channels SET tried_at = now() - interval '1 day'");
  await cron();
  assert.equal((await call("owner", "GET", `/api/pages/${PAGE}/youtube`)).body.channel.title, "Renamed");
  // The subscriber count in the Pages list is the daily check's; a channel that hides it gives none.
  const subscribers = async () => (await call("owner", "GET", "/api/pages")).body.find((p: { id: string }) => p.id === PAGE).youtube.subscribers;
  google.channel = { id: "UC1", title: "Renamed", subscribers: "13000" };
  assert.equal(await subscribers(), 12400, "opening the list asks Google nothing");
  await q("UPDATE youtube_channels SET tried_at = now() - interval '1 day'");
  await cron();
  assert.equal(await subscribers(), 13000);
  google.channel = { id: "UC1", title: "Renamed", hidesCount: true };
  await q("UPDATE youtube_channels SET tried_at = now() - interval '1 day'");
  await cron();
  assert.equal(await subscribers(), null);
  await q("UPDATE youtube_channels SET checked_at = now() - interval '30 days'");
  await cron();
  assert.deepEqual(await q("SELECT 1 FROM youtube_channels"), []);
});

test("a sign-in nobody confirmed is forgotten and its permission given back", { skip }, async () => {
  await toGoogleAndBack();
  await q("UPDATE youtube_connect_attempts SET expires_at = now() - interval '1 second'");
  assert.equal((await call("owner", "GET", `/api/pages/${PAGE}/youtube`)).body.pending, null);
  await cron();
  assert.deepEqual(await q("SELECT 1 FROM youtube_connect_attempts"), []);
  assert.deepEqual(google.revoked, ["refresh-token"]);
});

test("switched off, nothing connects or posts there, but disconnecting works", { skip }, async () => {
  await connect();
  (config.youtube as { on: boolean }).on = false;
  assert.equal((await call("owner", "GET", "/api/me")).body.app.youtube, false);
  assert.equal((await call("owner", "POST", `/api/pages/${PAGE2}/youtube/connect`, { agreed: true })).status, 503);
  assert.equal((await call("owner", "DELETE", `/api/pages/${PAGE}/youtube`)).status, 200);
  assert.deepEqual(google.revoked, ["refresh-token"]);
});

// ---- Who may use it ----
test("YouTube is open only to the workspaces named, and to nobody by default", { skip }, async () => {
  assert.deepEqual(CONFIGURED, ["aaaaaaaa-0000-4000-8000-00000000ffff"], "a mistyped id is ignored, never read as everyone");
  const shows = async (who: string, page: string) => [(await call(who, "GET", "/api/me")).body.app.youtube, (await call(who, "GET", `/api/pages/${page}/youtube`)).body.on, (await call(who, "POST", `/api/pages/${page}/youtube/connect`, { agreed: true })).status];
  const only = (w: string[] | "all") => Object.assign(config.youtube, { workspaces: w });
  only([]);
  assert.deepEqual([await shows("owner", PAGE), await shows("stranger", THEIRS)], [[false, false, 503], [false, false, 503]]);
  only([FIRST_WORKSPACE]);
  assert.deepEqual([await shows("owner", PAGE), await shows("stranger", THEIRS)], [[true, true, 200], [false, false, 503]]);
  assert.equal((await call("helper", "POST", `/api/pages/${PAGE}/youtube/connect`, { agreed: true })).status, 403, "still the super admin only");
  only("all");
  assert.deepEqual([await shows("owner", PAGE), await shows("stranger", THEIRS)], [[true, true, 200], [true, true, 200]]);
});

test("a workspace taken off the list stops at every step, sends nothing more, and can still disconnect", { skip }, async () => {
  const close = () => Object.assign(config.youtube, { workspaces: [OTHER_WORKSPACE] });
  const open = () => Object.assign(config.youtube, { workspaces: [FIRST_WORKSPACE, OTHER_WORKSPACE] });
  const { body } = await call("owner", "POST", `/api/pages/${PAGE}/youtube/connect`, { agreed: true });
  close();
  assert.match((await call("owner", "GET", `/api/youtube/callback?code=c&state=${new URL(body.url).searchParams.get("state")}`)).to!, /youtube=failed/);
  assert.equal(google.exchanged.length, 0, "Google's code isn't even used");
  open();
  await toGoogleAndBack();
  close();
  assert.equal((await call("owner", "POST", `/api/pages/${PAGE}/youtube/confirm`, { channelId: "UC1" })).status, 503);
  open();
  await connect();
  const [waiting, later] = [await movie(), await movie()];
  await post(waiting, ask());
  close();
  assert.equal((await post(later, ask())).status, 409);
  assert.equal((await call("owner", "PUT", `/api/pages/${PAGE}/youtube`, { channelId: "UC1", visibility: "public", madeForKids: false, syntheticMedia: true, autoSync: true, agreed: true })).status, 503);
  await cron();
  assert.equal(sessions.length, 0);
  assert.equal((await copy(waiting)).hold, "off");
  open();
  await cron();
  assert.equal(sessions.length, 1, "goes on once it is back on the list");
  close();
  assert.equal((await call("owner", "DELETE", `/api/pages/${PAGE}/youtube`)).status, 200);
  assert.deepEqual([await q("SELECT 1 FROM youtube_channels"), google.revoked.at(-1)], [[], "refresh-token"]);
});

test("connecting needs a yes to the terms and the privacy policy, which the screen links to", { skip }, async () => {
  for (const body of [undefined, {}, { agreed: false }]) assert.equal((await call("owner", "POST", `/api/pages/${PAGE}/youtube/connect`, body)).status, 400);
  assert.deepEqual(await q("SELECT 1 FROM youtube_connect_attempts"), []);
  assert.deepEqual((await call("owner", "GET", `/api/pages/${PAGE}/youtube`)).body.policies, { privacy: "https://policies.test/privacy", terms: "https://policies.test/terms" });
});

// ---- Removing one for somebody who asked by email ----
test("the operator's removal looks first, tells Google before deleting, and touches only that channel", { skip }, async () => {
  await connect();
  google.channel = { id: "UC2", title: "Theirs" };
  google.refresh = "their-token";
  await connect("stranger", THEIRS);
  const id = await movie();
  await post(id, ask());
  const left = async () => (await q<{ channel_id: string }>("SELECT channel_id FROM youtube_channels ORDER BY channel_id")).map((c) => c.channel_id);

  assert.match((await removeChannel("UC-none", true)).say, /Nothing is stored/);
  const look = await removeChannel("UC1", false);
  assert.match(look.say, /Found Twin \(UC1\), connected to Page in .+, with 1 upload record\. Nothing was changed\./);
  assert.ok(!look.say.includes("refresh-token"));

  google.busy = true;
  assert.match((await removeChannel("UC1", true)).say, /Google didn't confirm.*Nothing was deleted/);
  google.busy = false;
  const [{ refresh_token_enc: real }] = (await q("SELECT refresh_token_enc FROM youtube_channels WHERE channel_id = 'UC1'")) as [{ refresh_token_enc: string }];
  await q("UPDATE youtube_channels SET refresh_token_enc = 'v1.unreadable' WHERE channel_id = 'UC1'");
  assert.match((await removeChannel("UC1", true)).say, /can't read the stored permission/);
  await q("UPDATE youtube_channels SET refresh_token_enc = $1 WHERE channel_id = 'UC1'", [real]);
  await q("UPDATE schema_version SET version = version - 1");
  assert.match((await removeChannel("UC1", true)).say, /Use the code that is live/);
  await q("UPDATE schema_version SET version = version + 1");
  assert.deepEqual([await left(), google.revoked, stored(id)], [["UC1", "UC2"], [], true], "nothing changed so far");

  const done = await removeChannel("UC1", true);
  assert.ok(done.removed && /Removed Twin/.test(done.say), done.say);
  assert.ok(google.revoked.length && google.revoked.every((t) => t === "refresh-token"));
  assert.deepEqual([await left(), await q("SELECT 1 FROM youtube_uploads"), stored(id)], [["UC2"], [], false]);
  assert.match((await removeChannel("UC1", true)).say, /Nothing is stored/);
});

// ---- Later, for a video already on Facebook ----
const later = (video: string, path = "", page = PAGE) => `/api/pages/${page}/videos/${video}/youtube${path}`;
let numbers = 5000;
/** A movie posted to Facebook only; the stand-in Facebook gives every one the same id, so each gets its own. */
async function posted() {
  const id = await movie();
  assert.equal((await post(id, null)).body.batch.status, "published");
  const video = String(++numbers);
  await q("UPDATE batches SET fb_video_id = $2 WHERE id = $1", [id, video]);
  return { id, video };
}
const send = (video: string, o: object = {}, who = "owner") => call(who, "POST", later(video), { ...ask(o), source: "facebook", ...o });
const state = async (video: string) => (await call("owner", "GET", later(video))).body;

test("a movie posted to Facebook only keeps its original 7 days, where a channel is connected, and can go to YouTube in that time", { skip }, async () => {
  await connect();
  const { id, video } = await posted();
  assert.ok(stored(id));
  assert.equal(await releasePostedVideos(), 0);
  const s = await state(video);
  assert.deepEqual([s.copy, s.canSend, s.original.bytes, s.channel], [null, true, VIDEO.length, { title: "Twin", needsReconnect: false }]);
  assert.ok(Math.abs(Date.parse(s.original.until) - Date.now() - 7 * 86400_000) < 60_000);
  await cron();
  assert.equal(sessions.length, 0, "nothing goes by itself");

  const r = await send(video, { source: "stored" });
  assert.deepEqual([r.status, r.body.copy.status, r.body.canSend], [200, "queued", false], r.text);
  assert.equal((await send(video, { source: "stored" })).status, 409, "once only");
  await cron();
  await cron();
  assert.deepEqual([sessions.length, sessions[0]!.received, sessions[0]!.notify], [1, VIDEO.length, "false"], "the original, without telling subscribers");
  assert.equal(facebook.reads, 0);
  assert.equal((await copy(id)).status, "done", "the movie's page shows the same copy");
  assert.ok(!stored(id));
  assert.equal((await send(video)).status, 409);
  const list = (await call("owner", "GET", `/api/pages/${PAGE}/youtube/copies`)).body;
  assert.deepEqual([list.canSend, list.copies[video].status, list.copies[video].url], [true, "done", "https://www.youtube.com/watch?v=vid0"]);
});

test("the ring's list: what is on its way or just ended, for super admins of that workspace only", { skip }, async () => {
  await connect();
  const list = async () => (await call("owner", "GET", "/api/youtube/uploads")).body.uploads;
  assert.deepEqual(await list(), []);
  await send("4001");
  const [u] = await list();
  assert.deepEqual([u.title, u.status, u.progress, u.pageId, u.videoId, u.batchId], [ask().title, "queued", null, PAGE, "4001", null]);
  assert.ok(u.bytes > 0);
  await q("UPDATE youtube_uploads SET status = 'uploading', bytes_total = 200, bytes_sent = 84");
  assert.deepEqual((await list()).map((x: { progress: number }) => x.progress), [0.42]);
  assert.equal((await call("helper", "GET", "/api/youtube/uploads")).status, 403);
  assert.deepEqual((await call("stranger", "GET", "/api/youtube/uploads")).body.uploads, []);
  // Nothing to watch: it waits for tomorrow, for a new connection, or YouTube is off here.
  await q("UPDATE youtube_uploads SET note = 'It goes up tomorrow.'");
  assert.deepEqual(await list(), []);
  await q("UPDATE youtube_uploads SET note = NULL, workspace_id = $1", [OTHER_WORKSPACE]);
  assert.deepEqual(await list(), []);
  await q("UPDATE youtube_uploads SET workspace_id = (SELECT workspace_id FROM youtube_channels LIMIT 1), status = 'done', youtube_id = 'abc'");
  assert.deepEqual((await list()).map((x: { url: string }) => x.url), ["https://www.youtube.com/watch?v=abc"]);
  await q("UPDATE youtube_uploads SET updated_at = now() - interval '16 minutes'");
  assert.deepEqual(await list(), []);
  await q("UPDATE youtube_uploads SET updated_at = now()");
  Object.assign(config.youtube, { workspaces: [OTHER_WORKSPACE] });
  assert.deepEqual(await list(), []);
});

test("a video sent later can have a time: it goes up as private at once, and YouTube turns it public then", { skip }, async () => {
  await connect();
  const { video } = await posted();
  const at = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();
  for (const [when, why] of [[at(5), /at least 11 minutes/], [at(30 * 24 * 60), /next 29 days/]] as const) {
    const no = await send(video, { source: "stored", publishAt: when });
    assert.deepEqual([no.status, why.test(no.body.error)], [400, true], no.text);
  }
  assert.equal((await send(video, { source: "stored", publishAt: "tomorrow" })).status, 400);
  const when = at(60);
  // Asked as unlisted, but a time means public: that is the only thing YouTube schedules.
  const r = await send(video, { source: "stored", visibility: "unlisted", publishAt: when });
  assert.deepEqual([r.status, r.body.copy.status, r.body.copy.publishAt, r.body.copy.visibility], [200, "queued", when, "public"], r.text);
  await cron();
  await cron();
  const { status } = sessions[0]!.meta;
  assert.deepEqual([sessions.length, status.privacyStatus, status.publishAt, sessions[0]!.notify], [1, "private", when, "false"]);
  // Without a time it is as before: what was asked, at once.
  const now = await posted();
  await send(now.video, { source: "stored", visibility: "unlisted" });
  await cron();
  await cron();
  assert.deepEqual([sessions[1]!.meta.status.privacyStatus, sessions[1]!.meta.status.publishAt], ["unlisted", undefined]);
});

test("a new thumbnail goes to the finished YouTube copy only, and a refusal says why", { skip }, async () => {
  await connect();
  const put = (who = "owner", video = "4001", jpeg = "/9j/4AAQ") => call(who, "POST", `/api/pages/${PAGE}/videos/${video}/youtube/thumbnail`, { jpeg });
  assert.equal((await put()).status, 409); // not on YouTube
  await send("4001");
  assert.match((await put()).body.error, /isn't on YouTube yet/); // still going up
  assert.deepEqual(google.thumbnails, []);
  await q("UPDATE youtube_uploads SET status = 'done', youtube_id = 'abc', note = 'YouTube picked a frame instead.'");
  assert.equal((await put("helper")).status, 403);
  assert.equal((await put("stranger")).status, 404);
  assert.equal((await put("owner", "4002")).status, 409);
  assert.equal((await put("owner", "4001", "iVBORw0KGgo=")).status, 400); // a PNG
  assert.deepEqual(google.thumbnails, []);
  assert.equal((await put()).status, 200);
  assert.deepEqual(google.thumbnails, ["abc"]);
  assert.equal((await one<{ note: string | null }>("SELECT note FROM youtube_uploads"))!.note, null);
  for (const [status, why] of [[403, /phone verified/], [429, /no more thumbnails/], [404, /no longer on YouTube/], [500, /didn't answer/]] as const) {
    google.thumbnailStatus = status;
    assert.match((await put()).body.error, why);
  }
  google.thumbnailStatus = 200;
  const copies = async () => (await call("owner", "GET", `/api/pages/${PAGE}/youtube/copies`)).body;
  assert.equal((await copies()).reconnect, false);
  google.lost = true;
  assert.match((await put()).body.error, /is disconnected/);
  assert.equal((await copies()).reconnect, true);
  Object.assign(config.youtube, { on: false });
  assert.equal((await put()).status, 503);
  assert.equal((await copies()).reconnect, false);
});

test("an original nobody sent goes after 7 days, and at once when the channel is disconnected or YouTube is closed", { skip }, async () => {
  await connect();
  const [old, closed, cut] = [await posted(), await posted(), await posted()];
  await q("UPDATE batches SET submitted_at = now() - interval '7 days 1 minute' WHERE id = $1", [old.id]);
  assert.equal(await releasePostedVideos(), 1);
  assert.ok(!stored(old.id) && stored(closed.id));
  assert.equal((await send(old.video, { source: "stored" })).status, 409);
  await call("owner", "DELETE", `/api/pages/${PAGE}/youtube`);
  assert.ok(!stored(closed.id) && !stored(cut.id));
  await connect();
  const last = await posted();
  Object.assign(config.youtube, { workspaces: [OTHER_WORKSPACE] });
  assert.equal(await releasePostedVideos(), 1);
  assert.ok(!stored(last.id));
});

test("an older video goes up from Facebook's copy, in rounds, whether or not it was posted here", { skip }, async () => {
  await connect();
  assert.equal((await call("owner", "GET", later("4001", "/facebook-file"))).body.file.bytes, facebook.file!.length);
  assert.equal((await send("4001")).status, 200);
  let cut = 0;
  google.onPart = (_s, from) => {
    if (from > 0 && !cut++) throw new Error("connection lost");
  };
  await cron();
  assert.equal((await state("4001")).copy.status, "uploading");
  await cron();
  await cron();
  assert.deepEqual([sessions.length, sessions[0]!.received, (await state("4001")).copy.status], [1, facebook.file!.length, "done"]);

  const { id, video } = await posted();
  await q("UPDATE batches SET submitted_at = now() - interval '30 days' WHERE id = $1", [id]);
  await releasePostedVideos();
  assert.equal((await send(video)).status, 200);
  await cron();
  await cron();
  assert.equal((await copy(id)).status, "done");
});

test("an upload never goes on with a different file from Facebook", { skip }, async () => {
  await connect();
  await send("4002");
  google.onPart = (_s, from) => {
    if (from > 0) throw new Error("connection lost");
  };
  await cron();
  google.onPart = null;
  facebook.file = Buffer.alloc(PART * 2 + 77, 4); // same size, other content
  await cron();
  assert.equal(sessions[0]!.videoId, null);
  await cron();
  assert.deepEqual([sessions.length, sessions[1]!.received], [2, facebook.file.length]);
});

test("without a file from Facebook nothing is written down, and another Page's video is refused", { skip }, async () => {
  await connect();
  facebook.file = null;
  assert.equal((await call("owner", "GET", later("4003", "/facebook-file"))).body.file, null);
  assert.equal((await send("4003")).status, 409);
  facebook.file = VIDEO;
  facebook.owner = "999";
  assert.equal((await send("4004")).status, 409);
  assert.deepEqual(await q("SELECT 1 FROM youtube_uploads"), []);
  // Gone between the yes and its turn: it ends, and the person may choose again.
  facebook.owner = PAGE;
  await send("4005");
  facebook.file = null;
  await cron();
  const s = await state("4005");
  assert.deepEqual([s.copy.status, s.canSend, sessions.length], ["refused", true, 0]);
  assert.match(s.copy.error, /Send the original/);
  facebook.file = VIDEO;
  assert.equal((await send("4005", { title: "Again" })).body.copy.title, "Again");
});

test("the original can be uploaded again for YouTube alone, and is deleted once it isn't needed", { skip }, async () => {
  await connect();
  const file = { name: "My film.mp4", size: VIDEO.length, contentType: "video/mp4" };
  assert.equal((await call("owner", "POST", later("4006", "/file"), { ...file, contentType: "text/html" })).status, 400);
  const { key, mode } = (await call("owner", "POST", later("4006", "/file"), file)).body;
  assert.equal(mode, "single");
  assert.equal((await send("4006", { source: "upload", file: key })).status, 400, "not there yet");
  files.set(key, { bytes: VIDEO, type: "video/mp4" });
  assert.equal((await send("4007", { source: "upload", file: key })).status, 400, "it is for another video");
  assert.equal((await send("4006", { source: "upload", file: "batches/x/v.mp4" })).status, 400);
  assert.equal((await send("4006", { source: "upload", file: key })).status, 200);
  await cron();
  assert.ok(files.has(key));
  await cron();
  assert.deepEqual([(await state("4006")).copy.status, sessions[0]!.received, files.has(key)], ["done", VIDEO.length, false]);
  assert.deepEqual(await q("SELECT 1 FROM youtube_files"), []);

  // A big one goes in parts; one that was never used goes after a day; a dropped one at the next pass.
  const big = (await call("owner", "POST", later("4008", "/file"), { ...file, size: 70 * 1024 ** 2 })).body;
  assert.deepEqual([big.mode, big.urls.length], ["multipart", 2]);
  assert.equal((await call("owner", "POST", later("4008", "/file/complete"), { key: big.key, parts: [{ partNumber: 1, etag: "a" }, { partNumber: 2, etag: "b" }] })).status, 200);
  await cron();
  assert.ok(files.has(big.key));
  await q("UPDATE youtube_files SET created_at = now() - interval '25 hours'");
  await cron();
  assert.ok(!files.has(big.key));
  const dropped = (await call("owner", "POST", later("4008", "/file"), file)).body.key;
  files.set(dropped, { bytes: VIDEO, type: "video/mp4" });
  await call("owner", "POST", later("4008", "/file/drop"), { key: dropped });
  await cron();
  assert.ok(!files.has(dropped));
});

test("a later copy can be stopped, tried again and disconnected like any other", { skip }, async () => {
  await connect();
  const { key } = (await call("owner", "POST", later("4009", "/file"), { name: "a.mp4", size: 5, contentType: "video/mp4" })).body;
  files.set(key, { bytes: VIDEO, type: "video/mp4" });
  await send("4009", { source: "upload", file: key });
  const stopped = await call("owner", "DELETE", later("4009"));
  assert.deepEqual([stopped.body.copy.status, stopped.body.canSend, files.has(key)], ["cancelled", true, false]);

  await send("4009");
  await q("UPDATE youtube_uploads SET status = 'failed'");
  assert.equal((await call("owner", "POST", later("4009", "/retry"))).body.copy.status, "queued");
  // One that may be on YouTube already is never sent afresh from here.
  await q("UPDATE youtube_uploads SET status = 'failed', last_part_sent = true");
  assert.equal((await send("4009")).status, 409);

  const other = (await call("owner", "POST", later("4010", "/file"), { name: "a.mp4", size: 5, contentType: "video/mp4" })).body.key;
  files.set(other, { bytes: VIDEO, type: "video/mp4" });
  await send("4010", { source: "upload", file: other });
  await call("owner", "DELETE", `/api/pages/${PAGE}/youtube`);
  assert.ok(!files.has(other));
  assert.deepEqual(await q("SELECT 1 FROM youtube_uploads"), []);
});

test("sending later is for the super admin of the Page's workspace, with every answer, to the channel they saw", { skip }, async () => {
  await connect();
  assert.equal((await send("4011", {}, "helper")).status, 403);
  assert.equal((await send("4011", {}, "stranger")).status, 404);
  assert.equal((await send("4011", { madeForKids: null })).status, 400);
  assert.equal((await send("4011", { channelId: "UC9" })).status, 409);
  const { id, video } = await posted();
  await q("UPDATE batches SET status = 'scheduled', scheduled_for = now() + interval '1 day' WHERE id = $1", [id]);
  assert.deepEqual([(await state(video)).canSend, (await send(video)).status], [false, 409], "not live yet");
  Object.assign(config.youtube, { workspaces: [] });
  assert.equal((await send("4011")).status, 409);
  assert.deepEqual([(await state("4011")).channel, await q("SELECT 1 FROM youtube_uploads")], [null, []]);
});

// ---- The channel's own videos ----
test("the channel's videos are listed newest first with YouTube's numbers, a page at a time, and nothing is stored", { skip }, async () => {
  await connect();
  const id = await movie();
  await q("UPDATE batches SET fb_video_id = '900', status = 'published' WHERE id = $1", [id]);
  await q(
    "INSERT INTO youtube_uploads (workspace_id, channel_ref, batch_id, title, description, visibility, made_for_kids, synthetic_media, keep_until, status, youtube_id) SELECT workspace_id, id, $1, 'T', '', 'public', false, false, now(), 'done', 'v1' FROM youtube_channels",
    [id],
  );
  google.library = [
    { id: "v1", title: "The Last Boat", views: "18200", likes: "1204", comments: "86", duration: "PT41S" },
    { id: "v2", privacy: "private", publishAt: "2027-01-02T09:00:00Z", duration: "PT8M54S" },
    { id: "v3", upload: "failed", duration: "PT1H2M3S" },
    ...Array.from({ length: 30 }, (_, i) => ({ id: `old${i}` })),
  ];
  const before = await one<{ n: string }>("SELECT (SELECT count(*) FROM youtube_uploads) + (SELECT count(*) FROM youtube_channels) AS n");
  const at = `/api/pages/${PAGE}/youtube/videos`;
  const first = (await call("owner", "GET", at)).body;
  assert.deepEqual(first.channel, { id: "UC1", title: "Twin", handle: "@twin", subscribers: 12400, views: 1200000, videos: 33 });
  assert.equal(first.reconnect, false);
  assert.equal(first.videos.length, 25);
  assert.deepEqual(first.videos.slice(0, 4).map((v: { id: string }) => v.id), ["v1", "v2", "v3", "old0"], "in the channel's order, whatever order YouTube answers in");
  const [a, b, c] = first.videos;
  assert.deepEqual([a.title, a.views, a.likes, a.comments, a.durationSec, a.visibility, a.state, a.url], ["The Last Boat", 18200, 1204, 86, 41, "public", "ready", "https://www.youtube.com/watch?v=v1"]);
  assert.deepEqual(a.facebook, { videoId: "900", batchId: id }, "the one that went up from here names its post");
  assert.deepEqual([b.visibility, b.publishAt, b.durationSec, b.views, b.facebook], ["private", "2027-01-02T09:00:00Z", 534, null, null]);
  assert.deepEqual([c.state, c.durationSec], ["failed", 3723]);
  const second = (await call("owner", "GET", `${at}?cursor=${first.next}`)).body;
  assert.deepEqual([second.videos.length, second.videos[0].id, second.next], [8, "old22", null]);
  assert.deepEqual(await one("SELECT (SELECT count(*) FROM youtube_uploads) + (SELECT count(*) FROM youtube_channels) AS n"), before);
  // An empty channel, and one that never uploaded.
  google.library = [];
  assert.deepEqual((await call("owner", "GET", at)).body.videos, []);
  google.readError = { status: 404, reason: "playlistNotFound" };
  assert.deepEqual([(await call("owner", "GET", at)).status, (await call("owner", "GET", at)).body.videos], [200, []]);
});

test("the list is for the super admin of the Page's workspace, and says what is wrong instead of failing", { skip }, async () => {
  const at = `/api/pages/${PAGE}/youtube/videos`;
  assert.deepEqual((await call("owner", "GET", at)).body, { channel: null, reconnect: false, videos: [], next: null }, "no channel");
  await connect();
  google.library = [{ id: "v1" }];
  assert.equal((await call("helper", "GET", at)).status, 403);
  assert.equal((await call("stranger", "GET", at)).status, 404);
  assert.equal((await call(null, "GET", at)).status, 401);
  for (const bad of ["a b", "x".repeat(201), "p0&playlistId=PL-other"]) assert.equal((await call("owner", "GET", `${at}?cursor=${encodeURIComponent(bad)}`)).status, 400, bad);
  assert.equal((await call("owner", "GET", `${at}?path=added-by-the-host`)).status, 200);

  // The Pages list names the channel, with its subscribers as of connecting, for the super admin only.
  const pages = (await call("owner", "GET", "/api/pages")).body;
  assert.deepEqual(pages.find((p: { id: string }) => p.id === PAGE).youtube, { id: "UC1", title: "Twin", handle: "@twin", needsReconnect: false, subscribers: 12400, analytics: false });
  assert.equal(pages.find((p: { id: string }) => p.id === PAGE2).youtube, null);
  assert.equal((await call("helper", "GET", "/api/pages")).body.find((p: { id: string }) => p.id === PAGE).youtube, null);

  google.readError = { status: 403, reason: "quotaExceeded" };
  let r = await call("owner", "GET", at);
  assert.deepEqual([r.status, /daily limit/.test(r.body.error)], [503, true]);
  google.readError = { status: 500, reason: "backendError" };
  r = await call("owner", "GET", at);
  assert.deepEqual([r.status, r.body.error], [502, "Couldn’t reach YouTube. Try again."]);
  google.readError = null;

  // The permission now belongs to another channel: nobody else's videos are shown.
  google.owners["refresh-token"] = { id: "UC-someone-else", title: "Other" };
  google.reads = [];
  r = await call("owner", "GET", at);
  assert.deepEqual([r.body.reconnect, r.body.videos, r.body.channel.title, google.reads.length], [true, [], "Twin", 0]);
  google.owners = {};

  // Withdrawn at Google.
  google.lost = true;
  r = await call("owner", "GET", at);
  assert.deepEqual([r.status, r.body.reconnect, r.body.videos], [200, true, []]);
  assert.equal((await call("owner", "GET", "/api/pages")).body.find((p: { id: string }) => p.id === PAGE).youtube.needsReconnect, true);
  google.lost = false;
  await connect();

  // Switched off for the workspace: as if there were no channel.
  Object.assign(config.youtube, { workspaces: [OTHER_WORKSPACE] });
  assert.equal((await call("owner", "GET", at)).body.channel, null);
  assert.equal((await call("owner", "GET", "/api/pages")).body.find((p: { id: string }) => p.id === PAGE).youtube, null);
});

test("a Short is told by YouTube's own rule: up to three minutes and square or upright", { skip }, async () => {
  await connect();
  google.library = [
    { id: "upright", duration: "PT17S", size: [405, 720] },
    { id: "square", duration: "PT3M", size: [720, 720] },
    { id: "wide", duration: "PT17S", size: [1280, 720], title: "Trailer #shorts" },
    { id: "long", duration: "PT3M1S", size: [405, 720] },
    { id: "tagged", duration: "PT9S", title: "Good morning #shorts" },
    { id: "described", duration: "PT9S", description: "more\n#Shorts" },
    { id: "unknown", duration: "PT9S", title: "No shape, no tag", embeddable: false },
    { id: "nolength", upload: "uploaded", duration: "", size: [405, 720] },
  ];
  const { videos } = (await call("owner", "GET", `/api/pages/${PAGE}/youtube/videos`)).body;
  assert.deepEqual(Object.fromEntries(videos.map((v: { id: string; short: boolean }) => [v.id, v.short])), { upright: true, square: true, wide: false, long: false, tagged: true, described: true, unknown: false, nolength: false });
  const [upright, , wide, , , , unknown] = videos;
  assert.deepEqual([upright.aspect, upright.thumbnailLarge, wide.aspect, unknown.aspect, unknown.thumbnailLarge], [0.563, "https://i.ytimg.test/upright-big.jpg", 1.778, null, null]);
  assert.deepEqual([upright.embeddable, unknown.embeddable], [true, false]);
});

test("a new thumbnail goes on any video of the Page's own channel, and on no other", { skip }, async () => {
  await connect();
  google.library = [{ id: "mine-1234" }, { id: "theirs-123", owner: "UC-else" }];
  const put = (who = "owner", video = "mine-1234", jpeg = "/9j/4AAQ", page = PAGE) => call(who, "POST", `/api/pages/${page}/youtube/videos/${video}/thumbnail`, { jpeg });
  assert.equal((await put("helper")).status, 403);
  assert.equal((await put("stranger")).status, 404);
  assert.equal((await put("owner", "mine-1234", "iVBORw0KGgo=")).status, 400); // a PNG
  assert.equal((await put("owner", "x")).status, 400); // not a YouTube id
  assert.equal((await put("owner", "theirs-123")).status, 404, "a video on another channel");
  assert.equal((await put("owner", "gone-12345")).status, 404, "a video YouTube doesn't have");
  assert.deepEqual(google.thumbnails, []);
  // Posted outside this app: no row here knows it.
  assert.equal((await put()).status, 200);
  assert.deepEqual(google.thumbnails, ["mine-1234"]);
  for (const [status, why] of [[403, /phone verified/], [429, /no more thumbnails/], [500, /didn't answer/]] as const) {
    google.thumbnailStatus = status;
    assert.match((await put()).body.error, why);
  }
  google.thumbnailStatus = 200;
  google.lost = true;
  assert.match((await put()).body.error, /is disconnected/);
});

test("artwork is drafted for any video on the Page's own channel and goes to YouTube as its thumbnail", { skip }, async () => {
  await connect();
  await q("INSERT INTO settings (workspace_id, key, value) VALUES ($1, 'app', $2) ON CONFLICT (workspace_id, key) DO UPDATE SET value = excluded.value", [FIRST_WORKSPACE, JSON.stringify({ aiProvider: "gateway", gatewayModel: "test/writer" })]);
  await q("DELETE FROM video_artwork");
  google.library = [{ id: "mine-1234", title: "Huwag Bumitaw #shorts", description: "A song at night." }, { id: "other-1234" }, { id: "theirs-123", owner: "UC-else" }];
  ai.asked = [];
  ai.painted = 0;
  const at = (video: string, page = PAGE) => `/api/pages/${page}/youtube/videos/${video}/artwork`;
  const make = (who = "owner", video = "mine-1234", page = PAGE) => call(who, "POST", at(video, page), { kind: "reel", model: "gpt-image-2" });

  assert.equal((await make("helper")).status, 403);
  assert.equal((await make("stranger")).status, 404);
  assert.equal((await make("owner", "theirs-123")).status, 404, "a video on another channel");
  assert.equal((await make("owner", "gone-12345")).status, 404, "a video YouTube doesn't have");
  assert.equal((await make("owner", "x")).status, 400);
  assert.equal((await make("owner", "mine-1234", PAGE2)).status, 409, "a Page with no channel");
  assert.deepEqual([ai.asked.length, ai.painted], [0, 0], "nothing is paid for before the video is known to be the channel's");

  const made = await make();
  assert.equal(made.status, 200, made.text);
  const art = made.body.artwork;
  assert.deepEqual([art.videoId, art.aspect, art.title, ai.painted], [null, "9:16", "Night Song", 1]);
  assert.match(ai.asked[0]!, /Film title: Huwag Bumitaw #shorts/);
  assert.match(ai.asked[0]!, /thumbnail for a YouTube Short/);
  assert.match(ai.asked[0]!, /A song at night\./);

  // Its drafts are its own: another video of the channel has none, and neither has the Facebook side.
  assert.deepEqual((await call("owner", "GET", at("mine-1234"))).body.artwork.map((a: { id: string }) => a.id), [art.id]);
  assert.deepEqual((await call("owner", "GET", at("other-1234"))).body.artwork, []);
  assert.equal((await call("helper", "GET", at("mine-1234"))).status, 403);
  assert.equal((await call("owner", "GET", `/api/artwork/${art.id}/image`)).status, 200);
  assert.equal((await call("stranger", "GET", `/api/artwork/${art.id}/image`)).status, 404);
  assert.equal((await call("owner", "POST", `/api/artwork/${art.id}/apply`, {})).status, 404, "Facebook's own route takes no channel draft");

  const use = (who = "owner", video = "mine-1234", id = art.id, body: object = {}) => call(who, "POST", `${at(video)}/${id}/use`, body);
  assert.equal((await use("helper")).status, 403);
  assert.equal((await use("stranger")).status, 404);
  assert.equal((await use("owner", "other-1234")).status, 404, "a draft goes on the video it was made for");
  assert.equal((await use("owner", "mine-1234", "00000000-0000-4000-8000-000000000000")).status, 404);
  assert.equal((await use("owner", "mine-1234", art.id, { titledJpeg: "iVBORw0KGgo=" })).status, 400, "the lettered picture must be a JPEG");
  assert.deepEqual(google.thumbnails, []);
  assert.equal((await use()).status, 200);
  assert.deepEqual(google.thumbnails, ["mine-1234"]);
  assert.ok((await call("owner", "GET", at("mine-1234"))).body.artwork[0].appliedAt, "the draft in use is marked");
  google.thumbnailStatus = 403;
  assert.match((await use()).body.error, /phone verified/);
  google.thumbnailStatus = 200;

  // A video that went up from the Page shows the drafts made on the Facebook side too, and can use them.
  await q("INSERT INTO youtube_uploads (workspace_id, channel_ref, page_id, fb_video_id, source, title, description, visibility, made_for_kids, synthetic_media, keep_until, status, youtube_id) SELECT workspace_id, id, $1, '555000111', 'facebook', 'T', '', 'public', false, false, now(), 'done', 'other-1234' FROM youtube_channels", [PAGE]);
  const theirs = "00000000-0000-4000-8000-0000000000fb";
  await q("INSERT INTO video_artwork (id, page_id, video_id, image, prompt, model, aspect) VALUES ($1, $2, '555000111', $3, 'p', 'gpt-image-2', '9:16')", [theirs, PAGE, PAINTED]);
  assert.deepEqual((await call("owner", "GET", at("other-1234"))).body.artwork.map((a: { id: string }) => a.id), [theirs]);
  assert.equal((await use("owner", "other-1234", theirs)).status, 200);
  assert.equal((await use("owner", "mine-1234", theirs)).status, 404);
  assert.deepEqual(google.thumbnails.slice(-1), ["other-1234"]);
});

test("a channel video becomes a post on its Page, tied to it so it never goes to YouTube a second time", { skip }, async () => {
  await connect();
  google.library = [{ id: "mine-1234", title: "Huwag Bumitaw #shorts", description: "A song at night." }, { id: "theirs-123", owner: "UC-else" }];
  const post = (who = "owner", youtubeId = "mine-1234", pageId: string | null = PAGE) =>
    call(who, "POST", "/api/batches", { title: "Huwag Bumitaw", format: "reel", pageId, youtubeId, durationSec: 52, width: 1080, height: 1920 });
  const movies = async () => (await q<{ n: number }>("SELECT count(*)::int AS n FROM batches"))[0]!.n;
  const before = await movies();

  assert.equal((await post("helper")).status, 403);
  assert.notEqual((await post("stranger")).status, 200);
  assert.equal((await post("owner", "theirs-123")).status, 404, "a video on another channel");
  assert.equal((await post("owner", "gone-12345")).status, 404, "a video YouTube doesn't have");
  assert.equal((await post("owner", "x")).status, 400);
  assert.equal((await post("owner", "mine-1234", null)).status, 400, "the Page is the channel's");
  assert.equal((await post("owner", "mine-1234", PAGE2)).status, 409, "a Page with no channel");
  assert.equal(await movies(), before, "a refusal leaves no movie behind");

  const made = await post();
  assert.equal(made.status, 200, made.text);
  assert.equal(made.body.pageId, PAGE);
  assert.equal(made.body.caption, "A song at night.", "YouTube's description starts the caption");
  const tie = (await q<{ status: string; youtube_id: string; bytes_sent: string }>("SELECT status, youtube_id, bytes_sent FROM youtube_uploads WHERE batch_id = $1", [made.body.id]))[0]!;
  assert.deepEqual([tie.status, tie.youtube_id, Number(tie.bytes_sent)], ["done", "mine-1234", 0], "tied as a finished copy; nothing was sent");

  const listed = (await call("owner", "GET", `/api/pages/${PAGE}/youtube/videos`)).body.videos.find((v: { id: string }) => v.id === "mine-1234");
  assert.equal(listed.facebook.batchId, made.body.id, "the channel list shows the post");
  assert.equal((await post()).status, 409, "one post per video");
  assert.equal(await movies(), before + 1);

  // Deleting the draft frees the video again.
  assert.equal((await call("owner", "DELETE", `/api/batches/${made.body.id}`)).status, 200);
  assert.equal((await post()).status, 200);
});

const WRITTEN = {
  titles: ["The Last Boat Leaves at Midnight", "Would You Take the <Last> Boat?", "x".repeat(120), "the last boat leaves at midnight"],
  description: "The last boat leaves at midnight.\n\nWould you get on?\n\n#AIFilm #Boat",
  hashtags: ["AI Film", "#Boat", "#boat", "#Night!", "#Four"],
  tags: ["#last boat", "last boat", "x", "boat, film", ...Array.from({ length: 30 }, (_, i) => `phrase ${i} ${"y".repeat(40)}`)],
};
const wordsAt = (q_ = "") => `/api/pages/${PAGE}/youtube/words${q_}`;

test("AI writes the YouTube words once per video, inside YouTube's limits, and uploads nothing", { skip }, async () => {
  await connect();
  const id = await movie();
  const write = (o: object = {}, who = "owner") => call(who, "POST", wordsAt(), { movie: id, title: "A title", text: "A caption", ...o });
  ai.words = WRITTEN;
  ai.asked = [];
  assert.equal((await call("owner", "GET", wordsAt(`?movie=${id}&path=x`))).body.words, null, "nothing is written by looking");
  assert.equal((await write({}, "helper")).status, 403);
  assert.notEqual((await write({}, "stranger")).status, 200);
  assert.equal((await write({ video: "123" })).status, 400, "one movie or video, not both");
  assert.equal((await write({ movie: "nobody" })).status, 404);
  assert.equal((await write({ text: " " })).status, 400, "nothing to read");
  assert.equal(ai.asked.length, 0, "a refusal costs nothing");

  const { status, body, text } = await write();
  assert.equal(status, 200, text);
  const w = body.words;
  assert.deepEqual([w.title, w.others, w.hashtags], ["The Last Boat Leaves at Midnight", ["Would You Take the Last Boat?"], ["#AIFilm", "#Boat", "#Night"]]);
  assert.equal(w.description, "The last boat leaves at midnight.\n\nWould you get on?");
  assert.deepEqual(w.tags.slice(0, 2), ["last boat", "boat film"]);
  assert.ok(w.tags.length <= 15 && w.tags.join(" ").length + w.tags.length * 2 <= 500 && !w.tags.includes("x"));
  assert.equal(w.costUsd, 0.004);
  assert.deepEqual(w.from, { title: "A title", text: "A caption" });
  assert.deepEqual((await call("owner", "GET", wordsAt(`?movie=${id}`))).body.words, w, "kept for the next time");
  assert.equal(sessions.length + facebook.posts.length, 0);
  ai.words = null;
});

test("a changed version replaces the kept one only after the person keeps it", { skip }, async () => {
  await connect();
  const at = (method: string, url: string, body?: object) => call("owner", method, url, body);
  const kept = async () => (await at("GET", wordsAt("?video=4001"))).body.words;
  const current = { title: "Mine", description: "My own", hashtags: ["#Mine"], tags: ["mine"] };
  ai.words = WRITTEN;
  await at("POST", wordsAt(), { video: "4001", title: "T", text: "Caption" });
  assert.equal((await at("POST", wordsAt("/keep"), { video: "4001" })).status, 409);
  ai.asked = [];
  ai.words = { ...WRITTEN, titles: ["Part 1"] };
  assert.equal((await at("POST", wordsAt(), { video: "4001", title: "T", text: "Caption", change: "say part 1", current })).body.words.title, "Part 1");
  const sent = JSON.parse(ai.asked[0]!);
  assert.deepEqual([sent.change, sent.current], ["say part 1", current]);
  assert.equal((await kept()).title, WRITTEN.titles[0], "undone unless kept");
  assert.equal((await at("POST", wordsAt("/keep"), { video: "4001" })).status, 200);
  assert.equal((await kept()).title, "Part 1");
  ai.words = { ...WRITTEN, titles: [] };
  assert.equal((await at("POST", wordsAt(), { video: "4001", title: "T", text: "Caption" })).status, 502, "an empty answer is not kept");
  assert.equal((await kept()).title, "Part 1");
  ai.words = null;
});

test("a movie that keeps its own words on YouTube says so, until YouTube gets words of its own", { skip }, async () => {
  await connect();
  const id = await movie();
  const at = (method: string, url: string, body?: object, who = "owner") => call(who, method, url, body);
  const kept = async () => (await at("GET", wordsAt(`?movie=${id}`))).body.words;
  const follow = (follows: boolean, who = "owner") => at("PUT", wordsAt("/follows"), { movie: id, follows }, who);
  ai.words = WRITTEN;
  assert.equal((await follow(true)).status, 200, "nothing kept yet, nothing to remember");
  assert.equal(await kept(), null);
  // Written for the shared words: kept at once, even with text on the screen.
  const w = (await at("POST", wordsAt(), { movie: id, title: "T", text: "Caption", follows: true, current: { title: "T", description: "Caption", hashtags: [], tags: ["mine"] } })).body.words;
  assert.equal(w.follows, true);
  assert.deepEqual(await kept(), w);
  assert.equal((await follow(false, "helper")).status, 403);
  assert.notEqual((await follow(false, "stranger")).status, 200);
  assert.equal((await at("PUT", wordsAt("/follows"), { movie: id })).status, 400);
  assert.equal((await kept()).follows, true, "a refusal changes nothing");
  assert.equal((await follow(false)).status, 200);
  assert.equal("follows" in (await kept()), false, "own words now");
  assert.equal((await kept()).title, w.title, "the words themselves stay");
  assert.equal((await follow(true)).status, 200);
  assert.equal((await kept()).follows, true);
  // Words written for YouTube itself are its own.
  assert.equal("follows" in (await at("POST", wordsAt(), { movie: id, title: "T", text: "Caption" })).body.words, false);
  assert.equal("follows" in (await kept()), false);
  ai.words = null;
});

test("a movie's words are written in one go, with YouTube's tags, and a rewrite waits to be kept", { skip }, async () => {
  await connect();
  const id = await movie();
  await q("UPDATE batches SET caption = '', hashtags = '[]', description = 'A ferryman waits.' WHERE id = $1", [id]);
  const write = (body: object = {}, who = "owner") => call(who, "POST", `/api/batches/${id}/words`, body);
  const keep = (who = "owner") => call(who, "POST", `/api/batches/${id}/words/keep`);
  const kept = async () => (await call("owner", "GET", wordsAt(`?movie=${id}`))).body.words;
  const ONE = { caption: " The boat leaves. ", hashtags: ["#Boat", "Film", "#boat"], checks: [{ label: "Hook", passed: true, note: "Fine." }], titles: ["The Last Boat", "x".repeat(120), "Would You Board?"], tags: ["last boat", "b", "night #film"] };
  ai.words = ONE;
  ai.asked = [];
  const first = await write({ tags: true });
  assert.equal(first.status, 200, first.text);
  assert.match(ai.asked.at(-1)!, /A ferryman waits\./);
  assert.equal(first.body.next, null, "nothing was there, so it is kept at once");
  assert.equal(first.body.batch.caption, "The boat leaves.");
  assert.deepEqual(first.body.batch.hashtags, ["#Boat", "#Film"]);
  assert.equal(first.body.batch.captionDraft, 1);
  assert.deepEqual(first.body.batch.wordsAi, { titles: ["The Last Boat", "Would You Board?"], model: first.body.batch.wordsAi.model, costUsd: 0.004 });
  assert.equal("prompt" in first.body.batch.wordsAi, false);
  assert.deepEqual(first.body.youtube.tags, ["last boat", "night film"]);
  assert.equal(first.body.youtube.follows, true);
  assert.equal(first.body.youtube.from.text, "The boat leaves.\n\n#Boat #Film", "as the page reads the caption, so the tags don't look outdated");
  assert.deepEqual(await kept(), first.body.youtube);

  // A caption is there now: the next version waits.
  ai.words = { ...ONE, caption: "Shorter.", tags: ["other"] };
  const again = await write({ change: "Make it shorter", tags: true, current: { caption: "The boat leaves, typed.", hashtags: ["#Boat"] } });
  assert.equal(again.status, 200, again.text);
  assert.match(ai.asked.at(-1)!, /The boat leaves, typed\.[\s\S]*Make it shorter/);
  assert.equal(again.body.batch.caption, "The boat leaves.", "not replaced yet");
  assert.equal(again.body.next.caption, "Shorter.");
  assert.equal(again.body.youtube, null);
  assert.deepEqual((await kept()).tags, ["last boat", "night film"]);
  assert.equal((await keep("stranger")).status, 404);
  const done = await keep();
  assert.equal(done.status, 200, done.text);
  assert.equal(done.body.batch.caption, "Shorter.");
  assert.equal(done.body.batch.captionDraft, 2);
  assert.deepEqual(done.body.youtube.tags, ["other"]);
  assert.equal((await keep()).status, 409, "kept once");

  // The prompt holds the Page's instruction: the super admin's to read.
  const prompt = await call("owner", "GET", `/api/batches/${id}/words/prompt`);
  assert.match(prompt.body.prompt, /Make it shorter/);
  assert.equal((await call("helper", "GET", `/api/batches/${id}/words/prompt`)).status, 403);

  // Words YouTube has of its own are left alone, and no tags are asked for.
  assert.equal((await call("owner", "PUT", wordsAt("/follows"), { movie: id, follows: false })).status, 200);
  ai.words = { ...ONE, caption: "Third.", tags: ["never kept"] };
  assert.equal((await write({ change: "Again", tags: true })).body.next.tags.length, 0);
  assert.equal((await keep()).body.youtube, null);
  assert.deepEqual((await kept()).tags, ["other"]);

  assert.equal((await write({ nonsense: true })).status, 400);
  await q("UPDATE batches SET caption = '', description = '' WHERE id = $1", [id]);
  assert.equal((await write()).status, 400, "nothing to write from");
  ai.words = null;
});

test("the YouTube words don't wait for the model to think, and say when it took too long", { skip }, async () => {
  await connect();
  const write = () => call("owner", "POST", wordsAt(), { video: "4002", title: "T", text: "Caption" });
  ai.words = WRITTEN;
  ai.thinking = [];
  assert.equal((await write()).status, 200);
  assert.deepEqual(ai.thinking, [{ effort: "none" }]);
  ai.late = true;
  const r = await write();
  ai.late = false;
  ai.words = null;
  assert.equal(r.status, 504);
  assert.match(r.text, /longer than 2 minutes/);
});

test("tags go up with the video, posted now or later", { skip }, async () => {
  await connect();
  const id = await movie();
  await post(id, ask({ tags: ["last boat", "ai film"] }));
  await cron();
  assert.deepEqual(sessions[0]!.meta.snippet.tags, ["last boat", "ai film"]);
  assert.equal((await send("4001", { tags: ["older"] })).status, 200);
  await cron();
  assert.deepEqual(sessions.at(-1)!.meta.snippet.tags, ["older"]);
  await post(await movie(), ask());
  await cron();
  assert.ok(!("tags" in sessions.at(-1)!.meta.snippet), "a request without tags sends none");
});

test("a channel video is changed or deleted on YouTube only, by a channel that gave the wider access", { skip }, async () => {
  const MANAGE = "https://www.googleapis.com/auth/youtube.force-ssl";
  await connect();
  const later = new Date(Date.now() + 86_400_000).toISOString();
  google.library = [
    { id: "mine-1234", title: "Huwag Bumitaw #shorts", description: "A song at night.", tags: ["opm", "ballad"], kids: false },
    { id: "timed-1234", title: "Out tomorrow", privacy: "private", publishAt: later },
    { id: "theirs-123", owner: "UC-else" },
  ];
  const at = (video: string, page = PAGE) => `/api/pages/${page}/youtube/videos/${video}`;
  const to = { title: "Huwag Bumitaw", description: "A song at night.\n#opm", visibility: "unlisted" };
  const change = (who = "owner", video = "mine-1234", body: object = to, page = PAGE) => call(who, "PUT", at(video, page), body);
  const remove = (who = "owner", video = "mine-1234", page = PAGE) => call(who, "DELETE", at(video, page));
  const postNow = (who = "owner", video = "timed-1234") => call(who, "POST", `${at(video)}/publish`, {});

  // Connected for uploading only: everything can be read, nothing changed.
  const read = await call("owner", "GET", at("mine-1234"));
  assert.deepEqual(read.body, { title: "Huwag Bumitaw #shorts", description: "A song at night.", tags: ["opm", "ballad"], visibility: "public", publishAt: null, madeForKids: false, syntheticMedia: true, canChange: false, canReconnect: false }, "wider access is off: reconnecting wouldn't help, so it isn't offered");
  assert.match((await change()).body.error, /Reconnect to change or delete/);
  assert.match((await postNow()).body.error, /Reconnect to change or delete/);
  assert.equal((await remove()).status, 409);
  assert.deepEqual([google.changes, google.deleted], [[], []]);

  // The channel gives the wider access.
  Object.assign(config.youtube, { fullAccess: true });
  assert.equal((await call("owner", "GET", at("mine-1234"))).body.canReconnect, true, "switched on: now a reconnect gives it");
  google.scope = `${SCOPES} ${MANAGE}`;
  await connect();
  assert.deepEqual([(await call("owner", "GET", at("mine-1234"))).body.canChange, (await call("owner", "GET", at("mine-1234"))).body.canReconnect], [true, false]);

  for (const who of ["helper", "stranger"]) for (const ask of [() => call(who, "GET", at("mine-1234")), () => change(who), () => remove(who)]) assert.ok([403, 404].includes((await ask()).status), who);
  assert.equal((await change("owner", "theirs-123")).status, 404, "a video on another channel");
  assert.equal((await remove("owner", "theirs-123")).status, 404);
  assert.equal((await remove("owner", "gone-12345")).status, 404, "a video YouTube doesn't have");
  assert.equal((await change("owner", "x")).status, 400);
  assert.equal((await change("owner", "mine-1234", to, PAGE2)).status, 409, "a Page with no channel");
  assert.equal((await change("owner", "mine-1234", { ...to, title: " " })).status, 400);
  assert.equal((await change("owner", "mine-1234", { ...to, title: "a<b" })).status, 400);
  assert.equal((await change("owner", "mine-1234", { ...to, madeForKids: true })).status, 400, "nothing else can be changed from here");
  assert.deepEqual([google.changes, google.deleted], [[], []]);

  // A change sends back everything YouTube held, so nothing is lost.
  const changed = await change();
  assert.equal(changed.status, 200, changed.text);
  assert.deepEqual(changed.body, { ...to, tags: ["opm", "ballad"], publishAt: null, madeForKids: false, syntheticMedia: true, canChange: true, canReconnect: false }, "tags left out are kept");
  assert.deepEqual(google.changes[0], {
    id: "mine-1234",
    snippet: { title: to.title, description: to.description, categoryId: "10", tags: ["opm", "ballad"], defaultAudioLanguage: "tl" },
    status: { privacyStatus: "unlisted", embeddable: true, license: "youtube", publicStatsViewable: true, selfDeclaredMadeForKids: false, containsSyntheticMedia: true },
  });
  // New tags replace the old ones; too many characters together are refused before YouTube is asked.
  assert.deepEqual((await change("owner", "mine-1234", { ...to, tags: ["huwag bumitaw", "opm ballad"] })).body.tags, ["huwag bumitaw", "opm ballad"]);
  assert.deepEqual(google.changes.pop()!.snippet.tags, ["huwag bumitaw", "opm ballad"]);
  assert.equal((await change("owner", "mine-1234", { ...to, tags: Array.from({ length: 12 }, (_, i) => `${i} ${"y".repeat(60)}`) })).status, 400);

  // AI rewrites the words for search: a draft, from the words and what the person tells it. Nothing changes on YouTube.
  const rewrite = (who = "owner", video = "mine-1234", body: object = { title: "Huwag Bumitaw #shorts", description: "A song at night.", hashtags: ["#fyp"], tags: ["opm"], tell: "A Tagalog ballad sung on a rooftop" }) => call(who, "POST", `${at(video)}/words`, body);
  ai.words = { titles: ["Huwag Bumitaw: a Tagalog rooftop ballad", "x"], description: "A Tagalog ballad sung on a rooftop at night.", hashtags: ["#opm", "#ballad", "#huwagbumitaw"], tags: ["huwag bumitaw", "tagalog ballad"] };
  ai.asked = [];
  const before = google.changes.length;
  const rewritten = await rewrite();
  assert.equal(rewritten.status, 200, rewritten.text);
  assert.deepEqual([rewritten.body.words.title, rewritten.body.words.hashtags, rewritten.body.words.tags, rewritten.body.words.costUsd], ["Huwag Bumitaw: a Tagalog rooftop ballad", ["#opm", "#ballad", "#huwagbumitaw"], ["huwag bumitaw", "tagalog ballad"], 0.004]);
  const sent = JSON.parse(ai.asked[0]!);
  assert.deepEqual([sent.told, sent.current.hashtags, sent.current.tags, typeof sent.change], ["A Tagalog ballad sung on a rooftop", ["#fyp"], ["opm"], "string"]);
  assert.match(rewritten.body.words.prompt, /"told" is what that person says the video shows/);
  assert.equal(google.changes.length, before, "a draft changes nothing on YouTube");
  assert.equal((await rewrite("helper")).status, 403);
  assert.equal((await rewrite("owner", "theirs-123")).status, 404);
  assert.equal((await rewrite("owner", "mine-1234", { title: "", description: "", hashtags: [], tags: [] })).status, 400);
  ai.words = null;

  // A time to go public stays only while the video stays private.
  assert.equal((await change("owner", "timed-1234", { title: "Out tomorrow", description: "", visibility: "private" })).body.publishAt, later);
  assert.equal(google.changes[1]!.status.publishAt, later);
  assert.equal((await change("owner", "timed-1234", { title: "Out now", description: "", visibility: "public" })).body.publishAt, null);
  assert.equal("publishAt" in google.changes[2]!.status, false);

  // Post now: public at once, with everything else as YouTube holds it.
  google.library.push({ id: "early-1234", title: "Out next week", description: "Its words.", tags: ["opm"], privacy: "private", publishAt: later, kids: false }, { id: "private-12", title: "Just private", privacy: "private" });
  const soFar = google.changes.length;
  for (const who of ["helper", "stranger"]) assert.ok([403, 404].includes((await postNow(who, "early-1234")).status), who);
  assert.equal((await postNow("owner", "theirs-123")).status, 404);
  assert.match((await postNow("owner", "private-12")).body.error, /no longer scheduled/, "a private video nobody gave a time is never made public");
  assert.equal(google.changes.length, soFar);
  assert.equal((await postNow("owner", "early-1234")).status, 200);
  const early = google.changes[soFar]!;
  assert.deepEqual([early.snippet.title, early.snippet.description, early.snippet.tags, early.status.privacyStatus, "publishAt" in early.status, early.status.selfDeclaredMadeForKids], ["Out next week", "Its words.", ["opm"], "public", false, false]);
  assert.equal((await postNow("owner", "early-1234")).status, 200, "already public is what was asked for");
  assert.equal(google.changes.length, soFar + 1);

  for (const [error, why] of [[{ status: 403, reason: "forbidden" }, /didn't allow/], [{ status: 403, reason: "quotaExceeded" }, /daily limit/], [{ status: 400, reason: "invalidTitle" }, /didn't accept/], [{ status: 403, reason: "insufficientPermissions" }, /Reconnect/]] as const) {
    google.changeError = error;
    assert.match((await change()).body.error, why);
  }
  assert.match((await remove()).body.error, /Reconnect/);
  google.changeError = null;

  // Deleting takes the video off YouTube and what was noted about its copy here; the movie stays.
  const movie = (await call("owner", "POST", "/api/batches", { title: "Huwag Bumitaw", format: "reel", pageId: PAGE, youtubeId: "mine-1234", durationSec: 52, width: 1080, height: 1920 })).body.id;
  assert.equal((await remove()).status, 200);
  assert.deepEqual(google.deleted, ["mine-1234"]);
  assert.equal((await q("SELECT 1 FROM youtube_uploads WHERE youtube_id = 'mine-1234'")).length, 0);
  assert.equal((await call("owner", "GET", `/api/batches/${movie}`)).status, 200, "the movie stays");
  assert.equal((await remove()).status, 404, "already gone");
  google.lost = true;
  assert.match((await remove("owner", "timed-1234")).body.error, /disconnected/);
});

test("YouTube comments come into the Page's Inbox for the super admin, and a person answers them", { skip }, async () => {
  const MANAGE = "https://www.googleapis.com/auth/youtube.force-ssl";
  await connect();
  google.library = [{ id: "vid-12345", title: "The Last Boat" }];
  const at = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
  google.threads = [
    { video: "vid-12345", comments: [{ id: "c-new", by: "UC-mara", name: "@mara.films", text: "This ending! Is there a part two?", at: at(2) }] },
    { video: "vid-12345", comments: [{ id: "c-done", by: "UC-jon", text: "Where was this filmed?", at: at(90) }, { id: "c-done.1", by: "UC1", text: "In Palawan.", at: at(60) }] },
    { video: "vid-12345", comments: [{ id: "c-own", by: "UC1", text: "Thanks for watching!", at: at(200) }] },
    { video: "vid-12345", total: 7, comments: [{ id: "c-long", by: "UC-old", text: "The boat scene gave me chills", at: at(300) }, { id: "c-long.1", by: "UC-a", text: "Same", at: at(290) }] },
  ];
  google.replies = { "c-long": [{ id: "c-long.1", by: "UC-a", text: "Same", at: at(290) }, { id: "c-long.2", by: "UC-b", text: "Me too", at: at(280) }] };
  const list = (who = "owner", page = PAGE) => call(who, "GET", `/api/pages/${page}/inbox?kind=comment`);
  const refresh = (who = "owner") => call(who, "POST", `/api/pages/${PAGE}/inbox/refresh`, { kind: "comment" });
  const stored = async () => (await q<{ fb_id: string }>("SELECT fb_id FROM inbox_threads WHERE source = 'youtube' ORDER BY fb_id")).map((r) => r.fb_id);
  const due = () => q("UPDATE youtube_channels SET comments_started_at = 'epoch'");

  // The wider access is switched off: reconnecting couldn't give it, so the Inbox doesn't mention YouTube.
  const off = await list();
  assert.equal(off.status, 200, off.text);
  assert.equal(off.body.youtube, null);
  // Switched on, and this channel connected for uploading only: the list says so, and nothing is read.
  Object.assign(config.youtube, { fullAccess: true });
  const before = await list();
  assert.equal(before.status, 200, before.text);
  assert.deepEqual(before.body.youtube, { channel: "Twin", reconnect: false, canRead: false, syncedAt: null, error: null });
  assert.deepEqual(await stored(), []);
  assert.equal(google.reads.filter((r) => r.includes("allThreads")).length, 0);

  // The channel gives the wider access.
  Object.assign(config.youtube, { fullAccess: true });
  google.scope = `${SCOPES} ${MANAGE}`;
  await connect();
  await due();
  const first = await list();
  assert.equal(first.body.youtube.canRead, true);
  assert.ok(first.body.youtube.syncedAt);
  const yt = (b: { threads: { source: string; fbId: string }[] }) => b.threads.filter((t) => t.source === "youtube");
  assert.deepEqual(yt(first.body).map((t) => t.fbId), ["c-new", "c-done", "c-long"], "newest first, without the channel's own comment");
  const [fresh, done, long] = yt(first.body) as unknown as { id: string; needsReply: boolean; personName: string; personPicture: string; post: { id: string; message: string; permalink: string }; permalink: string; snippet: string }[];
  assert.deepEqual([fresh!.needsReply, done!.needsReply], [true, false]);
  assert.deepEqual([fresh!.personName, fresh!.personPicture, fresh!.post.message, fresh!.snippet], ["@mara.films", "https://yt3.test/UC-mara.jpg", "The Last Boat", "This ending! Is there a part two?"]);
  assert.equal(fresh!.permalink, "https://www.youtube.com/watch?v=vid-12345&lc=c-new");
  assert.deepEqual(first.body.counts, { message: 0, comment: 0, youtube: 2, instagram: 0 });
  // A thread the list cut short is read in full.
  assert.equal((await call("owner", "GET", `/api/inbox/threads/${long!.id}`)).body.items.length, 3);
  // Read again within a minute: nothing is asked of YouTube.
  const asked = google.reads.length;
  await list();
  assert.equal(google.reads.length, asked);

  // Contributors and other workspaces never see them, by list, by id or in the counts.
  const theirs = await list("helper");
  assert.equal(theirs.status, 200, theirs.text);
  assert.equal(theirs.body.youtube, null);
  assert.deepEqual(yt(theirs.body), []);
  assert.equal(theirs.body.counts.youtube, 0);
  assert.equal((await call("helper", "GET", `/api/inbox/threads/${fresh!.id}`)).status, 404);
  assert.equal((await call("helper", "POST", `/api/inbox/threads/${fresh!.id}/send`, { text: "hi" })).status, 404);
  assert.equal((await call("helper", "GET", "/api/inbox/counts")).body.pages[PAGE].youtube, 0);
  assert.ok([403, 404].includes((await call("stranger", "GET", `/api/inbox/threads/${fresh!.id}`)).status));
  assert.equal((await call("owner", "GET", "/api/inbox/counts")).body.pages[PAGE].youtube, 2);

  // A person answers: it goes to YouTube once, as a reply to that comment, and the thread no longer waits.
  const send = (text: string, id = fresh!.id) => call("owner", "POST", `/api/inbox/threads/${id}/send`, { text });
  for (const [error, why] of [[{ status: 403, reason: "forbidden" }, /didn't allow/], [{ status: 403, reason: "quotaExceeded" }, /daily limit/], [{ status: 400, reason: "operationNotSupported" }, /doesn't allow replies/], [{ status: 404, reason: "parentCommentNotFound" }, /no longer on YouTube/]] as const) {
    google.commentError = error;
    assert.match((await send("There is.")).body.error, why);
  }
  google.commentError = null;
  assert.deepEqual(google.sent, []);
  const sent = await send(" There is. It comes out Friday. ");
  assert.equal(sent.status, 200, sent.text);
  assert.deepEqual(google.sent, [{ parentId: "c-new", text: "There is. It comes out Friday." }]);
  assert.equal(sent.body.thread.needsReply, false);
  assert.deepEqual(sent.body.items.map((i: { fromPage: boolean; text: string; sentByName: string | null }) => [i.fromPage, i.text, !!i.sentByName]), [[false, "This ending! Is there a part two?", false], [true, "There is. It comes out Friday.", true]]);
  // YouTube then lists the reply itself: it is the same one, still marked as sent by that person.
  google.threads[0]!.comments.push({ id: "c-new.r1", by: "UC1", text: "There is. It comes out Friday.", at: new Date().toISOString() });
  await due();
  assert.equal((await refresh()).body.counts.youtube, 1);
  const again = await call("owner", "GET", `/api/inbox/threads/${fresh!.id}`);
  assert.equal(again.body.items.length, 2);
  assert.ok(again.body.items[1].sentByName);
  // Liking, hiding and photos are Facebook's.
  const item = again.body.items[0].id;
  assert.equal((await call("owner", "POST", `/api/inbox/items/${item}/like`)).status, 400);
  assert.equal((await call("owner", "POST", `/api/inbox/items/${item}/hide`, { hidden: true })).status, 400);

  // The timed job reads channels that are due; a refusal is kept in words and the list still answers.
  google.threads.unshift({ video: "vid-12345", comments: [{ id: "c-cron", by: "UC-x", text: "First!", at: new Date().toISOString() }] });
  await due();
  assert.equal((await call("cron", "GET", "/api/cron/youtube")).body.comments.read, 1);
  assert.ok((await stored()).includes("c-cron"));
  google.commentError = { status: 403, reason: "quotaExceeded" };
  await due();
  const refused = await refresh();
  assert.match(refused.body.youtube.error, /daily limit/);
  assert.equal(yt(refused.body).length, 4);
  google.commentError = null;

  // Old threads YouTube no longer lists are dropped after 30 days; disconnecting takes the rest.
  await q("UPDATE inbox_threads SET last_activity_at = now() - interval '40 days' WHERE fb_id IN ('c-long', 'c-done')");
  google.threads = google.threads.filter((t) => t.comments[0]!.id !== "c-long");
  await due();
  await refresh();
  assert.deepEqual(await stored(), ["c-cron", "c-done", "c-new"]);
  assert.equal((await call("owner", "DELETE", `/api/pages/${PAGE}/youtube`)).status, 200);
  assert.deepEqual(await stored(), []);
  assert.equal((await list()).body.youtube, null);
});

test("notes about YouTube commenters go with their comments, the AI never reads them, and Facebook's notes stay", { skip }, async () => {
  Object.assign(config.youtube, { fullAccess: true });
  google.scope = `${SCOPES} https://www.googleapis.com/auth/youtube.force-ssl`;
  google.library = [{ id: "vid-12345", title: "The Last Boat" }];
  const at = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
  const said = (id: string, by: string) => ({ video: "vid-12345", comments: [{ id, by, text: "Lovely film", at: at(5) }] });
  const noted = async () => (await q<{ who: string }>("SELECT page_id || ' ' || person_id AS who FROM inbox_person_notes ORDER BY 1")).map((r) => r.who);
  const read = async () => {
    await q("UPDATE youtube_channels SET comments_started_at = 'epoch'");
    return (await call("owner", "POST", `/api/pages/${PAGE}/inbox/refresh`, { kind: "comment" })).body.threads as { id: string; fbId: string }[];
  };
  await q("DELETE FROM inbox_person_notes");
  // A person on Facebook, and a YouTube commenter of another Page: nothing below may touch them.
  await q("INSERT INTO inbox_person_notes (page_id, person_id, notes) VALUES ($1, '1234567890', 'From Facebook')", [PAGE]);
  await q("INSERT INTO inbox_person_notes (page_id, person_id, notes) VALUES ($1, 'UC-mara', 'Another Page')", [PAGE2]);
  const others = [`${PAGE} 1234567890`, `${PAGE2} UC-mara`].sort();

  await connect();
  google.threads = [said("c-1", "UC-mara"), said("c-2", "UC-mara"), said("c-3", "UC-jon")];
  const threads = await read();
  for (const id of ["c-1", "c-3"]) {
    const t = threads.find((x) => x.fbId === id)!;
    assert.equal((await call("owner", "PUT", `/api/inbox/threads/${t.id}/notes`, { notes: "Likes boats" })).status, 200, "people can still write notes");
    const ai = await call("owner", "POST", `/api/inbox/threads/${t.id}/insight`, {});
    assert.equal(ai.status, 400);
    assert.match(ai.body.error, /doesn't read YouTube commenters/);
  }
  assert.deepEqual(await noted(), [...others, `${PAGE} UC-jon`, `${PAGE} UC-mara`].sort());

  // One of two old threads goes: the notes stay for the comment that is left. Then the last one goes, and the notes with it.
  await q("UPDATE inbox_threads SET last_activity_at = now() - interval '40 days' WHERE fb_id = 'c-1'");
  google.threads = [said("c-2", "UC-mara"), said("c-3", "UC-jon")];
  await read();
  assert.ok((await noted()).includes(`${PAGE} UC-mara`));
  await q("UPDATE inbox_threads SET last_activity_at = now() - interval '40 days' WHERE fb_id = 'c-2'");
  google.threads = [said("c-3", "UC-jon")];
  await read();
  assert.deepEqual(await noted(), [...others, `${PAGE} UC-jon`].sort());

  assert.equal((await call("owner", "DELETE", `/api/pages/${PAGE}/youtube`)).status, 200);
  assert.deepEqual(await noted(), others, "disconnecting takes the notes");

  // The same when the daily job drops a channel it couldn't confirm.
  await connect();
  const t = (await read()).find((x) => x.fbId === "c-3")!;
  await call("owner", "PUT", `/api/inbox/threads/${t.id}/notes`, { notes: "Back again" });
  assert.ok((await noted()).includes(`${PAGE} UC-jon`));
  // The migration: descriptions the AI made earlier go, notes with a comment stay, notes without one go.
  await q("UPDATE inbox_person_notes SET chat_style = '{}', chat_style_at = now(), insight_at = now()");
  await q(youtubeNotesMigration);
  const after = await q<{ person_id: string; styled: boolean }>("SELECT person_id, chat_style IS NOT NULL AS styled FROM inbox_person_notes ORDER BY person_id");
  assert.deepEqual(after.map((r) => [r.person_id, r.styled]), [["1234567890", true], ["UC-jon", false]]);
  await q("UPDATE youtube_channels SET checked_at = now() - interval '30 days', tried_at = now()");
  await cron();
  assert.deepEqual(await noted(), [`${PAGE} 1234567890`]);
  await q("DELETE FROM inbox_person_notes");
});

test("Home's YouTube band: totals for every channel, the last 28 days for one that gave the analytics permission", { skip }, async () => {
  const { last28 } = await import("./analytics.js");
  const [MANAGE, NUMBERS] = ["https://www.googleapis.com/auth/youtube.force-ssl", "https://www.googleapis.com/auth/yt-analytics.readonly"];
  const numbers = (who = "owner", page = PAGE) => call(who, "GET", `/api/pages/${page}/youtube/numbers`);
  const stale = () => q("UPDATE youtube_channels SET numbers_at = now() - interval '2 hours'");

  // No channel: nothing to show. Not the super admin: no answer.
  assert.deepEqual((await numbers()).body, { channel: null, reconnect: false, subscribers: null, totalViews: 0, last28: null, canReconnect: false, daysFailed: false, asOf: null });
  await connect();
  assert.equal((await numbers("helper")).status, 403);
  assert.ok([403, 404].includes((await numbers("stranger")).status));

  // Wider access off: totals only, no reconnect offered, and Analytics is never asked.
  const basic = await numbers();
  assert.equal(basic.status, 200, basic.text);
  assert.deepEqual([basic.body.channel, basic.body.last28, basic.body.canReconnect, typeof basic.body.totalViews], [{ title: "Twin" }, null, false, "number"]);
  assert.equal(google.dayAsks.length, 0);
  // Switched on, not yet given: a reconnect would help.
  Object.assign(config.youtube, { fullAccess: true });
  assert.equal((await numbers()).body.canReconnect, true);

  // Given. YouTube has counted up to three days ago, and left one day out.
  google.scope = `${SCOPES} ${MANAGE} ${NUMBERS}`;
  await connect();
  const day = (ago: number) => new Date(Date.now() - ago * 86_400_000).toISOString().slice(0, 10);
  google.days = [];
  for (let ago = 58; ago >= 3; ago--) if (ago !== 10) google.days.push([day(ago), ago <= 30 ? 200 : 100, ago <= 30 ? 600 : 400, 5, 1]);
  const full = await numbers();
  assert.equal(full.status, 200, full.text);
  const ask = google.dayAsks.at(-1)!;
  assert.deepEqual([ask.get("ids"), ask.get("dimensions"), ask.get("metrics"), ask.get("endDate")], ["channel==UC1", "day", "views,estimatedMinutesWatched,subscribersGained,subscribersLost", day(0)]);
  const n = full.body.last28;
  assert.equal(n.series.length, 28);
  assert.deepEqual([n.series[0].day, n.series.at(-1).day], [day(30), day(3)]);
  assert.equal(n.series.find((s: { day: string }) => s.day === day(10)).value, 0, "a day YouTube left out counts as none");
  assert.deepEqual([n.views, n.watchMinutes, n.subscribers, n.averageViewSec], [{ value: 27 * 200, change: 92.9 }, { value: 27 * 600, change: 44.6 }, 27 * 4, 180]);
  assert.equal(full.body.canReconnect, false);

  // Kept for an hour: Home opened again asks nobody. Then asked again; when YouTube refuses, the last numbers stay.
  const asks = google.dayAsks.length;
  assert.deepEqual((await numbers()).body.last28, n);
  assert.equal(google.dayAsks.length, asks);
  await stale();
  google.dayError = { status: 403, reason: "quotaExceeded" };
  const old = await numbers();
  assert.equal(old.status, 200);
  assert.deepEqual(old.body.last28, n);
  assert.equal(google.dayAsks.length, asks + 1);
  assert.equal(old.body.daysFailed, false, "days read earlier stay, so nothing is missing");
  // Nothing kept and only the days are refused (the Analytics API is off for the app): the totals still show, and nothing is kept.
  await q("UPDATE youtube_channels SET numbers = NULL, numbers_at = NULL");
  google.dayError = { status: 403, reason: "accessNotConfigured" };
  const partial = await numbers();
  assert.equal(partial.status, 200, partial.text);
  assert.deepEqual([partial.body.last28, partial.body.daysFailed, partial.body.subscribers, typeof partial.body.totalViews, partial.body.canReconnect], [null, true, 12400, "number", false]);
  assert.equal((await one<{ numbers: unknown }>("SELECT numbers FROM youtube_channels"))!.numbers, null);
  // Asked again at once, and it works: the 28 days are back.
  google.dayError = null;
  const back = await numbers();
  assert.deepEqual([back.body.daysFailed, back.body.last28], [false, n]);
  // Nothing kept and YouTube refuses everything: said in words.
  await q("UPDATE youtube_channels SET numbers = NULL, numbers_at = NULL");
  google.totalsError = { status: 403, reason: "quotaExceeded" };
  const refused = await numbers();
  assert.equal(refused.status, 503);
  assert.match(refused.body.error, /daily limit/);
  google.totalsError = null;

  // A channel YouTube has counted nothing for yet: totals, and no 28 days.
  google.days = [];
  assert.equal((await numbers()).body.last28, null);
  assert.equal(last28([]), null);
  assert.deepEqual(last28([{ day: "2026-12-20", views: 0, minutesWatched: 0, gained: 0, lost: 2 }])!.views, { value: 0, change: null });
});

// ---- Through an AI app (aiApps/youtube.ts) ----
const YOUTUBE_SCOPES = ["pages:read", "pages:publish", "youtube:read", "youtube:publish", "youtube:manage", "youtube:delete"];
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(60, 7)]);
const FILM = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypisom"), VIDEO.subarray(12)]);
/** An AI app that is connected already; the sign-in has its own tests in gateway.test.ts. */
async function aiApp(o: { scopes?: string[]; toolsOff?: string[]; approveIn?: "chat" | "app"; pageIds?: string[] } = {}) {
  const { sha256 } = await import("../security.js");
  const token = `pma_test${++made}`;
  const { id } = (await one<{ id: string }>("INSERT INTO ai_connections (workspace_id, user_id, client_id, client_name, page_ids, scopes, tools_off, approve_in, connected_at) VALUES ($1, $2, 'https://claude.ai/x', 'Claude', $3, $4, $5, $6, now()) RETURNING id", [
    FIRST_WORKSPACE, OWNER, o.pageIds ?? [PAGE], o.scopes ?? YOUTUBE_SCOPES, o.toolsOff ?? [], o.approveIn ?? "chat",
  ]))!;
  await q("INSERT INTO ai_tokens (token_hash, connection_id, kind, expires_at) VALUES ($1, $2, 'access', now() + interval '1 hour')", [sha256(token), id]);
  const use = async (name: string, args: object = {}) => {
    const r = await app.inject({
      method: "POST", url: "/api/mcp", payload: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: { page_id: PAGE, ...args } } },
      headers: { authorization: `Bearer ${token}`, accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18" },
    });
    assert.equal(r.statusCode, 200, r.body);
    const { result } = JSON.parse(r.body.includes("data:") ? r.body.split("\n").find((l) => l.startsWith("data:"))!.slice(5) : r.body);
    assert.ok(result, r.body);
    const text = result.content[0].text as string;
    // Anything a test reads out of an answer is up to that test.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return { error: !!result.isError, text, card: result._meta?.["page-manager/card"] as any, out: (text.startsWith("{") ? JSON.parse(text) : null) as any };
  };
  /** Prepares it, then says yes in the chat. */
  const yes = async (name: string, args: object = {}) => {
    const p = await use(name, args);
    assert.equal(p.out?.status, "waiting", p.text);
    return use("confirm_action", { approval_id: p.out.approval_id, tool: name });
  };
  return { id, use, yes };
}
/** A channel that gave everything. */
async function wide() {
  Object.assign(config.youtube, { fullAccess: true });
  google.scope = `${SCOPES} https://www.googleapis.com/auth/youtube.force-ssl https://www.googleapis.com/auth/yt-analytics.readonly`;
  await connect();
}
const details = { title: "On YouTube", description: "Hello", tags: ["boat"], visibility: "public", made_for_kids: false, synthetic_media: true };

test("an AI app needs YouTube's own permissions, and reads the channel with them", { skip }, async () => {
  await wide();
  google.library = [{ id: "vid-12345", title: "The Last Boat", tags: ["sea"], views: "12" }];
  const old = await aiApp({ scopes: ["pages:read", "pages:publish", "pages:manage", "pages:delete"] });
  for (const [name, args] of [["youtube_get_channel", {}], ["youtube_list_videos", {}], ["youtube_publish_video", { upload_id: "x", ...details }], ["youtube_delete_video", { youtube_id: "vid-12345" }]] as const) {
    const r = await old.use(name, args);
    assert.ok(r.error && /isn't allowed/.test(r.text), `${name}: ${r.text}`);
  }
  assert.deepEqual(google.reads, []);

  const c = await aiApp();
  const channel = (await c.use("youtube_get_channel")).out;
  assert.deepEqual([channel.title, channel.can_change_videos_and_comments, channel.can_read_analytics], ["Twin", true, true]);
  assert.deepEqual((await c.use("youtube_list_videos")).out.videos.map((v: { youtube_id: string; views: number }) => [v.youtube_id, v.views]), [["vid-12345", 12]]);
  const v = (await c.use("youtube_get_video", { youtube_id: "vid-12345" })).out;
  assert.deepEqual([v.title, v.tags, v.made_for_kids, v.synthetic_media], ["The Last Boat", ["sea"], false, true]);
  assert.equal((await c.use("youtube_get_analytics")).out.subscribers, 12400);
  // Another Page, one without a channel, and a workspace where YouTube is off.
  assert.match((await c.use("youtube_list_videos", { page_id: PAGE2 })).text, /no such Page/);
  assert.match((await (await aiApp({ pageIds: [PAGE2] })).use("youtube_list_videos", { page_id: PAGE2 })).text, /no YouTube channel/);
  config.youtube.workspaces = [];
  assert.match((await c.use("youtube_list_videos")).text, /isn't switched on/);
});

test("consent and settings offer YouTube's permissions only where it is switched on, and reading comes first", { skip }, async () => {
  const offered = async () => (await call("owner", "GET", "/api/ai-connections")).body.scopes.map((s: { id: string }) => s.id).filter((s: string) => s.startsWith("youtube:"));
  assert.equal((await offered()).length, 4);
  config.youtube.workspaces = [];
  assert.deepEqual(await offered(), []);
  const c = await aiApp({ scopes: ["pages:read"] });
  const set = async (scopes: string[]) => (await call("owner", "PATCH", `/api/ai-connections/${c.id}`, { scopes })).body.scopes;
  assert.deepEqual(await set(["youtube:delete", "youtube:manage"]), ["pages:read"]);
  assert.deepEqual(await set(["youtube:read", "youtube:manage"]), ["pages:read", "youtube:read", "youtube:manage"]);
});

test("a large file goes up with a signed link, becomes a movie, and goes to YouTube alone after a yes", { skip }, async () => {
  await connect();
  const c = await aiApp({ scopes: ["youtube:read", "youtube:publish"] });
  const start = (await c.use("start_upload", { title: "Big film", file_name: "film.mp4", size_bytes: FILM.length, format: "reel" })).out;
  const finish = () => c.use("finish_upload", { transfer_id: start.transfer_id });
  assert.match((await finish()).text, /hasn't arrived/);
  const put = (bytes: Buffer, type = "video/mp4") => fetch(start.url, { method: start.method, headers: { "content-type": type }, body: new Uint8Array(bytes) });
  await put(FILM.subarray(0, 100));
  assert.match((await finish()).text, /isn't complete/);
  await put(VIDEO);
  assert.match((await finish()).text, /must be an MP4/);
  await put(FILM);
  const other = await aiApp();
  assert.match((await other.use("finish_upload", { transfer_id: start.transfer_id })).text, /no such upload/);
  const [a, b] = await Promise.all([finish(), finish()]);
  assert.equal(a.out.upload_id, b.out.upload_id, "one file, one movie");
  const id = a.out.upload_id as string;
  assert.equal((await one<{ n: number }>("SELECT count(*)::int AS n FROM batches"))!.n, 1);

  // Nothing leaves before the yes.
  const p = await c.use("youtube_publish_video", { upload_id: id, ...details });
  assert.equal(p.out.status, "waiting", p.text);
  assert.match(p.card.words, /YouTube only, not to Facebook/);
  await cron();
  assert.equal(sessions.length, 0);
  const done = await c.use("confirm_action", { approval_id: p.out.approval_id, tool: "youtube_publish_video" });
  assert.deepEqual([done.out.status, done.out.result.status], ["done", "queued"], done.text);
  assert.match((await c.use("youtube_publish_video", { upload_id: id, ...details })).text, /already on YouTube, or on its way/);
  // While it goes up, a Facebook post may not take its place.
  await q("UPDATE batches SET caption = 'A caption' WHERE id = $1", [id]);
  assert.equal((await post(id, ask())).status, 409);
  await cron();
  await cron();
  assert.deepEqual([sessions.length, sessions[0]!.meta.snippet.title, sessions[0]!.received], [1, "On YouTube", FILM.length]);
  assert.deepEqual(facebook.posts, []);
  const status = (await c.use("youtube_get_upload_status", { upload_id: id })).out.copy;
  assert.deepEqual([status.status, status.url], ["done", "https://www.youtube.com/watch?v=vid0"]);
  // The movie stays, and can still go to Facebook.
  assert.ok(files.has([...files.keys()].find((k) => k.startsWith("ai-uploads/"))!));
  assert.equal((await post(id)).status, 200);
  assert.equal(facebook.posts.length, 1);
  assert.equal((await one<{ youtube_id: string }>("SELECT youtube_id FROM youtube_uploads WHERE batch_id = $1", [id]))!.youtube_id, "vid0", "its YouTube copy is still known");
});

test("a file that was never finished is deleted after a day, and one that became a movie stays", { skip }, async () => {
  const { cleanUploads } = await import("../aiApps/uploads.js");
  const c = await aiApp();
  const send = async () => {
    const s = (await c.use("start_upload", { title: "Film", file_name: "film.mp4", size_bytes: FILM.length, format: "reel" })).out;
    await fetch(s.url, { method: "PUT", headers: { "content-type": "video/mp4" }, body: new Uint8Array(FILM) });
    return s.transfer_id as string;
  };
  const [kept] = [await send(), await send()];
  assert.equal((await c.use("finish_upload", { transfer_id: kept })).error, false);
  await cleanUploads();
  assert.equal(files.size, 2);
  await q("UPDATE ai_uploads SET created_at = now() - interval '25 hours'");
  await cleanUploads();
  assert.equal(files.size, 1);
  assert.deepEqual(await q("SELECT 1 FROM ai_uploads"), []);
  assert.match((await (await aiApp({ scopes: ["pages:read", "youtube:read"] })).use("start_upload", { title: "F", file_name: "f.mp4", size_bytes: 9, format: "reel" })).text, /isn't allowed/);
});

test("an image is sent with a signed link too, and serves as a thumbnail exactly as it was approved", { skip }, async () => {
  await wide();
  google.library = [{ id: "vid-12345", title: "The Last Boat" }];
  // Managing is enough for an image, but not for a video.
  const c = await aiApp({ scopes: ["pages:read", "youtube:read", "youtube:manage"] });
  const about = { file_type: "png", file_name: "Cover art.png", size_bytes: PNG.length };
  assert.match((await c.use("start_upload", { title: "F", file_name: "f.mp4", size_bytes: 9, format: "video" })).text, /may only send images/);
  assert.match((await c.use("start_upload", { ...about, size_bytes: 11 * 1024 ** 2 })).text, /up to 10 MB/);
  assert.match((await (await aiApp({ scopes: ["pages:read", "youtube:read"] })).use("start_upload", about)).text, /isn't allowed/);
  assert.match((await (await aiApp()).use("start_upload", { file_name: "f.mp4", size_bytes: 9 })).text, /needs `title` and `format`/);

  const start = (await c.use("start_upload", about)).out;
  assert.deepEqual(start.headers, { "Content-Type": "image/png" });
  const put = (bytes: Buffer) => fetch(start.url, { method: "PUT", headers: start.headers, body: new Uint8Array(bytes) });
  const finish = () => c.use("finish_upload", { transfer_id: start.transfer_id });
  assert.match((await finish()).text, /hasn't arrived/);
  await put(PNG.subarray(0, 20));
  assert.match((await finish()).text, /20 of 68 bytes/);
  await put(Buffer.alloc(PNG.length, 1));
  assert.match((await finish()).text, /must be a JPEG or PNG/);
  await put(PNG);
  const done = await finish();
  assert.deepEqual([done.out.type, done.out.bytes, done.out.upload_id], ["image/png", PNG.length, undefined], done.text);
  assert.equal((await finish()).out.image_id, done.out.image_id, "asked twice, the same image");
  assert.deepEqual(await q("SELECT 1 FROM batches"), [], "an image is no movie");

  // Only its own connection and its own Page may use it, and only one image goes into a thumbnail.
  const set = { youtube_id: "vid-12345", image_id: done.out.image_id };
  assert.match((await (await aiApp()).use("youtube_set_thumbnail", set)).text, /no such image/);
  await q("UPDATE ai_uploads SET page_id = $1", [PAGE2]);
  assert.match((await c.use("youtube_set_thumbnail", set)).text, /no such image/);
  await q("UPDATE ai_uploads SET page_id = $1", [PAGE]);
  assert.match((await c.use("youtube_set_thumbnail", { ...set, image_url: "https://files.example/t.png" })).text, /Give one of/);

  const p = await c.use("youtube_set_thumbnail", set);
  assert.equal(p.out.status, "waiting", p.text);
  assert.deepEqual(google.thumbnails, [], "nothing before the yes");
  // The link still works, but what was approved is a copy.
  await put(Buffer.concat([PNG.subarray(0, 8), Buffer.alloc(60, 9)]));
  const [m] = await q<{ path: string }>("SELECT path FROM ai_media");
  assert.deepEqual(files.get(m!.path)!.bytes, PNG);
  assert.equal((await c.use("confirm_action", { approval_id: p.out.approval_id, tool: "youtube_set_thumbnail" })).out.status, "done");
  assert.deepEqual(google.thumbnails, ["vid-12345"]);

  // After a day it is gone, file and row.
  const { cleanUploads } = await import("../aiApps/uploads.js");
  await q("UPDATE ai_uploads SET created_at = now() - interval '25 hours'");
  assert.match((await c.use("youtube_set_thumbnail", set)).text, /more than a day old/);
  await cleanUploads();
  assert.deepEqual([[...files.keys()].filter((k) => k.startsWith("ai-uploads/")), await q("SELECT 1 FROM ai_uploads")], [[], []]);
});

test("a video brings its thumbnail along: one upload, and the movie has the picture before anything is published", { skip }, async () => {
  const c = await aiApp();
  const about = { title: "Film", file_name: "film.mp4", size_bytes: FILM.length, format: "video", thumbnail: { file_name: "Cover art.png", size_bytes: PNG.length, file_type: "png" } };
  assert.match((await c.use("start_upload", { file_type: "png", file_name: "p.png", size_bytes: PNG.length, thumbnail: about.thumbnail })).text, /Only a video takes a `thumbnail`/);
  const start = (await c.use("start_upload", about)).out;
  assert.deepEqual([start.headers, start.thumbnail.headers, start.thumbnail.url !== start.url], [{ "Content-Type": "video/mp4" }, { "Content-Type": "image/png" }, true]);
  const put = (to: { url: string; headers: Record<string, string> }, bytes: Buffer) => fetch(to.url, { method: "PUT", headers: to.headers, body: new Uint8Array(bytes) });
  const finish = () => c.use("finish_upload", { transfer_id: start.transfer_id });

  // Without its thumbnail there is no movie yet: it would go out without one.
  await put(start, FILM);
  assert.match((await finish()).text, /thumbnail hasn't arrived/);
  await put(start.thumbnail, Buffer.alloc(PNG.length, 1));
  assert.match((await finish()).text, /thumbnail must be a JPEG or PNG/);
  assert.deepEqual(await q("SELECT 1 FROM batches"), []);
  await put(start.thumbnail, PNG);
  const [a, b] = await Promise.all([finish(), finish()]);
  assert.equal(a.out.upload_id, b.out.upload_id, a.text + b.text);
  assert.match(a.out.thumbnail, /on the movie/);
  const movies = await q<{ id: string; thumb_path: string; thumb_name: string }>("SELECT id, thumb_path, thumb_name FROM batches");
  assert.equal(movies.length, 1, "one file, one movie");
  const movie = movies[0]!;
  assert.ok(movie.thumb_path.startsWith(`batches/${movie.id}/`), movie.thumb_path);
  assert.deepEqual([files.get(movie.thumb_path)!.bytes, files.get(movie.thumb_path)!.type, movie.thumb_name], [PNG, "image/png", "Cover art.png"]);
  // The movie's picture is a copy: the link still works, but can't swap it, and only the copy and the video are left.
  await put(start.thumbnail, Buffer.concat([PNG.subarray(0, 8), Buffer.alloc(60, 9)]));
  assert.deepEqual(files.get(movie.thumb_path)!.bytes, PNG);
  assert.equal((await c.use("list_uploads")).out.uploads[0].has_thumbnail, true);

  // Publishing needs no thumbnail, and the card shows the movie's own.
  const p = await c.use("publish_video", { upload_id: movie.id, title: "Film", message: "A caption" });
  assert.equal(p.out.status, "waiting", p.text);
  assert.deepEqual(p.card.pictures.map((u: string) => new URL(u).pathname.split("/b/")[1] ?? new URL(u).pathname), [movie.thumb_path].map((k) => k), p.card.pictures.join());
});

test("several files go up in one call, count once each with a thumbnail free, and a full hour says how long to wait", { skip }, async () => {
  const c = await aiApp({ pageIds: [PAGE, PAGE2] });
  const film = { title: "Film", file_name: "film.mp4", size_bytes: FILM.length, format: "reel", thumbnail: { file_name: "t.png", size_bytes: PNG.length, file_type: "png" } };
  const picture = { file_type: "png", file_name: "p.png", size_bytes: PNG.length };
  assert.match((await c.use("start_upload", { ...picture, files: [picture] })).text, /either `files`/);
  assert.match((await c.use("start_upload", {})).text, /needs `file_name` and `size_bytes`/);
  const key = `ai-upload:${c.id}`;
  const used = async () => (await one<{ n: number }>("SELECT count(*)::int AS n FROM login_attempts WHERE key = $1", [key]))!.n;

  const { uploads } = (await c.use("start_upload", { files: [film, picture] })).out;
  assert.deepEqual([uploads.length, uploads[0].file_name, !!uploads[0].thumbnail, uploads[1].headers, await used()], [2, "film.mp4", true, { "Content-Type": "image/png" }, 2]);
  const put = (to: { url: string; headers: Record<string, string> }, bytes: Buffer) => fetch(to.url, { method: "PUT", headers: to.headers, body: new Uint8Array(bytes) });
  await Promise.all([put(uploads[0], FILM), put(uploads[0].thumbnail, PNG), put(uploads[1], PNG)]);
  const none = "00000000-0000-4000-8000-000000000000";
  assert.match((await c.use("finish_upload", {})).text, /either `transfer_id` or `transfer_ids`/);
  const { results } = (await c.use("finish_upload", { transfer_ids: [uploads[0].transfer_id, uploads[1].transfer_id, none] })).out;
  assert.deepEqual(results.map((r: Record<string, unknown>) => [r.transfer_id, !!r.upload_id, !!r.image_id, !!r.error]), [[uploads[0].transfer_id, true, false, false], [uploads[1].transfer_id, false, true, false], [none, false, false, true]]);

  // An image serves every Page of its connection, and none outside it.
  const image_ids = [results[1].image_id];
  assert.doesNotMatch((await c.use("publish_photo", { page_id: PAGE2, message: "Hello", image_ids })).text, /no such image/);
  await q("UPDATE ai_uploads SET page_id = '7999999999' WHERE format = 'image'");
  assert.match((await c.use("publish_photo", { message: "Hello", image_ids })).text, /no such image in this connection/);

  // All of a call's files fit, or none is started.
  await q("INSERT INTO login_attempts (key, at) SELECT $1, now() - interval '50 minutes' FROM generate_series(1, 57)", [key]);
  const full = await c.use("start_upload", { files: [film, picture] });
  assert.ok(full.error);
  assert.match(full.text, /Only 60 files can be sent an hour, and these 2 don't fit\. There is room again in about 10 minutes/);
  assert.equal(await used(), 59);
  assert.equal((await c.use("start_upload", picture)).error, false);
  assert.match((await c.use("start_upload", picture)).text, /this one doesn't fit/);
});

test("when storage doesn't answer, finish_upload says what to do, and trying again makes one movie", { skip }, async () => {
  const c = await aiApp();
  const start = (await c.use("start_upload", { title: "Film", file_name: "film.mp4", size_bytes: FILM.length, format: "reel" })).out;
  await fetch(start.url, { method: "PUT", headers: start.headers, body: new Uint8Array(FILM) });
  const finish = () => c.use("finish_upload", { transfer_id: start.transfer_id });
  const working = globalThis.fetch;
  try {
    // What Node throws when no address answers: an error without any words.
    globalThis.fetch = async () => { throw new AggregateError([], ""); };
    const r = await finish();
    assert.ok(r.error);
    assert.match(r.text, /isn't lost: call finish_upload again with the same transfer_id/);
  } finally {
    globalThis.fetch = working;
  }
  const [a, b] = [await finish(), await finish()];
  assert.ok(a.out.upload_id, a.text);
  assert.equal(a.out.upload_id, b.out.upload_id);
  assert.equal((await one<{ n: number }>("SELECT count(*)::int AS n FROM batches"))!.n, 1);
});

test("a movie for YouTube alone can have a time, be stopped, and is refused once it changed", { skip }, async () => {
  await connect();
  const c = await aiApp();
  const id = await movie();
  assert.match((await c.use("youtube_publish_video", { upload_id: id, ...details, visibility: "unlisted", scheduled_for: inHours(5) })).text, /has to be public/);
  assert.match((await c.use("youtube_publish_video", { upload_id: id, ...details, scheduled_for: inHours(0.05) })).text, /minutes/);
  const at = inHours(5);
  assert.equal((await c.yes("youtube_publish_video", { upload_id: id, ...details, scheduled_for: at })).out.status, "done");
  google.onPart = () => new Response(null, { status: 503 });
  await cron();
  assert.deepEqual([sessions[0]!.meta.status.privacyStatus, sessions[0]!.meta.status.publishAt], ["private", at]);
  const stop = await c.yes("youtube_cancel_upload", { upload_id: id });
  assert.equal(stop.out.result.status, "stopped", stop.text);
  assert.ok(stored(id), "the movie keeps its file: it is still in Uploads");
  // Sent afresh after the stop; then its file is replaced before the yes.
  google.onPart = null;
  const p = await c.use("youtube_publish_video", { upload_id: id, ...details });
  files.set("batches/other.mp4", { bytes: VIDEO, type: "video/mp4" });
  await q("UPDATE batches SET video_path = 'batches/other.mp4' WHERE id = $1", [id]);
  const r = await c.use("confirm_action", { approval_id: p.out.approval_id, tool: "youtube_publish_video" });
  assert.equal(r.out.status, "failed");
  assert.match(r.out.error, /changed or posted/);
  assert.equal(sessions.length, 1);
});

test("a failed upload of a movie for YouTube alone is tried again through the app", { skip }, async () => {
  await connect();
  const c = await aiApp();
  const id = await movie();
  await c.yes("youtube_publish_video", { upload_id: id, ...details });
  assert.match((await c.use("youtube_retry_upload", { upload_id: id })).text, /Only an upload that failed/);
  await q("UPDATE youtube_uploads SET status = 'failed', error = 'x'");
  assert.equal((await c.yes("youtube_retry_upload", { upload_id: id })).out.result.status, "queued");
  await cron();
  await cron();
  assert.equal((await c.use("youtube_get_upload_status", { upload_id: id })).out.copy.status, "done");
});

test("a video on the Page goes to YouTube too, from Facebook's copy", { skip }, async () => {
  await connect();
  const c = await aiApp();
  const p = await c.use("youtube_publish_video", { video_id: "4001", ...details });
  assert.match(p.card.words, /Facebook's compressed copy/);
  assert.equal((await c.use("confirm_action", { approval_id: p.out.approval_id, tool: "youtube_publish_video" })).out.status, "done");
  await cron();
  await cron();
  assert.equal(sessions.length, 1);
  assert.equal((await c.use("youtube_get_upload_status")).out.uploads[0].video_id, "4001");
  assert.match((await c.use("youtube_publish_video", { video_id: "4001", upload_id: "x", ...details })).text, /either/);
});

test("a video for YouTube brings its thumbnail in the same request, now or at a set time, with one yes", { skip }, async () => {
  const { cleanMedia, useFetcher } = await import("../aiApps/media.js");
  let picture = PNG;
  useFetcher(async () => picture);
  const thumbnail_url = "https://files.example/t.png";
  const kept = () => [...files.keys()].filter((k) => k.startsWith("ai-media/"));
  try {
    await connect();
    // Changing thumbnails later is another permission: publishing is enough for the one that comes along.
    const c = await aiApp({ scopes: ["pages:read", "youtube:read", "youtube:publish"] });
    const id = await movie({ thumb: "image/jpeg" });
    const at = inHours(5);
    const p = await c.use("youtube_publish_video", { upload_id: id, ...details, scheduled_for: at, thumbnail_url });
    assert.equal(p.out.status, "waiting", p.text);
    assert.equal(p.card.pictures.length, 1, "the card shows it before the yes");
    assert.match(p.card.words, /Thumbnail: the picture shown here/);
    assert.equal((await c.use("confirm_action", { approval_id: p.out.approval_id, tool: "youtube_publish_video" })).out.status, "done");
    // The request is settled, so its files go, but not the one the upload still needs.
    await cleanMedia();
    assert.equal(kept().length, 1);
    await cron();
    assert.equal(kept().length, 1);
    await cron();
    assert.deepEqual([sessions[0]!.meta.status.publishAt, google.thumbnails, google.pictures[0]], [at, ["vid0"], PNG]);
    assert.deepEqual([kept(), files.has(`batches/${id}/t`)], [[], true], "it is deleted once used; the movie keeps its own");
    assert.equal((await q("SELECT 1 FROM ai_actions WHERE connection_id = $1", [c.id])).length, 1, "one request for both");

    // A video that is on the Page already.
    assert.equal((await c.yes("youtube_publish_video", { video_id: "4001", ...details, thumbnail_url })).out.status, "done");
    await cron();
    await cron();
    assert.deepEqual([google.thumbnails, kept()], [["vid0", "vid1"], []]);

    // Stopped before it is up: the picture goes too.
    const other = await movie();
    await c.yes("youtube_publish_video", { upload_id: other, ...details, thumbnail_url });
    assert.equal(kept().length, 1);
    await c.yes("youtube_cancel_upload", { upload_id: other });
    assert.deepEqual(kept(), []);
    // Tried again after a failure: it is still there.
    await c.yes("youtube_publish_video", { upload_id: other, ...details, thumbnail_url });
    await q("UPDATE youtube_uploads SET status = 'failed' WHERE batch_id = $1", [other]);
    await cron();
    assert.equal(kept().length, 1);
    await c.yes("youtube_retry_upload", { upload_id: other });
    await cron();
    await cron();
    assert.deepEqual([google.thumbnails.length, kept()], [3, []]);

    // Without one, what YouTube will show is said.
    const plain = await c.use("youtube_publish_video", { upload_id: await movie(), ...details });
    assert.match(plain.card.words, /Thumbnail: a frame YouTube picks\n/);
    assert.match((await c.use("youtube_publish_video", { upload_id: await movie({ thumb: "image/jpeg" }), ...details })).card.words, /Thumbnail: the video's own/);
    assert.match((await c.use("youtube_publish_video", { upload_id: await movie(), ...details, thumbnail_url, thumbnail_id: "3f0d3c1e-8a57-4c55-9d0e-2f6b1a7c9e10" })).text, /Give one of `thumbnail`/);
  } finally {
    useFetcher(null);
  }
});

test("an AI app without the daily cap goes past the workspace's 10, never past Google's 100, and leaves the 10 to others", { skip }, async () => {
  await connect();
  const day = "(now() AT TIME ZONE 'America/Los_Angeles')::date";
  const used = () => one("SELECT uploads, uncapped FROM youtube_daily_use WHERE workspace_id = $1", [FIRST_WORKSPACE]);
  await q(`INSERT INTO youtube_daily_use VALUES (${day}, $1, $2)`, [FIRST_WORKSPACE, WORKSPACE_UPLOADS_PER_DAY - 1]);
  const c = await aiApp();
  const settings = (patch: object) => call("owner", "PATCH", `/api/ai-connections/${c.id}`, patch);
  assert.equal((await settings({ noDailyCap: true })).body.noDailyCap, true);
  const [alone, both] = [await movie(), await movie()];
  await c.yes("youtube_publish_video", { upload_id: alone, ...details });
  await c.yes("publish_reel", { upload_id: both, title: "Both", message: "Watch this", youtube: { visibility: "public", made_for_kids: false, synthetic_media: false } });
  await c.yes("youtube_publish_video", { video_id: "4001", ...details });
  await cron();
  await cron();
  assert.equal(sessions.length, 3);
  assert.deepEqual(await used(), { uploads: WORKSPACE_UPLOADS_PER_DAY + 2, uncapped: 3 });
  // The one left of the 10 is still there for the app's own screens, and then they are used.
  for (const id of [await movie(), await movie()]) await post(id, ask());
  await cron();
  await cron();
  assert.equal(sessions.length, 4);

  // A passing fault gives it back to where it came from.
  google.openError = { status: 503, reason: "backendError" };
  await c.yes("youtube_publish_video", { upload_id: await movie(), ...details });
  await cron();
  assert.deepEqual(await used(), { uploads: WORKSPACE_UPLOADS_PER_DAY + 3, uncapped: 3 });
  google.openError = null;
  await q("DELETE FROM youtube_uploads");

  // Google's own number holds for everyone.
  await q(`INSERT INTO youtube_daily_use VALUES (${day}, $1, $2)`, [OTHER_WORKSPACE, APP_UPLOADS_PER_DAY]);
  const last = await movie();
  await c.yes("youtube_publish_video", { upload_id: last, ...details });
  await cron();
  assert.match((await copy(last)).note, /in this app are used/);
  assert.equal(sessions.length, 4);
  await q("DELETE FROM youtube_daily_use WHERE workspace_id = $1", [OTHER_WORKSPACE]);

  // Taken back between the request and the yes: the cap counts again.
  const late = await movie();
  const p = await c.use("youtube_publish_video", { upload_id: late, ...details });
  assert.equal((await settings({ noDailyCap: false })).body.noDailyCap, false);
  await c.use("confirm_action", { approval_id: p.out.approval_id, tool: "youtube_publish_video" });
  await cron();
  assert.match((await copy(late)).note, /This workspace's/);
  // It goes with the permission to publish there, and isn't back when that is.
  await settings({ noDailyCap: true });
  assert.equal((await settings({ scopes: ["pages:read", "youtube:read"] })).body.noDailyCap, false);
  assert.equal((await settings({ scopes: YOUTUBE_SCOPES })).body.noDailyCap, false);
  assert.equal((await settings({ scopes: ["pages:read"], noDailyCap: true })).body.noDailyCap, false);
});

test("a thumbnail YouTube wouldn't take is refused before the yes, for Facebook and YouTube together too", { skip }, async () => {
  const { useFetcher } = await import("../aiApps/media.js");
  useFetcher(async () => Buffer.concat([PNG, Buffer.alloc(3 * 1024 ** 2)]));
  const thumbnail_url = "https://files.example/t.png";
  try {
    await connect();
    const c = await aiApp();
    const id = await movie({ thumb: "image/jpeg" });
    const youtube = { visibility: "public", made_for_kids: false, synthetic_media: false };
    const both = { upload_id: id, title: "Night song", message: "Watch this" };
    assert.match((await c.use("youtube_publish_video", { upload_id: id, ...details, thumbnail_url })).text, /up to 2 MB/);
    assert.match((await c.use("publish_reel", { ...both, thumbnail_url, youtube })).text, /up to 2 MB/);
    assert.deepEqual(await q("SELECT 1 FROM ai_actions WHERE connection_id = $1 AND status = 'waiting'", [c.id]), []);
    // Facebook alone takes it.
    assert.equal((await c.use("publish_reel", { ...both, thumbnail_url })).out.status, "waiting");
    // The movie's own doesn't stop the post, but the person reads what YouTube will show.
    assert.match((await c.use("publish_reel", { ...both, youtube })).card.words, /Also on YouTube\nThumbnail: the video's own/);
    files.set(`batches/${id}/t`, { bytes: Buffer.alloc(3 * 1024 ** 2, 1), type: "image/jpeg" });
    assert.match((await c.use("publish_reel", { ...both, title: "Night song 2", youtube })).card.words, /a frame YouTube picks, because the video's own isn't a JPEG or PNG up to 2 MB/);
  } finally {
    useFetcher(null);
  }
});

test("publish_reel takes a thumbnail and posts to YouTube too, with both permissions", { skip }, async () => {
  const { useFetcher } = await import("../aiApps/media.js");
  useFetcher(async () => PNG);
  try {
    await connect();
    const id = await movie({ thumb: "image/jpeg" });
    const args = { upload_id: id, title: "Night song", message: "Watch this", thumbnail_url: "https://files.example/t.png", youtube: { tags: ["sea"], visibility: "public", made_for_kids: false, synthetic_media: true } };
    assert.match((await (await aiApp({ scopes: ["pages:read", "pages:publish"] })).use("publish_reel", args)).text, /may not post to YouTube/);
    assert.match((await (await aiApp({ toolsOff: ["youtube_publish_video"] })).use("publish_reel", args)).text, /turned posting to YouTube off/);
    const c = await aiApp();
    // The permission is taken away between the question and the yes.
    const p = await c.use("publish_reel", args);
    assert.equal(p.out.status, "waiting", p.text);
    assert.equal(p.card.pictures.length, 1);
    assert.match(p.card.words, /Also on YouTube[\s\S]*Night song/);
    const confirm = () => c.use("confirm_action", { approval_id: p.out.approval_id, tool: "publish_reel" });
    await q("UPDATE ai_connections SET tools_off = '{youtube_publish_video}' WHERE id = $1", [c.id]);
    assert.match((await confirm()).text, /turned posting to YouTube off/);
    assert.deepEqual(facebook.posts, []);
    await q("UPDATE ai_connections SET tools_off = '{}' WHERE id = $1", [c.id]);
    const r = await confirm();
    assert.equal(r.out.status, "done", r.text);
    assert.ok(r.out.result.youtube, "the answer says it goes to YouTube too");
    assert.equal(facebook.posts.length, 1);
    assert.ok(!files.has(`batches/${id}/t`), "the thumbnail it had is gone");
    const b = (await one<{ thumb_path: string }>("SELECT thumb_path FROM batches WHERE id = $1", [id]))!;
    assert.deepEqual(files.get(b.thumb_path)!.bytes, PNG);
    await cron();
    await cron();
    assert.deepEqual([sessions[0]!.meta.snippet.title, sessions[0]!.meta.snippet.tags], ["Night song", ["sea"]]);
    assert.deepEqual(google.thumbnails, ["vid0"]);
    // Asked for without YouTube, nothing goes there.
    const plain = await movie();
    assert.equal((await c.yes("publish_reel", { upload_id: plain, title: "Plain", message: "Watch this" })).out.status, "done");
    assert.equal((await one<{ n: number }>("SELECT count(*)::int AS n FROM youtube_uploads WHERE batch_id = $1", [plain]))!.n, 0);
  } finally {
    useFetcher(null);
  }
});

test("an AI app changes only what was approved on a channel video, its time and answers included", { skip }, async () => {
  await wide();
  google.library = [{ id: "vid-12345", title: "Old", description: "Words", privacy: "private", tags: ["sea"] }, { id: "vid-public", title: "Out" }, { id: "vid-theirs", owner: "UC9" }];
  const c = await aiApp();
  const at = new Date(Math.ceil((Date.now() + 5 * 3600_000) / 1000) * 1000).toISOString();
  assert.match((await c.use("youtube_update_video", { youtube_id: "vid-12345" })).text, /Say what to change/);
  assert.equal((await c.use("youtube_update_video", { youtube_id: "vid-theirs", title: "Mine" })).error, true);
  assert.match((await c.use("youtube_update_video", { youtube_id: "vid-public", publish_at: at })).text, /already public/);
  const p = await c.use("youtube_update_video", { youtube_id: "vid-12345", publish_at: at, made_for_kids: true, synthetic_media: false });
  assert.match(p.card.words, /Goes public[\s\S]*Made for kids: Yes \(now No\)/);
  assert.equal(google.changes.length, 0);
  // Someone gives it another title meanwhile: the approved change leaves that alone.
  google.library[0]!.title = "Newer";
  assert.equal((await c.use("confirm_action", { approval_id: p.out.approval_id, tool: "youtube_update_video" })).out.status, "done");
  const sent = google.changes[0]!;
  assert.deepEqual([sent.snippet.title, sent.snippet.tags, sent.status.privacyStatus, sent.status.publishAt, sent.status.selfDeclaredMadeForKids, sent.status.containsSyntheticMedia], ["Newer", ["sea"], "private", at, true, false]);
  // The title alone keeps the time; null takes it away.
  await c.yes("youtube_update_video", { youtube_id: "vid-12345", title: "Third" });
  assert.equal(google.changes[1]!.status.publishAt, at);
  await c.yes("youtube_update_video", { youtube_id: "vid-12345", publish_at: null });
  assert.equal(google.changes[2]!.status.publishAt, undefined);
  // YouTube says no: nothing changed. No answer: nobody knows, so it isn't called a failure.
  google.changeError = { status: 400, reason: "invalidPublishAt" };
  assert.deepEqual((await c.yes("youtube_update_video", { youtube_id: "vid-12345", title: "X" })).out.status, "failed");
  google.changeError = { status: 503, reason: "backendError" };
  const r = await c.yes("youtube_update_video", { youtube_id: "vid-12345", title: "Y" });
  assert.equal(r.out.status, "unknown", r.text);
  assert.match(r.out.error, /^YouTube didn't confirm/);
});

test("deleting a channel video is approved in Page Manager only, and the log keeps nothing YouTube told us", { skip }, async () => {
  await wide();
  google.library = [{ id: "vid-12345", title: "Secret title" }];
  const c = await aiApp();
  const p = await c.use("youtube_delete_video", { youtube_id: "vid-12345" });
  assert.equal(p.card, undefined, "no card offers it");
  assert.match(p.out.next_step, /approve\//);
  assert.ok(!p.out.summary.includes("Secret"));
  assert.equal((await c.use("confirm_action", { approval_id: p.out.approval_id, tool: "youtube_delete_video" })).out.status, "waiting");
  assert.deepEqual(google.deleted, []);
  assert.match((await call("owner", "GET", `/api/ai-actions/${p.out.approval_id}`)).body.input.message, /Secret title/);
  const r = await call("owner", "POST", `/api/ai-actions/${p.out.approval_id}/approve`, {});
  assert.equal(r.body.status, "done", r.text);
  assert.deepEqual(google.deleted, ["vid-12345"]);
  assert.ok(!(await call("owner", "GET", `/api/ai-actions/${p.out.approval_id}`)).text.includes("Secret"));
  const { forgetMessages } = await import("../aiApps/actions.js");
  await forgetMessages();
  assert.ok(!JSON.stringify(await q("SELECT * FROM ai_actions WHERE id = $1", [p.out.approval_id])).includes("Secret"));
});

test("an AI app sets a channel video's thumbnail and answers a comment once, after a yes", { skip }, async () => {
  const { useFetcher } = await import("../aiApps/media.js");
  await wide();
  google.library = [{ id: "vid-12345", title: "The Last Boat" }];
  google.threads = [{ video: "vid-12345", comments: [{ id: "c-new", by: "UC-mara", name: "@mara.films", text: "Is there a part two?", at: new Date(Date.now() - 120_000).toISOString() }] }];
  const c = await aiApp();
  try {
    let picture = Buffer.concat([PNG, Buffer.alloc(3 * 1024 ** 2)]);
    useFetcher(async () => picture);
    const image_url = "https://files.example/t.png";
    assert.match((await c.use("youtube_set_thumbnail", { youtube_id: "vid-12345", image_url })).text, /up to 2 MB/);
    picture = PNG;
    assert.equal((await c.yes("youtube_set_thumbnail", { youtube_id: "vid-12345", image_url })).out.status, "done");
    assert.deepEqual(google.thumbnails, ["vid-12345"]);
  } finally {
    useFetcher(null);
  }
  const [first] = (await c.use("youtube_get_comments", { waiting_only: true })).out.comments;
  assert.deepEqual([first.last_text, first.waits_for_reply], ["Is there a part two?", true]);
  assert.equal((await c.use("youtube_get_comments", { comment_id: first.comment_id })).out.messages.length, 1);
  const reply = { comment_id: first.comment_id, message: "Yes, in March." };
  const p = await c.use("youtube_reply_to_comment", reply);
  assert.match(p.card.words, /Is there a part two\?[\s\S]*Yes, in March\./);
  assert.deepEqual(google.sent, []);
  assert.equal((await c.use("confirm_action", { approval_id: p.out.approval_id, tool: "youtube_reply_to_comment" })).out.status, "done");
  assert.deepEqual(google.sent, [{ parentId: "c-new", text: "Yes, in March." }]);
  assert.equal((await c.use("youtube_reply_to_comment", reply)).out.status, "done", "the same reply again gives back the first one's result");
  assert.equal(google.sent.length, 1);
  assert.deepEqual((await c.use("youtube_get_comments", { waiting_only: true })).out.comments, []);
});

test("an AI app changes the channel's settings without losing the others, old beside new", { skip }, async () => {
  await wide();
  const held = { description: "Old words", keywords: 'sea "night boat"', defaultLanguage: "fil", country: "PH", unsubscribedTrailer: "vid-trailer", trackingAnalyticsAccountId: "UA-1" };
  google.channel = { id: "UC1", title: "Twin", branding: { ...held }, banner: "https://yt3.test/old" };
  assert.match((await (await aiApp({ scopes: ["pages:read"] })).use("youtube_get_channel_settings")).text, /isn't allowed/);
  assert.match((await (await aiApp({ scopes: ["pages:read", "youtube:read"] })).use("youtube_update_channel", { description: "x" })).text, /isn't allowed/);
  assert.match((await (await aiApp({ toolsOff: ["youtube_update_channel"] })).use("youtube_update_channel", { description: "x" })).text, /turned this tool off/);
  const c = await aiApp();
  const now = (await c.use("youtube_get_channel_settings")).out;
  assert.deepEqual([now.name, now.description, now.keywords, now.country, now.language, now.banner_url], ["Twin", "Old words", ["sea", "night boat"], "PH", "fil", "https://yt3.test/old"]);
  assert.equal(now.only_on_youtube.url, "https://studio.youtube.com/channel/UC1/editing");
  assert.match((await c.use("youtube_update_channel", { page_id: PAGE2, description: "x" })).text, /no such Page/);
  assert.match((await c.use("youtube_update_channel", { description: "Old words", keywords: ["sea", "night boat"] })).text, /nothing to change/);
  assert.match((await c.use("youtube_update_channel", { country: "ZZ" })).text, /two-letter/);
  assert.match((await c.use("youtube_update_channel", { keywords: Array.from({ length: 9 }, (_, i) => `${i}${"k".repeat(70)}`) })).text, /up to 500/);

  const p = await c.use("youtube_update_channel", { description: "New words", keywords: ["sea", "big wave"] });
  assert.deepEqual(p.out.changes, [{ label: "Description", before: "Old words", after: "New words" }, { label: "Keywords", before: "sea, night boat", after: "sea, big wave" }]);
  assert.ok(!/Old|New/.test(p.out.summary));
  assert.deepEqual(google.settings, []);
  // Someone changes the country meanwhile: that stays.
  google.channel.branding!.country = "US";
  const r = await c.use("confirm_action", { approval_id: p.out.approval_id, tool: "youtube_update_channel" });
  assert.deepEqual([r.out.status, r.out.result.permalink], ["done", "https://www.youtube.com/channel/UC1"], r.text);
  assert.deepEqual(google.settings, [{ id: "UC1", brandingSettings: { channel: { ...held, country: "US", description: "New words", keywords: 'sea "big wave"' } } }]);
  const log = JSON.stringify((await call("owner", "GET", `/api/ai-actions/${p.out.approval_id}`)).body);
  assert.ok(!log.includes("Old words"), "what YouTube told us isn't kept");
  const { forgetMessages } = await import("../aiApps/actions.js");
  await forgetMessages();
  assert.ok(!JSON.stringify(await q("SELECT * FROM ai_actions WHERE id = $1", [p.out.approval_id])).includes("Old words"));

  // An empty value is taken away; a language that was never set is said to become English.
  await c.yes("youtube_update_channel", { country: null });
  assert.ok(!("country" in google.settings[1]!.brandingSettings.channel));
  google.channel.branding = {};
  const lang = (await c.use("youtube_update_channel", { description: "First" })).out.changes;
  assert.match(lang[1].after, /English \(en\)/);
});

test("a change to the channel stops for another channel, and an unclear answer isn't called a failure", { skip }, async () => {
  await connect();
  const c = await aiApp();
  assert.match((await c.use("youtube_update_channel", { description: "x" })).text, /connected for uploading only[\s\S]*Settings/);
  await wide();
  const prepare = async (description: string) => (await c.use("youtube_update_channel", { description })).out.approval_id;
  const confirm = async (id: string) => (await c.use("confirm_action", { approval_id: id, tool: "youtube_update_channel" })).out;
  const [first, second, third, fourth] = [await prepare("1"), await prepare("2"), await prepare("3"), await prepare("4")];
  google.brandingError = { status: 400, reason: "brandingValidationError" };
  assert.equal((await confirm(first)).status, "failed");
  google.brandingError = { status: 503, reason: "backendError" };
  const lost = await confirm(second);
  assert.deepEqual([lost.status, /^YouTube didn't confirm/.test(lost.error)], ["unknown", true]);
  google.brandingError = null;
  // The permission is for another channel by now.
  google.channel = { id: "UC2", title: "Other" };
  assert.equal((await confirm(third)).status, "failed");
  // And the Page has another one connected.
  await q("UPDATE youtube_channels SET channel_id = 'UC2'");
  assert.match((await confirm(fourth)).error, /Another channel is connected/);
  assert.deepEqual(google.settings, []);
});

test("a banner is checked, shown beside the old one, and set once", { skip }, async () => {
  const { useFetcher } = await import("../aiApps/media.js");
  await wide();
  google.channel = { id: "UC1", title: "Twin", banner: "https://yt3.test/old" };
  const png = (width: number, height: number, size = 100) => {
    const b = Buffer.concat([PNG, Buffer.alloc(size)]);
    b.writeUInt32BE(width, 16);
    b.writeUInt32BE(height, 20);
    return b;
  };
  let picture = png(1280, 720);
  const old = png(2048, 1152, 50);
  useFetcher(async (address) => (String(address).includes("yt3.test") ? old : picture));
  try {
    const c = await aiApp();
    const image_url = "https://files.example/b.png";
    assert.match((await c.use("youtube_set_banner", { image_url })).text, /This picture is 1280 x 720/);
    picture = png(2560, 1600);
    assert.match((await c.use("youtube_set_banner", { image_url })).text, /16:9/);
    picture = png(2560, 1440, 6 * 1024 ** 2);
    assert.match((await c.use("youtube_set_banner", { image_url })).text, /up to 6 MB/);
    picture = png(2560, 1440);
    const p = await c.use("youtube_set_banner", { image_url });
    assert.equal(p.out?.status, "waiting", p.text);
    assert.deepEqual([p.card.captions, p.card.pictures.length], [["Now", "New"], 2]);
    assert.deepEqual(google.banners, []);
    const confirm = () => c.use("confirm_action", { approval_id: p.out.approval_id, tool: "youtube_set_banner" });
    const r = await confirm();
    assert.deepEqual([r.out.status, r.out.result.note], ["done", undefined], r.text);
    await confirm();
    assert.deepEqual(google.banners, [picture], "the new one, once");
    google.brandingError = { status: 400, reason: "bannerValidationError" };
    picture = png(2560, 1440, 200);
    assert.match((await c.yes("youtube_set_banner", { image_url })).out.error, /at least 2048 x 1152/);
  } finally {
    useFetcher(null);
  }
});

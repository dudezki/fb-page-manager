import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { dropTestDatabase } from "./testDatabase.js";
import type { FastifyInstance } from "fastify";
import pg from "pg";

/**
 * Two workspaces on one server. Everything in A carries a mark; someone from B then calls every address the server has
 * with A's ids. They must get nothing with the mark back, change nothing of A's, and never make the server use A's
 * tokens or the platform's AI keys.
 *
 * The list of addresses comes from the server itself: a new route without a case here fails the first test. Each case is
 * also sent by A's own owner, who must get past the lookup, so a case with a wrong body can't pass by being refused.
 *
 * Needs TEST_DATABASE_URL: a throwaway local Postgres. It makes a database of its own there and drops it at the end.
 */
const TEST_DB = process.env.TEST_DATABASE_URL;
if (TEST_DB && !/@?(localhost|127\.0\.0\.1)[:/]/.test(TEST_DB)) throw new Error("TEST_DATABASE_URL must be on this computer.");
const NAME = `isolation_test_${process.pid}`;
const own = new URL(TEST_DB ?? "postgres://nobody@127.0.0.1:1/none");
own.pathname = `/${NAME}`;
const PLATFORM_KEY = "platform-key-that-pays-for-workspace-one";
Object.assign(process.env, {
  VERCEL: "", // VERCEL set (even empty) keeps .env out; "1" would hand background work to Vercel
  DATABASE_URL: own.href,
  TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString("base64"),
  CRON_SECRET: "cron-secret-for-this-test",
  AI_GATEWAY_API_KEY: PLATFORM_KEY,
  ANTHROPIC_GENERAL_API_KEY: PLATFORM_KEY,
  OLLAMA_API_KEY: PLATFORM_KEY,
  OLLAMA_URL: "http://private-ollama.test",
  R2_ENDPOINT: "http://storage.test",
  R2_ACCESS_KEY_ID: "k",
  R2_SECRET_ACCESS_KEY: "s",
  R2_BUCKET: "b",
  GOOGLE_CLIENT_ID: "g",
  GOOGLE_CLIENT_SECRET: "g",
  YOUTUBE_SYNC: "on",
  YOUTUBE_WORKSPACES: "all",
  INSTAGRAM_SYNC: "on",
  INSTAGRAM_WORKSPACES: "all",
  PRIVACY_URL: "https://policies.test/privacy",
  TERMS_URL: "https://policies.test/terms",
});
delete process.env.GMAIL_USER;

const { FIRST_WORKSPACE } = await import("./migrations/workspaces.js");
const SECOND = "bbbbbbbb-0000-4000-8000-000000000001";

/** Every id of a workspace's things. A's all start with "aaaaaaaa", so one pattern finds them anywhere. */
const idsOf = (letter: "a" | "b") => {
  const id = (n: number) => `${letter.repeat(8)}-0000-4000-8000-${String(n).padStart(12, "0")}`;
  return {
    letter,
    workspace: letter === "a" ? FIRST_WORKSPACE : SECOND,
    page: letter === "a" ? "7100000001" : "7200000001",
    batch: `movie-${letter.repeat(8)}`,
    loose: `loose-${letter.repeat(8)}`,
    channel: id(90),
    owner: id(1),
    helper: id(2),
    character: id(3),
    image: id(4),
    post: id(5),
    posted: id(6),
    artwork: id(7),
    movieArt: id(8),
    motion: id(9),
    draftMotion: id(10),
    plan: id(11),
    suggestion: id(12),
    idea: id(13),
    chat: id(14),
    comment: id(15),
    commentItem: id(16),
    run: id(17),
    version: id(18),
    caption: id(19),
    clothes: id(20),
    outfit: `saved-${letter.repeat(8)}`,
    request: id(21),
    photo: id(22),
    change: id(23),
    preset: `own-${id(24)}`,
    connection: id(25),
    action: id(26),
    media: id(27),
    list: id(28),
    listed: id(29),
    video: "123456789",
  };
};
type Ids = ReturnType<typeof idsOf>;
const A = idsOf("a");
const B = idsOf("b");
const MARK = /SECRET-A|a{8}|7100000001|token-of-a|2025-01/;

const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200), Buffer.from([0xff, 0xd9])]).toString("base64");
const LATER = new Date(Date.now() + 3 * 86_400_000).toISOString();
const DAY = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);

interface Case {
  /** The address with the ids of the workspace it is about. */
  url?: (x: Ids) => string;
  body?: (x: Ids) => object;
  /** "id": it names something, so another workspace gets "not found". "own": it is about the caller's own workspace. */
  about: "id" | "own";
  /** Answers A's owner may get besides success and an outside service being down. */
  ok?: number[];
}
const id = (key: keyof Ids, body?: Case["body"], ok?: number[]): Case => ({ about: "id", url: (x) => x[key], body, ok });
const own_ = (body?: Case["body"], query = "", ok?: number[]): Case => ({ about: "own", body, url: () => query, ok });
const at = (url: (x: Ids) => string, body?: Case["body"], ok?: number[]): Case => ({ about: "id", url, body, ok });

const AI_REQUEST = { response_type: "code", client_id: "https://unknown.test/app.json", redirect_uri: "https://unknown.test/back", code_challenge: "x".repeat(43), code_challenge_method: "S256" };
const DESIGN = { style: "comic", font: "bangers", colors: ["#FF6F91", "#FFFFFF"], size: 0.9, second: 0.65, opacity: 1, shade: 0, col: 1, row: 1, dx: 0, dy: 0.03 };

let graph: object;
let agent: object;
let pageSettings: object;
let models: object;

/** Deletes last, so A's own owner still finds everything. `url` fills in the id, or the rest of the address when it starts with "/". */
const cases = (): Record<string, Case> => ({
  "GET /api/me": own_(),
  "GET /api/pages": own_(),
  "PUT /api/pages/:id/thumbnail-default": id("page", () => DESIGN),
  "POST /api/pages/:id/sync": id("page"),
  "PUT /api/pages/:id/rules": id("page", () => ({ rules: ["changed"] })),
  "GET /api/pages/:id/settings": id("page"),
  "PUT /api/pages/:id/settings": id("page", () => ({ settings: pageSettings, rules: [] })),
  "GET /api/pages/:id/ai-gateway-key": id("page"),
  "PUT /api/pages/:id/ai-gateway-key": id("page", () => ({ key: null })),
  "GET /api/pages/:id/youtube": id("page"),
  "POST /api/pages/:id/youtube/connect": id("page", () => ({ agreed: true })),
  "POST /api/pages/:id/youtube/confirm": id("page", () => ({ channelId: "UC-none" }), [409]),
  "DELETE /api/pages/:id/youtube/pending": id("page"),
  "PUT /api/pages/:id/youtube": id("page", (x) => ({ channelId: `UC-${x.letter}`, visibility: "private", madeForKids: false, syntheticMedia: false, autoSync: false }), [409]),
  "DELETE /api/pages/:id/youtube": id("page"),
  "DELETE /api/pages/:id/instagram": id("page"),
  "GET /api/pages/:id/instagram": id("page"),
  "POST /api/pages/:id/instagram/check": at((x) => `/api/pages/${x.page}/instagram/check`),
  "POST /api/pages/:id/instagram/connect": at((x) => `/api/pages/${x.page}/instagram/connect`, () => ({ accountId: "17841400000000000" }), [409]),
  "PUT /api/pages/:id/instagram": id("page", (x) => ({ accountId: x.letter === "A" ? "1784140000000001" : "1784140000000002", aiGenerated: false, autoSync: false }), [409]),
  "GET /api/pages/:id/instagram/copies": at((x) => `/api/pages/${x.page}/instagram/copies`),
  "GET /api/pages/:id/instagram/caption": at((x) => `/api/pages/${x.page}/instagram/caption?video=${x.video}`),
  "POST /api/pages/:id/instagram/caption": at((x) => `/api/pages/${x.page}/instagram/caption`, (x) => ({ video: x.video, title: "T", text: "Words" }), [409]),
  "POST /api/pages/:id/instagram/caption/keep": at((x) => `/api/pages/${x.page}/instagram/caption/keep`, (x) => ({ video: x.video }), [409]),
  "DELETE /api/pages/:id/instagram/caption": at((x) => `/api/pages/${x.page}/instagram/caption?video=${x.video}`),
  "GET /api/pages/:id/instagram/posts": at((x) => `/api/pages/${x.page}/instagram/posts`),
  "GET /api/pages/:id/instagram/posts/:postId": at((x) => `/api/pages/${x.page}/instagram/posts/1789`, undefined, [404]),
  "GET /api/pages/:id/instagram/posts/:postId/play": at((x) => `/api/pages/${x.page}/instagram/posts/1789/play`, undefined, [404]),
  "PUT /api/pages/:id/instagram/posts/:postId/comments": at((x) => `/api/pages/${x.page}/instagram/posts/1789/comments`, () => ({ on: true }), [404]),
  "DELETE /api/pages/:id/instagram/posts/:postId": at((x) => `/api/pages/${x.page}/instagram/posts/1789`, undefined, [404]),
  "GET /api/pages/:id/videos/:videoId/instagram": at((x) => `/api/pages/${x.page}/videos/${x.video}/instagram`),
  "GET /api/pages/:id/videos/:videoId/instagram/facebook-file": at((x) => `/api/pages/${x.page}/videos/${x.video}/instagram/facebook-file`),
  "POST /api/pages/:id/videos/:videoId/instagram": at((x) => `/api/pages/${x.page}/videos/${x.video}/instagram`, () => ({ accountId: "17841400000000000", caption: "", aiGenerated: false, source: "facebook" }), [409]),
  "PUT /api/pages/:id/videos/:videoId/instagram": at((x) => `/api/pages/${x.page}/videos/${x.video}/instagram`, () => ({ publishAt: null }), [409]),
  "GET /api/pages/:id/instagram/scheduled": at((x) => `/api/pages/${x.page}/instagram/scheduled`),
  "GET /api/pages/:id/instagram/times": at((x) => `/api/pages/${x.page}/instagram/times`),
  "POST /api/pages/:id/videos/:videoId/instagram/retry": at((x) => `/api/pages/${x.page}/videos/${x.video}/instagram/retry`, undefined, [409]),
  "DELETE /api/pages/:id/videos/:videoId/instagram": at((x) => `/api/pages/${x.page}/videos/${x.video}/instagram`, undefined, [409]),
  "POST /api/pages/:id/videos/:videoId/instagram/file": at((x) => `/api/pages/${x.page}/videos/${x.video}/instagram/file`, () => ({ name: "a.mp4", size: 5, contentType: "video/mp4" }), [409]),
  "POST /api/pages/:id/videos/:videoId/instagram/file/complete": at((x) => `/api/pages/${x.page}/videos/${x.video}/instagram/file/complete`, () => ({ key: "k", parts: [{ partNumber: 1, etag: "e" }] }), [409]),
  "POST /api/pages/:id/videos/:videoId/instagram/file/drop": at((x) => `/api/pages/${x.page}/videos/${x.video}/instagram/file/drop`, () => ({ key: "k" })),
  "GET /api/youtube/uploads": own_(),
  "GET /api/instagram/uploads": own_(),
  "POST /api/pages/:id/youtube/videos/:videoId/words": at((x) => `/api/pages/${x.page}/youtube/videos/abcdef12345/words`, () => ({ title: "T", description: "", hashtags: [], tags: [] }), [409]),
  "GET /api/pages/:id/youtube/numbers": at((x) => `/api/pages/${x.page}/youtube/numbers`),
  "GET /api/pages/:id/youtube/videos": at((x) => `/api/pages/${x.page}/youtube/videos`),
  "POST /api/pages/:id/youtube/videos/:videoId/thumbnail": at((x) => `/api/pages/${x.page}/youtube/videos/abcdef12345/thumbnail`, () => ({ jpeg: "/9j/4AAQ" }), [409]),
  "GET /api/pages/:id/youtube/videos/:videoId": at((x) => `/api/pages/${x.page}/youtube/videos/abcdef12345`, undefined, [409]),
  "PUT /api/pages/:id/youtube/videos/:videoId": at((x) => `/api/pages/${x.page}/youtube/videos/abcdef12345`, () => ({ title: "t", description: "", visibility: "private" }), [409]),
  "POST /api/pages/:id/youtube/videos/:videoId/publish": at((x) => `/api/pages/${x.page}/youtube/videos/abcdef12345/publish`, () => ({}), [409]),
  "DELETE /api/pages/:id/youtube/videos/:videoId": at((x) => `/api/pages/${x.page}/youtube/videos/abcdef12345`, undefined, [409]),
  "GET /api/pages/:id/youtube/videos/:videoId/artwork": at((x) => `/api/pages/${x.page}/youtube/videos/abcdef12345/artwork`, undefined, [409]),
  "POST /api/pages/:id/youtube/videos/:videoId/artwork": at((x) => `/api/pages/${x.page}/youtube/videos/abcdef12345/artwork`, () => ({ kind: "video" }), [409]),
  "POST /api/pages/:id/youtube/videos/:videoId/artwork/:artId/use": at((x) => `/api/pages/${x.page}/youtube/videos/abcdef12345/artwork/${x.artwork}/use`, () => ({}), [409]),
  "GET /api/pages/:id/youtube/words": at((x) => `/api/pages/${x.page}/youtube/words?video=${x.video}`),
  "POST /api/pages/:id/youtube/words": at((x) => `/api/pages/${x.page}/youtube/words`, (x) => ({ video: x.video, title: "T", text: "Words" }), [409]),
  "POST /api/pages/:id/youtube/words/keep": at((x) => `/api/pages/${x.page}/youtube/words/keep`, (x) => ({ video: x.video }), [409]),
  "PUT /api/pages/:id/youtube/words/follows": at((x) => `/api/pages/${x.page}/youtube/words/follows`, (x) => ({ video: x.video, follows: true })),
  "GET /api/pages/:id/youtube/copies": at((x) => `/api/pages/${x.page}/youtube/copies`),
  "GET /api/pages/:id/videos/:videoId/youtube": at((x) => `/api/pages/${x.page}/videos/${x.video}/youtube`),
  "GET /api/pages/:id/videos/:videoId/youtube/facebook-file": at((x) => `/api/pages/${x.page}/videos/${x.video}/youtube/facebook-file`),
  "POST /api/pages/:id/videos/:videoId/youtube": at((x) => `/api/pages/${x.page}/videos/${x.video}/youtube`, (x) => ({ channelId: `UC-${x.letter}`, title: "T", description: "", visibility: "private", madeForKids: false, syntheticMedia: false, source: "facebook" }), [409]),
  "POST /api/pages/:id/videos/:videoId/youtube/retry": at((x) => `/api/pages/${x.page}/videos/${x.video}/youtube/retry`, undefined, [409]),
  "DELETE /api/pages/:id/videos/:videoId/youtube": at((x) => `/api/pages/${x.page}/videos/${x.video}/youtube`, undefined, [409]),
  "POST /api/pages/:id/videos/:videoId/youtube/thumbnail": at((x) => `/api/pages/${x.page}/videos/${x.video}/youtube/thumbnail`, () => ({ jpeg: "/9j/4AAQ" }), [409]),
  "POST /api/pages/:id/videos/:videoId/youtube/file": at((x) => `/api/pages/${x.page}/videos/${x.video}/youtube/file`, () => ({ name: "a.mp4", size: 5, contentType: "video/mp4" }), [409]),
  "POST /api/pages/:id/videos/:videoId/youtube/file/complete": at((x) => `/api/pages/${x.page}/videos/${x.video}/youtube/file/complete`, () => ({ key: "k", parts: [{ partNumber: 1, etag: "e" }] }), [409]),
  "POST /api/pages/:id/videos/:videoId/youtube/file/drop": at((x) => `/api/pages/${x.page}/videos/${x.video}/youtube/file/drop`, () => ({ key: "k" })),
  "GET /api/batches/:id/youtube": id("batch"),
  "POST /api/batches/:id/youtube/retry": id("batch", undefined, [409]),
  "DELETE /api/batches/:id/youtube": id("batch", undefined, [409]),
  "GET /api/batches/:id/instagram": id("batch"),
  "PUT /api/batches/:id/instagram": id("batch", () => ({ publishAt: null }), [409]),
  "POST /api/batches/:id/instagram/retry": id("batch", undefined, [409]),
  "DELETE /api/batches/:id/instagram": id("batch", undefined, [409]),
  "POST /api/pages/:id/instruction-draft": id("page", () => ({ settings: pageSettings, rules: [], withoutInsights: true })),
  "POST /api/ai/polish": { about: "id", url: () => "", body: (x) => ({ kind: "rules", text: "be kind", pageId: x.page }) },
  "GET /api/pages/:id/dashboard": id("page"),
  "GET /api/pages/:id/earnings": id("page"),
  "POST /api/pages/:id/strategy": id("page"),
  "GET /api/batches": own_(),
  "POST /api/batches": { about: "id", url: () => "", body: (x) => ({ title: "new", format: "reel", pageId: x.page, durationSec: null, width: null, height: null }) },
  "GET /api/batches/:id": id("batch"),
  "PATCH /api/batches/:id": id("batch", (x) => ({ title: "changed", pageId: x.page })),
  "POST /api/uploads/start": { about: "id", url: () => "", body: (x) => ({ batchId: x.batch, kind: "thumbnail", name: "a.jpg", size: 10, contentType: "image/jpeg" }) },
  "POST /api/uploads/complete": { about: "id", url: () => "", body: (x) => ({ batchId: x.batch, key: `uploads/${x.batch}/a.mp4`, uploadId: "u", parts: [{ partNumber: 1, etag: "e" }] }), ok: [400] },
  "POST /api/uploads/abort": { about: "id", url: () => "", body: (x) => ({ batchId: x.batch, key: `uploads/${x.batch}/a.mp4`, uploadId: "u" }), ok: [400] },
  "POST /api/batches/:id/files": id("batch", (x) => ({ kind: "video", pathname: `uploads/${x.batch}/a.mp4`, name: "a.mp4" }), [400]),
  "POST /api/batches/:id/caption": id("batch", () => ({})),
  "POST /api/batches/:id/words": id("batch", () => ({})),
  "POST /api/batches/:id/words/keep": id("batch", undefined, [409]),
  "GET /api/batches/:id/words/prompt": id("batch"),
  "PUT /api/captions/:id/rating": id("caption", () => ({ rating: 1 })),
  "GET /api/batches/:id/slots": id("batch"),
  "GET /api/batches/:id/facebook-status": id("batch"),
  "GET /api/batches/:id/video": id("batch"),
  "GET /api/batches/:id/thumbnail": id("batch"),
  "GET /api/batches/:id/artwork": id("batch"),
  "POST /api/batches/:id/artwork": id("batch", () => ({ aspect: "9:16" })),
  "GET /api/batches/:id/artwork/:artId/image": at((x) => `/api/batches/${x.batch}/artwork/${x.movieArt}/image`),
  "POST /api/batches/:id/thumbnail-image": id("batch", (x) => ({ jpeg: JPEG, source: "artwork", artworkId: x.movieArt })),
  "POST /api/batches/:id/publish/continue": id("batch"),
  "POST /api/batches/:id/post-now": id("batch"),
  "POST /api/batches/:id/post-check": id("batch", () => ({ place: "facebook" }), [409]),
  "POST /api/batches/:id/post-to": id("batch", () => ({ places: ["facebook"] }), [409]),
  "PUT /api/batches/:id/same-video": id("batch", () => ({ place: "facebook", postId: "1" }), [404, 409]),
  "DELETE /api/batches/:id/same-video/:place": at((x) => `/api/batches/${x.batch}/same-video/facebook`),
  "GET /api/pages/:id/todo": at((x) => `/api/pages/${x.page}/todo`),
  "POST /api/pages/:id/todo/check": at((x) => `/api/pages/${x.page}/todo/check`),
  "POST /api/batches/:id/repost": id("batch"),
  "POST /api/batches/:id/publish": id("batch", () => ({ mode: "now" })),
  "GET /api/pages/:id/videos": id("page"),
  "GET /api/pages/:id/video-search": at((x) => `/api/pages/${x.page}/video-search?kind=reel&q=sample`),
  "GET /api/pages/:id/scheduled-videos": id("page"),
  "GET /api/pages/:id/pinned-videos": id("page"),
  "PUT /api/pages/:id/videos/:videoId/pin": at((x) => `/api/pages/${x.page}/videos/${x.video}/pin`, () => ({ kind: "reel" })),
  "DELETE /api/pages/:id/videos/:videoId/pin": at((x) => `/api/pages/${x.page}/videos/${x.video}/pin`),
  "POST /api/pages/:id/videos/:videoId/repost": at((x) => `/api/pages/${x.page}/videos/${x.video}/repost`, () => ({ kind: "reel", title: "Again", caption: "Again" })),
  "GET /api/pages/:id/video-stats": at((x) => `/api/pages/${x.page}/video-stats?ids=${x.video}`),
  "GET /api/pages/:id/videos/:videoId/play": at((x) => `/api/pages/${x.page}/videos/${x.video}/play`),
  "GET /api/pages/:id/videos/:videoId/file": at((x) => `/api/pages/${x.page}/videos/${x.video}/file`),
  "GET /api/pages/:id/videos/:videoId/frames": at((x) => `/api/pages/${x.page}/videos/${x.video}/frames`),
  "POST /api/pages/:id/videos/:videoId/frame": at((x) => `/api/pages/${x.page}/videos/${x.video}/frame`, () => ({ frameId: "f1" })),
  "POST /api/pages/:id/videos/:videoId/image": at((x) => `/api/pages/${x.page}/videos/${x.video}/image`, () => ({ jpeg: JPEG })),
  "GET /api/pages/:id/thumbnail-results": id("page"),
  "GET /api/thumbnail-changes/:id": id("change"),
  "GET /api/thumbnail-changes/:id/:side": at((x) => `/api/thumbnail-changes/${x.change}/before`),
  "POST /api/thumbnail-changes/:id/put-back": id("change"),
  "GET /api/pages/:id/videos/:videoId/artwork": at((x) => `/api/pages/${x.page}/videos/${x.video}/artwork`),
  "POST /api/pages/:id/videos/:videoId/artwork": at((x) => `/api/pages/${x.page}/videos/${x.video}/artwork`, () => ({ kind: "video" })),
  "POST /api/artwork/:id/rating": id("artwork", () => ({ rating: 1 })),
  "GET /api/image-models/ratings": own_(),
  "GET /api/artwork/:id/image": id("artwork"),
  "POST /api/artwork/:id/apply": id("artwork", () => ({})),
  "GET /api/settings": own_(),
  "PUT /api/settings": own_(() => ({ timezone: "Asia/Tokyo" })),
  "GET /api/image-models": own_(),
  "GET /api/settings/image-models": own_(),
  "PUT /api/settings/image-models": own_(() => models),
  "PUT /api/settings/image-models/default": own_(() => ({ id: "own-model" })),
  "GET /api/settings/image-models/catalog": own_(),
  "GET /api/settings/gateway-models": own_(),
  "GET /api/settings/gateway-speeds": own_(),
  "GET /api/settings/ollama-models": own_(),
  "GET /api/settings/ai-keys": own_(),
  "PUT /api/settings/ai-keys/:provider": { about: "own", url: () => "/api/settings/ai-keys/ollama", body: () => ({ key: null }) },
  "GET /api/users": own_(),
  "GET /api/access-requests": own_(),
  "POST /api/users": own_((x) => ({ email: `new-${x.letter}@isolation.test`, name: "New", pageIds: [A.page] })),
  "PATCH /api/users/:id": id("helper", (x) => ({ name: "changed", uploadsPerDay: 1, pageIds: [x.page] })),
  "POST /api/users/:id/resend": id("helper"),
  "GET /api/image-presets": own_(),
  "POST /api/own-presets/read": own_((x) => ({ kind: "outfit", jpeg: JPEG, pageId: x.page })),
  "POST /api/own-presets": own_(() => ({ kind: "shot", name: "Shot", prompt: "a wide shot", jpeg: JPEG })),
  "PATCH /api/own-presets/:kind/:id": at((x) => `/api/own-presets/shot/${x.preset}`, () => ({ name: "changed" })),
  "GET /api/own-presets/:id/image": id("preset"),
  "GET /api/pages/:id/characters": id("page"),
  "POST /api/pages/:id/characters": id("page", () => ({ name: "New", look: "", voice: "" })),
  "POST /api/pages/:id/characters/draft": id("page", () => ({ brief: "a cheerful baker" })),
  "PATCH /api/characters/:id": id("character", () => ({ name: "changed" })),
  "GET /api/characters/:id/images": id("character"),
  "POST /api/characters/:id/images": id("character", () => ({ shot: "portrait", aspect: "4:5" })),
  "POST /api/characters/:id/uploads": id("character", () => ({ jpeg: JPEG })),
  "GET /api/ai-images/:id/image": id("image"),
  "PATCH /api/ai-images/:id": id("image", () => ({ rating: 1, inSet: true })),
  "GET /api/pages/:id/photo-posts": id("page"),
  "POST /api/pages/:id/photo-posts": id("page"),
  "GET /api/photo-posts/:id": id("post"),
  "GET /api/photo-posts/:id/stats": id("posted"),
  "PATCH /api/photo-posts/:id": id("post", (x) => ({ caption: "changed", characterId: x.character, imageId: x.photo, outfit: x.outfit })),
  "POST /api/photo-posts/:id/images": id("post", (x) => ({ prompt: "on a beach", style: "phone", aspect: "4:5", characterId: x.character, outfit: x.outfit })),
  "PUT /api/photo-posts/:id/references/:kind": at((x) => `/api/photo-posts/${x.post}/references/clothes`, () => ({ jpeg: JPEG })),
  "DELETE /api/photo-posts/:id/references/:kind": at((x) => `/api/photo-posts/${x.post}/references/clothes`),
  "POST /api/photo-posts/:id/uploads": id("post", () => ({ jpeg: JPEG })),
  "POST /api/pages/:id/post-caption": id("page", (x) => ({ scene: "on a beach", characterId: x.character })),
  "POST /api/photo-posts/:id/assets": id("post", (x) => ({ assetIds: [x.image] })),
  "GET /api/photo-posts/:id/slots": id("post"),
  "POST /api/photo-posts/:id/idea": id("post"),
  "POST /api/photo-posts/:id/publish": id("post", () => ({ hashtags: [] })),
  "POST /api/photo-posts/:id/schedule": id("post", () => ({ hashtags: [], scheduledFor: LATER })),
  "POST /api/photo-posts/:id/reschedule": id("posted", () => ({ scheduledFor: LATER })),
  "DELETE /api/photo-posts/:id/schedule": id("posted"),
  "GET /api/wardrobe": own_(),
  "POST /api/wardrobe/preview": { about: "own", url: () => "", body: () => ({ outfit: A.outfit }) },
  "POST /api/wardrobe/saved": own_(() => ({ name: "outfit secret-a", custom: { pieces: [{ id: "baby-tee" }], layered: false }, occasion: null, replace: true })),
  "POST /api/wardrobe/items": own_(() => ({ name: "Hat", category: "tops", prompt: "a hat", tags: [], aesthetics: [], occasions: [], materials: [], canChange: [], spot: null })),
  "PATCH /api/wardrobe/items/:id": at(() => "/api/wardrobe/items/baby-tee", () => ({ name: "changed" })),
  "POST /api/wardrobe/outfits": own_(() => ({ name: "Look", group: "Everyday", prompt: "a look", tags: [], occasions: [] })),
  "PATCH /api/wardrobe/outfits/:id": id("outfit", () => ({ name: "changed outfit" })),
  "POST /api/wardrobe/hair": own_(() => ({ name: "Bob", group: "Short and medium", prompt: "a bob", tags: [], canChange: [] })),
  "PATCH /api/wardrobe/hair/:id": at(() => "/api/wardrobe/hair/long-waves", () => ({ name: "changed" })),
  "POST /api/wardrobe/attributes": own_(() => ({ kind: "fit", label: "Snug", words: "snug", categories: [], excludes: [] })),
  "PATCH /api/wardrobe/attributes/:id": at(() => "/api/wardrobe/attributes/fitted", () => ({ label: "changed" })),
  "PUT /api/wardrobe/:type/:id/image": at((x) => `/api/wardrobe/outfits/${x.outfit}/image`, () => ({ jpeg: JPEG })),
  "GET /api/wardrobe/:type/:id/image": at((x) => `/api/wardrobe/outfits/${x.outfit}/image`),
  "POST /api/wardrobe/:type/:id/generate-image": at((x) => `/api/wardrobe/outfits/${x.outfit}/generate-image`, () => ({})),
  "GET /api/pages/:id/assets": id("page"),
  "POST /api/pages/:id/assets": id("page", () => ({ jpeg: JPEG })),
  "POST /api/pages/:id/assets/generate": id("page", (x) => ({ prompt: "on a beach", style: "phone", aspect: "4:5", characterId: x.character, clothesId: x.clothes })),
  "GET /api/pages/:id/assets/:assetId/setup": at((x) => `/api/pages/${x.page}/assets/${x.photo}/setup`),
  "POST /api/pages/:id/assets/references": id("page", () => ({ jpeg: JPEG })),
  "POST /api/pages/:id/assets/:assetId/new-post": at((x) => `/api/pages/${x.page}/assets/${x.image}/new-post`),
  "POST /api/pages/:id/assets/new-post": id("page", (x) => ({ assetIds: [x.image] })),
  "POST /api/pages/:id/assets/:assetId/character-set": at((x) => `/api/pages/${x.page}/assets/${x.image}/character-set`, (x) => ({ characterId: x.character })),
  "GET /api/pages/:id/page-data": id("page"),
  "PATCH /api/pages/:id/page-data/notes": id("page", () => ({ persona: "changed" })),
  "POST /api/pages/:id/page-data/bio": id("page", () => ({ about: "changed" })),
  "POST /api/pages/:id/page-data/suggest": id("page"),
  "POST /api/pages/:id/page-data/ideas": id("page"),
  "PATCH /api/page-data/suggestions/:id": id("suggestion", () => ({ status: "dismissed" })),
  "PATCH /api/page-data/ideas/:id": id("idea", () => ({ status: "used" })),
  "GET /api/inbox/counts": own_(undefined, `?page=${A.page}`),
  "GET /api/pages/:id/inbox": id("page"),
  "POST /api/pages/:id/inbox/refresh": id("page", () => ({ kind: "message" })),
  "GET /api/inbox/threads/:id": id("chat"),
  "PUT /api/inbox/threads/:id/draft": id("chat", () => ({ text: "changed" })),
  "POST /api/inbox/threads/:id/draft": id("chat", () => ({})),
  "POST /api/inbox/threads/:id/draft/prompt": id("chat", () => ({})),
  "POST /api/inbox/threads/:id/draft/translate": id("chat", () => ({ text: "hello" })),
  "DELETE /api/inbox/threads/:id/draft": id("chat"),
  "PUT /api/inbox/threads/:id/notes": id("chat", () => ({ notes: "changed" })),
  "POST /api/inbox/threads/:id/insight": id("chat"),
  "GET /api/pages/:id/saved-replies": id("page"),
  "PUT /api/pages/:id/saved-replies": id("page", () => ({ replies: [{ name: "n", text: "t" }] })),
  "POST /api/inbox/threads/:id/send": id("chat", (x) => ({ text: "hello", imageId: x.image }), [415]),
  "POST /api/inbox/items/:id/hide": id("commentItem", () => ({ hidden: true })),
  "POST /api/inbox/items/:id/like": id("commentItem"),
  "POST /api/inbox/items/:id/translate": id("commentItem"),
  "GET /api/pages/:id/inbox/webhook": id("page"),
  "PUT /api/pages/:id/inbox/webhook": id("page", () => ({ appSecret: null })),
  "POST /api/pages/:id/inbox/subscribe": id("page"),
  "GET /api/automation": own_(),
  "POST /api/automation/pause-all": own_(),
  "GET /api/pages/:id/post-automation": id("page"),
  "PUT /api/pages/:id/post-automation": id("page", (x) => ({ enabled: false, weekday: 1, hour: 9, posts: 2, characterId: x.character, steer: "" })),
  "POST /api/pages/:id/post-automation/run": id("page", (x) => ({ posts: 2, characterId: x.character, steer: "" })),
  "POST /api/pages/:id/post-automation/pause": id("page"),
  "POST /api/pages/:id/post-automation/resume": id("page"),
  "GET /api/pages/:id/automation": id("page"),
  "GET /api/pages/:id/automation/templates": id("page"),
  "POST /api/pages/:id/automation/starter": id("page", () => ({ template: "creator_chat", replace: true })),
  "PUT /api/pages/:id/automation/draft": id("page", () => ({ graph })),
  "POST /api/pages/:id/automation/deploy": id("page"),
  "POST /api/pages/:id/automation/rollback": id("page", (x) => ({ versionId: x.version })),
  "PUT /api/pages/:id/automation/mode": id("page", () => ({ mode: "off" })),
  "PUT /api/pages/:id/automation/settings": id("page", () => ({ repliesPerPage: 1, quietHours: 0, openingLine: "" })),
  "POST /api/pages/:id/automation/playground": id("page", () => ({ messages: [{ fromPage: false, text: "hi" }], state: { notes: "", tags: [], quote: {} }, asIf: "now" })),
  "POST /api/pages/:id/automation/instructions": id("page", () => ({ current: "", config: { capabilities: (agent as { capabilities: object }).capabilities, details: (agent as { details: object }).details } })),
  "POST /api/pages/:id/automation/prompt": id("page", () => ({ config: agent })),
  "DELETE /api/pages/:id/automation/draft": id("page"),
  "GET /api/pages/:id/automation/activity": id("page"),
  "GET /api/pages/:id/automation/watch": at((x) => `/api/pages/${x.page}/automation/watch?run=${x.run}&workflow=${x.version}`),
  "GET /api/pages/:id/automation/runs/:runId": at((x) => `/api/pages/${x.page}/automation/runs/${x.run}`),
  "GET /api/pages/:id/automation/state": id("page"),
  "POST /api/pages/:id/automation/pause": id("page"),
  "POST /api/pages/:id/automation/resume": id("page"),
  "POST /api/inbox/threads/:id/take-over": id("chat"),
  "POST /api/inbox/threads/:id/give-back": id("chat"),
  "GET /api/motion": { about: "id", url: (x) => `?pageId=${x.page}` },
  "GET /api/characters/:id/motion-pictures": id("character"),
  "POST /api/motion": { about: "id", url: () => "", body: (x) => ({ pageId: x.page, name: "a.mp4", size: 10, contentType: "video/mp4" }) },
  "POST /api/motion/:id/start": id("draftMotion", (x) => ({ characterId: x.character, imageId: x.image, title: "t", format: "reel", prompt: "", orientation: "video", keepSound: true, mode: "std", clipSec: 5, clipWidth: 720, clipHeight: 1280 }), [400]),
  "POST /api/motion/:id/picture": id("draftMotion", () => ({ size: 10, contentType: "image/jpeg" })),
  "GET /api/motion/:id": id("motion"),
  "GET /api/motion/:id/video": id("motion"),
  "POST /api/motion/:id/stop": id("motion"),
  "POST /api/motion/:id/save": id("motion"),
  "GET /api/spend": own_(),
  "GET /api/spend/requests": own_(undefined, `?month=${new Date().toISOString().slice(0, 7)}&key=text&pageId=${A.page}`),
  "GET /api/spend/budget": own_(),
  "GET /api/pages/:id/calendar": at((x) => `/api/pages/${x.page}/calendar?from=${encodeURIComponent(new Date(Date.now() - 5 * 86_400_000).toISOString())}&to=${encodeURIComponent(LATER)}`),
  "GET /api/calendar/photos/:id/cover": id("posted"),
  "GET /api/pages/:id/week-plans/setup": at((x) => `/api/pages/${x.page}/week-plans/setup?start=${DAY}&tz=Asia/Manila`),
  "POST /api/pages/:id/week-plans/prompt": id("page", (x) => ({ start: DAY, tz: "Asia/Manila", posts: 2, characterId: x.character })),
  "POST /api/pages/:id/week-plans": id("page", (x) => ({ start: DAY, tz: "Asia/Manila", posts: 2, characterId: x.character })),
  "GET /api/week-plans/:id": id("plan"),
  "POST /api/ai-connections/request": own_(() => AI_REQUEST, "", [400]), // the app's document can't be fetched here
  "POST /api/ai-connections/approve": own_(() => ({ request: AI_REQUEST, pageIds: [A.page], scopes: [], approveIn: "chat" }), "", [400]),
  "POST /api/ai-connections/deny": own_(() => ({ request: AI_REQUEST }), "", [400]),
  "GET /api/ai-connections": own_(),
  "PATCH /api/ai-connections/:id": id("connection", () => ({ scopes: ["pages:read"] })),
  "POST /api/ai-connections/:id/test": id("connection"),
  "GET /api/ai-actions": own_(),
  "GET /api/ai-actions/:id": id("action"),
  "GET /api/ai-actions/:id/media/:n": at((x) => `/api/ai-actions/${x.action}/media/0`),
  "POST /api/ai-actions/:id/edit": id("action", undefined, [404]), // a photo post, not a message
  "POST /api/ai-actions/:id/approve": id("action"),
  "GET /api/ai-groups/:id": id("list"),
  "GET /api/ai-groups/:id/thumbnail/:row": at((x) => `/api/ai-groups/${x.list}/thumbnail/${x.listed}`, undefined, [404]), // the video has no thumbnail
  "POST /api/ai-groups/:id/approve": id("list", undefined, [409]), // a newer list took its place, so nothing is sent from here
  "POST /api/ai-groups/:id/stop": id("list"),
  "POST /api/ai-groups/:id/retry": id("list", undefined, [409]), // nothing failed
  // What removes things, last.
  "POST /api/ai-actions/:id/decline": id("action", undefined, [409]), // approved just above
  "POST /api/ai-groups/:id/decline": id("list"),
  "DELETE /api/ai-connections/:id": id("connection"),
  "POST /api/photo-posts/:id/clear": id("post"),
  "DELETE /api/access-requests/:id": id("request"),
  "DELETE /api/batches/:id/artwork/:artId": at((x) => `/api/batches/${x.batch}/artwork/${x.movieArt}`),
  "DELETE /api/artwork/:id": id("artwork"),
  "DELETE /api/batches/:id": id("loose"),
  "DELETE /api/pages/:id/assets/references/:assetId": at((x) => `/api/pages/${x.page}/assets/references/${x.clothes}`),
  "DELETE /api/pages/:id/assets/:assetId": at((x) => `/api/pages/${x.page}/assets/${x.image}`, undefined),
  "DELETE /api/photo-posts/:id": id("post"),
  "DELETE /api/ai-images/:id": id("image", undefined, [404]), // already gone with the asset above
  "DELETE /api/motion/:id": id("draftMotion"),
  "DELETE /api/characters/:id": id("character"),
  "DELETE /api/pages/:id": id("page"),
});

/** No signed-in person, so no workspace: each has its own test below or elsewhere. */
const WITHOUT_SESSION = [
  "GET /api/cron/sync",
  "GET /api/cron/automation",
  "GET /api/cron/youtube",
  "GET /api/cron/instagram", // instagram/posting.test.ts
  "GET /api/cron/content", // content/content.test.ts
  // Checks the session itself: youtube/youtube.test.ts.
  "GET /api/youtube/callback",
  "POST /api/auth/login",
  "POST /api/auth/logout",
  "POST /api/auth/forgot",
  "POST /api/auth/request-access",
  "POST /api/auth/link",
  "POST /api/auth/set-password",
  "GET /api/webhooks/meta/:pageId",
  "POST /api/webhooks/meta/:pageId",
  "POST /api/webhooks/motion/:id",
  // AI apps: aiApps/gateway.test.ts.
  "GET /.well-known/oauth-protected-resource",
  "GET /.well-known/oauth-protected-resource/api/mcp",
  "GET /.well-known/oauth-authorization-server",
  "POST /api/oauth/token",
  "POST /api/oauth/revoke",
  "POST /api/mcp",
  "GET /api/mcp",
  "DELETE /api/mcp",
];
/** Tried on its own below, with a stand-in Facebook. */
const CONNECT = "POST /api/pages/connect";

let app: FastifyInstance;
const routes = new Set<string>();
const cookies: Record<string, string> = {};
/** What the server asked of the outside since the last look. */
let asked: string[] = [];
let facebook: (url: string, sent: string) => object | null = () => null;
const realFetch = globalThis.fetch;

type Reply = { status: number; text: string };
async function call(who: string | null, method: string, url: string, body?: object, headers: Record<string, string> = {}): Promise<Reply> {
  const r = await app.inject({ method: method as "GET", url, headers: { ...(who ? { cookie: cookies[who]! } : {}), ...headers }, ...(body ? { payload: body } : {}) });
  return { status: r.statusCode, text: r.body };
}
const urlOf = (route: string, c: Case, x: Ids) => {
  const u = c.url?.(x) ?? "";
  const path = route.slice(route.indexOf(" ") + 1);
  return u.startsWith("/") ? u : path.includes(":id") ? path.replace(":id", u) : path + u;
};

const skip = !TEST_DB && "needs TEST_DATABASE_URL";
const db = await import("./db.js");
const { q } = db;

async function fill(x: Ids) {
  const { encryptSecret } = await import("./security.js");
  const s = `SECRET-${x.letter.toUpperCase()}`;
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from(s)]);
  if (x === B) await q("INSERT INTO workspaces (id, name) VALUES ($1, $2)", [x.workspace, s]);
  for (const role of ["owner", "helper"] as const) {
    const [r, id] = [role === "owner" ? "owner" : "contributor", x[role]];
    await q("INSERT INTO users (id, email, name, role, is_platform_admin) VALUES ($1, $2, $3, 'contributor', $4)", [id, `${role}-${x.letter.repeat(8)}@isolation.test`, `${role} ${s}`, x === A && role === "owner"]);
    await q("INSERT INTO workspace_members (workspace_id, user_id, role, status, uploads_per_day, ai_per_day, accepted_at) VALUES ($1, $2, $3, 'active', 500, 2000, now())", [x.workspace, id, r]);
  }
  await q("INSERT INTO pages (id, name, token_enc, settings, caption_rules, meta_app_secret_enc, workspace_id) VALUES ($1, $2, $3, $4, $5, $6, $7)", [
    x.page, `Page ${s}`, encryptSecret(`token-of-${x.letter}`), JSON.stringify({ persona: `Persona ${s}` }), JSON.stringify([`Rule ${s}`]), encryptSecret(`app-secret-of-${x.letter}`), x.workspace,
  ]);
  // Only A's Page has an AI key of its own, so using it from B shows up in what was sent out.
  if (x === A) for (const p of ["gateway", "anthropic", "ollama"]) await q("INSERT INTO workspace_ai_keys (workspace_id, provider, key_enc, last4) VALUES ($1, $2, $3, 'aaaa')", [x.workspace, p, encryptSecret(`token-of-a-${p}-workspace`)]);
  if (x === A) await q("UPDATE pages SET ai_gateway_key_enc = $2 WHERE id = $1", [x.page, encryptSecret("token-of-a-gateway")]);
  await q("INSERT INTO user_pages (user_id, page_id) VALUES ($1, $2)", [x.helper, x.page]);
  await q("INSERT INTO youtube_channels (id, workspace_id, page_id, channel_id, title, refresh_token_enc) VALUES ($1, $2, $3, $4, $5, $6)", [x.channel, x.workspace, x.page, `UC-${x.letter}`, `Channel ${s}`, encryptSecret(`token-of-${x.letter}-youtube`)]);
  await q("INSERT INTO instagram_accounts (workspace_id, page_id, ig_id, username, name) VALUES ($1, $2, $3, $4, $5)", [x.workspace, x.page, x === A ? "1784140000000001" : "1784140000000002", `instagram.of.${x.letter}`, `Instagram ${s}`]);
  await q("INSERT INTO settings (workspace_id, key, value) VALUES ($1, 'app', $2)", [x.workspace, JSON.stringify({ timezone: x === A ? "Asia/Manila" : "Europe/Paris", systemInstruction: `Instruction ${s} for every caption`, aiBudgetUsd: 9000 })]);
  await q("INSERT INTO settings (workspace_id, key, value) VALUES ($1, 'image_models', $2)", [x.workspace, JSON.stringify({ models: [{ id: "own-model", gateway: "openai/gpt-image-2", label: `Label ${s}`, api: "images" }], defaultId: "own-model" })]);
  await q("INSERT INTO batches (id, title, description, caption, page_id, uploaded_by, workspace_id, video_path, thumb_path) VALUES ($1, $2, 'd', $2, $3, $4, $5, $6, $6), ($7, $2, 'd', '', NULL, $4, $5, NULL, NULL)", [
    x.batch, `Movie ${s}`, x.page, x.owner, x.workspace, `uploads/${x.batch}/a.mp4`, x.loose,
  ]);
  await q("INSERT INTO youtube_uploads (workspace_id, channel_ref, batch_id, title, description, visibility, made_for_kids, synthetic_media, keep_until) VALUES ($1, $2, $3, $4, $4, 'private', false, false, now() + interval '7 days')", [x.workspace, x.channel, x.batch, `Copy ${s}`]);
  await q("INSERT INTO posts (id, page_id, format, title, caption, published_at, views, synced_at) SELECT $1 || n, $2, 'reel', $3, $3, now() - n * interval '1 day', 10 * n, now() FROM generate_series(1, 12) n", [`${x.page}_`, x.page, `Post ${s}`]);
  await q("INSERT INTO characters (id, page_id, name, look) VALUES ($1, $2, $3, $3)", [x.character, x.page, `Character ${s}`]);
  await q("INSERT INTO ai_images (id, page_id, character_id, purpose, image, prompt, model, rating) VALUES ($1, $2, $3, 'character', $4, $5, $5, 5), ($6, $2, NULL, 'reference', $4, $5, NULL, NULL)", [x.image, x.page, x.character, png, `Image ${s}`, x.clothes]);
  await q("INSERT INTO ai_images (id, page_id, purpose, image, prompt) VALUES ($1, $2, 'post', $3, $4)", [x.photo, x.page, png, `Photo ${s}`]);
  await q("INSERT INTO week_plans (id, page_id, character_id, first_day, timezone, provider, steer) VALUES ($1, $2, $3, $4, 'Asia/Manila', 'p', $5)", [x.plan, x.page, x.character, DAY, `Steer ${s}`]);
  await q("INSERT INTO photo_posts (id, page_id, image_id, image_ids, prompt, caption, plan_id, idea_title, planned_for, status) VALUES ($1, $2, $3, ARRAY[$3::uuid], $4, $4, $5, $4, $6, 'draft')", [x.post, x.page, x.photo, `Draft ${s}`, x.plan, LATER]);
  await q("UPDATE ai_images SET post_id = $2 WHERE id = $1", [x.photo, x.post]);
  await q("INSERT INTO photo_posts (id, page_id, image_id, image_ids, message, fb_post_id, status, scheduled_for, plan_id) VALUES ($1, $2, $3, ARRAY[$3::uuid], $4, $5, 'scheduled', $6, $7)", [x.posted, x.page, x.image, `Posted ${s}`, `${x.page}_99`, LATER, x.plan]);
  await q("INSERT INTO video_artwork (id, page_id, video_id, prompt, model, image, rating, batch_id) VALUES ($1, $2, $3, $4, $4, $5, 5, NULL), ($6, $2, NULL, $4, $4, $5, NULL, $7)", [x.artwork, x.page, x.video, `Art ${s}`, png, x.movieArt, x.batch]);
  await q("INSERT INTO thumbnail_changes (id, page_id, video_id, kind, artwork_id, before_path, changed_by) VALUES ($1, $2, $3, 'artwork', $4, $5, $6)", [x.change, x.page, x.video, x.artwork, `thumbnails/${x.page}/before.jpg`, x.owner]);
  await q("INSERT INTO video_views (video_id, page_id, format, at, views) VALUES ($1, $2, 'video', now(), 77)", [`${x.video}${x.letter === "a" ? 1 : 2}`, x.page]);
  await q("INSERT INTO motion_videos (id, page_id, title, status, result_path, clip_name, started_at, finished_at, cost_usd) VALUES ($1, $2, $3, 'done', 'motion/x/result.mp4', $3, now(), now(), $4)", [x.motion, x.page, `Motion ${s}`, x === A ? 700 : 1.5]);
  await q("INSERT INTO motion_videos (id, page_id, title, status, clip_path, clip_name) VALUES ($1, $2, $3, 'draft', 'motion/x/clip.mp4', $3)", [x.draftMotion, x.page, `Motion ${s}`]);
  await q("INSERT INTO page_data_suggestions (id, page_id, field, current, proposed, why, provider) VALUES ($1, $2, 'persona', $3, $3, $3, 'p')", [x.suggestion, x.page, `Suggestion ${s}`]);
  await q("INSERT INTO page_ideas (id, page_id, title, description, format, why, provider) VALUES ($1, $2, $3, $3, 'photo', $3, 'p')", [x.idea, x.page, `Idea ${s}`]);
  for (const [id, kind] of [[x.chat, "message"], [x.comment, "comment"]] as const)
    await q("INSERT INTO inbox_threads (id, page_id, kind, fb_id, person_id, person_name, snippet, unread, needs_reply, last_fan_at) VALUES ($1, $2, $3, $4, $5, $6, $6, true, true, now() - interval '2 minutes')", [id, x.page, kind, `fb-${id}`, `fan-${x.letter}`, `Fan ${s}`]);
  await q("INSERT INTO inbox_items (id, thread_id, fb_id, from_page, sender_id, text, created_at) SELECT gen_random_uuid(), $1, 'm' || n || $2, n % 2 = 0, 'fan', $2, (SELECT last_fan_at FROM inbox_threads WHERE id = $1) - (9 - n) * interval '1 minute' FROM generate_series(1, 9) n", [x.chat, `Message ${s}`]);
  await q("INSERT INTO inbox_items (id, thread_id, fb_id, from_page, sender_id, text, created_at) VALUES ($1, $2, $3, false, 'fan', $4, now())", [x.commentItem, x.comment, `c-${x.letter}`, `Comment ${s}`]);
  await q("INSERT INTO inbox_drafts (thread_id, text) VALUES ($1, $2)", [x.chat, `Reply ${s}`]);
  await q("INSERT INTO inbox_person_notes (page_id, person_id, notes) VALUES ($1, $2, $3)", [x.page, `fan-${x.letter}`, `Notes ${s}`]);
  await q("INSERT INTO saved_replies (page_id, name, text, sort) VALUES ($1, $2, $2, 1)", [x.page, `Saved ${s}`]);
  await q("INSERT INTO automation_pages (page_id, mode) VALUES ($1, 'test')", [x.page]);
  await q("INSERT INTO automation_events (page_id, kind, at) VALUES ($1, 'mode', now() - interval '1 day')", [x.page]);
  await q("INSERT INTO automation_workflows (id, page_id, status, graph, deployed_at) VALUES ($1, $2, 'old', $3, now() - interval '1 day'), (gen_random_uuid(), $2, 'live', $3, now()), (gen_random_uuid(), $2, 'draft', $3, NULL)", [x.version, x.page, JSON.stringify(graph)]);
  await q("INSERT INTO automation_runs (id, page_id, thread_id, trigger_mid, mode, outcome, reply_text, message_at, finished_at, workflow_id) VALUES ($1, $2, $3, 'old', 'test', 'test', $4, now(), now(), $5)", [x.run, x.page, x.chat, `Run ${s}`, x.version]);
  await q("INSERT INTO post_automations (page_id, enabled, weekday, hour, posts, character_id, steer) VALUES ($1, true, 1, 9, 2, $2, $3)", [x.page, x.character, `Steer ${s}`]);
  await q("INSERT INTO ai_spend (id, feature, what, model, page_id, user_id, cost_usd, rating, duration_ms, workspace_id) VALUES ($1, 'text', 'Movie caption', $2, $3, $4, $5, 5, 900, $6)", [x.caption, `Model ${s}`, x.page, x.owner, x === A ? 500 : 0.25, x.workspace]);
  // A photo's cost, a request whose cost and speed are still to be asked for, and one from long ago.
  await q("INSERT INTO ai_spend (id, feature, what, model, page_id, user_id, cost_usd, generation_id, created_at, workspace_id) VALUES (gen_random_uuid(), 'photo', 'Photo', $1, $2, $3, 0.5, NULL, now(), $5), (gen_random_uuid(), 'text', 'Movie caption', $1, $2, $3, NULL, $4, now() - interval '1 hour', $5), (gen_random_uuid(), 'text', 'Movie caption', $1, $2, $3, 0.1, NULL, $6, $5)", [
    `Model ${s}`, x.page, x.owner, `gen-${s}`, x.workspace, x === A ? "2025-01-15" : new Date(),
  ]);
  await q("INSERT INTO wardrobe_outfits (id, kind, name, group_name, custom, sort, workspace_id, image, image_at) VALUES ($1, 'saved', $2, 'Saved', $3, 1, $4, $5, now())", [x.outfit, `Outfit ${s}`, JSON.stringify({ pieces: [{ id: "baby-tee" }], layered: false }), x.workspace, png]);
  await q("INSERT INTO photo_presets (id, workspace_id, kind, name, prompt, image) VALUES ($1, $2, 'shot', $3, 'a wide shot', $4)", [x.preset, x.workspace, `Preset ${s}`, png]);
  await q("INSERT INTO ai_connections (id, workspace_id, user_id, client_id, client_name, page_ids, scopes, connected_at) VALUES ($1, $2, $3, 'https://chatgpt.com/x', $4, ARRAY[$5], ARRAY['pages:read','pages:publish'], now())", [x.connection, x.workspace, x.owner, `App ${s}`, x.page]);
  await q("INSERT INTO ai_media (id, connection_id, workspace_id, path, mime, bytes, sha256, expires_at) VALUES ($1, $2, $3, $4, 'image/png', 10, 'x', now() + interval '1 day')", [x.media, x.connection, x.workspace, `ai-media/${x.media}.png`]);
  await q("INSERT INTO ai_actions (id, workspace_id, connection_id, user_id, page_id, tool, status, summary, input, input_hash, expires_at) VALUES ($1, $2, $3, $4, $5, 'publish_photo', 'waiting', $6, $7, 'h', now() + interval '1 hour')", [
    x.action, x.workspace, x.connection, x.owner, x.page, `Post ${s}`, JSON.stringify({ page_id: x.page, message: s, media: [x.media] }),
  ]);
  await q("INSERT INTO ai_groups (id, workspace_id, connection_id, replaced_at) VALUES ($1, $2, $3, now())", [x.list, x.workspace, x.connection]);
  await q("INSERT INTO ai_actions (id, workspace_id, connection_id, user_id, page_id, tool, status, summary, input, input_hash, expires_at, group_id, group_at) VALUES ($1, $2, $3, $4, $5, 'publish_video', 'waiting', $6, $7, 'l', now() + interval '1 hour', $8, 0)", [
    x.listed, x.workspace, x.connection, x.owner, x.page, `Video ${s}`, JSON.stringify({ page_id: x.page, title: `Video ${s}`, message: s }), x.list,
  ]);
  await q("INSERT INTO access_requests (id, email, name) VALUES ($1, $2, $3)", [x.request, `asks-${x.letter.repeat(8)}@isolation.test`, `Asks ${s}`]);
}

/** Every row that is A's or mentions A, and the shared catalog: what nobody from B may change or add to. */
async function ofA(): Promise<Record<string, string[]>> {
  const tables = (await q<{ t: string }>("SELECT table_name AS t FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY 1")).map((r) => r.t);
  const rows = await q<{ t: string; x: string }>(tables.map((t) => `SELECT '${t}' AS t, x::text AS x FROM ${t} x WHERE x::text ~ '${MARK.source}|${FIRST_WORKSPACE}'${t.startsWith("wardrobe") ? " OR workspace_id IS NULL" : ""}`).join(" UNION ALL ") + " ORDER BY 1, 2");
  const out: Record<string, string[]> = {};
  for (const r of rows) (out[r.t] ??= []).push(r.x);
  return out;
}

before(async () => {
  if (!TEST_DB) return;
  const admin = new pg.Client({ connectionString: TEST_DB });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${NAME}`);
  await admin.end();
  await db.ready();
  const { templateGraph } = await import("./automation/templates.js");
  const g = templateGraph("creator_chat");
  graph = g;
  agent = g.nodes.find((n) => n.kind === "agent")!.config;
  models = { models: [{ id: "own-model", gateway: "openai/gpt-image-2", label: "Own", api: "images" }], defaultId: "own-model" };
  globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
    const headers = JSON.stringify([...new Headers(init?.headers).entries()]);
    const sent = `${String(url instanceof Request ? url.url : url)} ${headers} ${init?.body instanceof URLSearchParams || typeof init?.body === "string" ? String(init.body) : ""}`;
    asked.push(sent);
    const answer = facebook(String(url), sent);
    return answer ? Response.json(answer) : Response.json({ error: { message: "stand-in: refused", code: 2 } }, { status: 400 });
  }) as typeof fetch;
  await fill(A);
  await fill(B);
  const { createSession, COOKIE } = await import("./auth.js");
  for (const x of [A, B]) for (const role of ["owner", "helper"] as const) cookies[`${role} ${x.letter}`] = `${COOKIE}=${await createSession(x[role], x.workspace)}`;
  const { getPageSettings } = await import("./pageSettings.js");
  const { inWorkspace } = await import("./workspace.js");
  pageSettings = { ...(await inWorkspace(FIRST_WORKSPACE, () => getPageSettings(A.page)))!, persona: "changed" };
  const { buildApp } = await import("./app.js");
  app = await buildApp((r) => r.method !== "HEAD" && r.method !== "OPTIONS" && routes.add(`${r.method} ${r.url}`));
  await app.ready();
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

test("every address of the server has a case", { skip }, () => {
  const known = new Set([...Object.keys(cases()), ...WITHOUT_SESSION, CONNECT]);
  assert.deepEqual([...routes].filter((r) => !known.has(r)), [], "new routes need a case in this file");
  assert.deepEqual([...known].filter((r) => !routes.has(r)), [], "these no longer exist");
});

test("someone from another workspace gets nothing from any address", { skip, timeout: 240_000 }, async () => {
  const before = await ofA();
  const wrong: string[] = [];
  for (const [route, c] of Object.entries(cases())) {
    const method = route.split(" ")[0]!;
    for (const who of ["owner b", "helper b"]) {
      asked = [];
      const url = urlOf(route, c, A);
      const r = await call(who, method, url, c.body?.(A));
      const said = `${who}: ${route} → ${r.status} ${r.text.slice(0, 160)}`;
      if (MARK.test(r.text)) wrong.push(`${said} (shows A's data)`);
      if (r.status >= 500 && !(c.about === "own" && [502, 503].includes(r.status))) wrong.push(`${said} (server error)`);
      if (c.about === "id" && ![403, 404].includes(r.status)) wrong.push(`${said} (should not be found)`);
      if (c.about === "id" && who === "owner b" && r.status !== 404 && !/^(PATCH|DELETE) .*(wardrobe|access-requests)/.test(route)) wrong.push(`${said} (should be 404)`);
      if (asked.some((a) => MARK.test(a) || a.includes(PLATFORM_KEY))) wrong.push(`${said} (used A's token or the platform's key)`);
      const now = await ofA();
      try {
        assert.deepEqual(now, before);
      } catch (e) {
        wrong.push(`${said} (changed A) ${e instanceof Error ? e.message.slice(0, 600) : ""}`);
        break;
      }
    }
  }
  assert.deepEqual(wrong, []);
});

test("A's things can't be used from inside B either", { skip }, async () => {
  const before = await ofA();
  const wrong: string[] = [];
  /** B's own addresses, with A's ids in the body or as the second id. */
  const mixed: [string, string, object?][] = [
    ["PATCH", `/api/batches/${B.batch}`, { pageId: A.page }],
    ["GET", `/api/batches/${B.batch}/artwork/${A.movieArt}/image`],
    ["DELETE", `/api/batches/${B.batch}/artwork/${A.movieArt}`],
    ["POST", `/api/batches/${B.batch}/artwork`, { aspect: "9:16", reference: { characterId: A.character } }],
    ["POST", `/api/batches/${B.batch}/artwork`, { aspect: "9:16", reference: { assetId: A.photo } }],
    ["POST", "/api/uploads/abort", { batchId: B.batch, key: `uploads/${A.batch}/a.mp4`, uploadId: "u" }],
    ["POST", `/api/batches/${B.batch}/files`, { kind: "video", pathname: `uploads/${A.batch}/a.mp4`, name: "a.mp4" }],
    ["PATCH", `/api/photo-posts/${B.post}`, { characterId: A.character }],
    ["PATCH", `/api/photo-posts/${B.post}`, { imageId: A.photo }],
    ["PATCH", `/api/photo-posts/${B.post}`, { imageIds: [A.photo] }],
    ["PATCH", `/api/photo-posts/${B.post}`, { outfit: A.outfit }],
    ["POST", `/api/photo-posts/${B.post}/images`, { prompt: "on a beach", style: "phone", aspect: "4:5", characterId: A.character }],
    ["POST", `/api/photo-posts/${B.post}/images`, { prompt: "on a beach", style: "phone", aspect: "4:5", outfit: A.outfit }],
    ["PATCH", `/api/photo-posts/${B.post}`, { shot: A.preset }],
    ["POST", `/api/photo-posts/${B.post}/images`, { prompt: "on a beach", style: "phone", aspect: "4:5", shot: A.preset }],
    ["POST", `/api/pages/${B.page}/assets/generate`, { prompt: "on a beach", style: "phone", aspect: "4:5", shot: A.preset }],
    ["GET", `/api/pages/${B.page}/assets/${A.photo}/setup`],
    ["POST", `/api/photo-posts/${B.post}/assets`, { assetIds: [A.image] }],
    ["POST", `/api/pages/${B.page}/post-caption`, { scene: "on a beach", characterId: A.character }],
    ["POST", `/api/pages/${B.page}/assets/generate`, { prompt: "on a beach", style: "phone", aspect: "4:5", characterId: A.character }],
    ["POST", `/api/pages/${B.page}/assets/generate`, { prompt: "on a beach", style: "phone", aspect: "4:5", clothesId: A.clothes }],
    ["DELETE", `/api/pages/${B.page}/assets/references/${A.clothes}`],
    ["DELETE", `/api/pages/${B.page}/assets/${A.image}`],
    ["POST", `/api/pages/${B.page}/assets/${A.image}/new-post`],
    ["POST", `/api/pages/${B.page}/assets/new-post`, { assetIds: [A.image] }],
    ["POST", `/api/pages/${B.page}/assets/${A.image}/character-set`, { characterId: B.character }],
    ["POST", `/api/pages/${B.page}/assets/${B.image}/character-set`, { characterId: A.character }],
    ["PATCH", `/api/page-data/ideas/${B.idea}`, { status: "used", postId: A.post }],
    ["POST", `/api/inbox/threads/${B.chat}/send`, { text: "hello", imageId: A.image }],
    ["PUT", `/api/pages/${B.page}/post-automation`, { enabled: true, weekday: 1, hour: 9, posts: 2, characterId: A.character, steer: "" }],
    ["PUT", `/api/pages/${B.page}/post-automation`, { enabled: false, weekday: 1, hour: 9, posts: 2, characterId: A.character, steer: "" }],
    ["POST", `/api/pages/${B.page}/post-automation/run`, { posts: 2, characterId: A.character, steer: "" }],
    ["POST", `/api/pages/${B.page}/automation/rollback`, { versionId: A.version }],
    ["GET", `/api/pages/${B.page}/automation/watch?run=${A.run}&workflow=${A.version}`],
    ["GET", `/api/pages/${B.page}/automation/runs/${A.run}`],
    ["POST", `/api/motion/${B.draftMotion}/start`, { characterId: A.character, imageId: A.image, title: "t", format: "reel", prompt: "", orientation: "video", keepSound: true, mode: "std", clipSec: 5, clipWidth: 720, clipHeight: 1280 }],
    ["POST", `/api/motion/${B.draftMotion}/start`, { characterId: B.character, imageId: A.image, title: "t", format: "reel", prompt: "", orientation: "video", keepSound: true, mode: "std", clipSec: 5, clipWidth: 720, clipHeight: 1280 }],
    ["POST", `/api/pages/${B.page}/week-plans/prompt`, { start: DAY, tz: "Asia/Manila", posts: 2, characterId: A.character }],
    ["POST", `/api/pages/${B.page}/week-plans`, { start: DAY, tz: "Asia/Manila", posts: 2, characterId: A.character }],
    ["PATCH", `/api/users/${B.helper}`, { pageIds: [A.page, B.page] }],
    ["GET", `/api/spend?pageId=${A.page}`],
    ["GET", `/api/spend/requests?month=2025-01&key=text&pageId=${A.page}`],
    ["GET", "/api/spend?by=person"],
    ["GET", "/api/spend?by=page"],
    ["GET", "/api/spend?by=model"],
  ];
  for (const [method, url, body] of mixed) {
    asked = [];
    const r = await call("owner b", method, url, body);
    const said = `${method} ${url} ${JSON.stringify(body ?? "")} → ${r.status} ${r.text.slice(0, 200)}`;
    if (MARK.test(r.text)) wrong.push(`${said} (shows A's data)`);
    if (r.status >= 500) wrong.push(`${said} (server error)`);
    if (asked.some((a) => MARK.test(a) || a.includes(PLATFORM_KEY))) wrong.push(`${said} (used A's token or the platform's key)`);
    try {
      assert.deepEqual(await ofA(), before);
    } catch (e) {
      wrong.push(`${said} (changed A) ${e instanceof Error ? e.message.slice(0, 600) : ""}`);
      break;
    }
  }
  assert.deepEqual(wrong, []);
  assert.deepEqual(await q("SELECT page_id FROM user_pages WHERE user_id = $1", [B.helper]), [{ page_id: B.page }]);
});

test("each workspace sees its own settings, people, spending and counts", { skip }, async () => {
  const json = async (who: string, url: string) => JSON.parse((await call(who, "GET", url)).text);
  assert.equal((await json("owner a", "/api/settings")).settings.timezone, "Asia/Manila");
  assert.equal((await json("owner b", "/api/settings")).settings.timezone, "Asia/Tokyo", "saved by the test above");
  for (const x of [A, B]) {
    const who = `owner ${x.letter}`;
    assert.deepEqual((await json(who, "/api/pages")).map((p: { id: string }) => p.id), [x.page]);
    assert.deepEqual((await json(who, "/api/me")).user.pageIds, [x.page]);
    const people = (await json(who, "/api/users")).map((u: { id: string }) => u.id);
    assert.ok(people.includes(x.owner) && people.includes(x.helper) && people.length === 2, `${who} sees ${people}`);
    assert.deepEqual(Object.keys((await json(who, "/api/inbox/counts")).pages), [x.page]);
    assert.deepEqual((await json(who, "/api/automation")).pages.map((p: { id: string }) => p.id), [x.page]);
    assert.deepEqual((await json(who, `/api/pages/${x.page}/dashboard`)).contributors.length, 2);
    const list = (await json(who, "/api/batches")).map((b: { id: string }) => b.id);
    assert.ok(list.includes(x.batch) && list.includes(x.loose));
  }
  // A's 1,200 dollars must not count against B's budget.
  const spent = async (who: string) => (await json(who, "/api/spend/budget")).spentUsd as number;
  assert.ok((await spent("owner a")) > 1000);
  assert.ok((await spent("owner b")) < 10);
  // Pausing everything paused B only.
  assert.deepEqual(await q("SELECT page_id, paused_at IS NOT NULL AS paused FROM automation_pages ORDER BY 1"), [{ page_id: A.page, paused: false }, { page_id: B.page, paused: true }]);
});

test("a thumbnail default is one person's, for one Page they can use", { skip }, async () => {
  const other = "7200000002";
  await q("INSERT INTO pages (id, name, token_enc, workspace_id) VALUES ($1, 'Second', 'x', $2)", [other, B.workspace]);
  await q("DELETE FROM thumbnail_defaults");
  const save = async (who: string, page: string, design: object) => (await call(who, "PUT", `/api/pages/${page}/thumbnail-default`, design)).status;
  const list = async (who: string) => JSON.parse((await call(who, "GET", "/api/me")).text).thumbnailDefaults as { pageId: string; design: object }[];
  assert.deepEqual(await list("owner b"), []);

  assert.equal(await save("owner b", B.page, DESIGN), 200);
  assert.equal(await save("helper b", B.page, { ...DESIGN, style: "poster" }), 200);
  assert.deepEqual(await list("owner b"), [{ pageId: B.page, design: DESIGN }], "a colleague's default for the same Page is theirs");
  assert.deepEqual(await list("helper b"), [{ pageId: B.page, design: { ...DESIGN, style: "poster" } }]);

  assert.equal(await save("owner b", other, { ...DESIGN, size: 1.2 }), 200);
  assert.deepEqual((await list("owner b")).map((d) => d.pageId), [other, B.page], "the latest saved comes first");
  assert.equal(await save("owner b", B.page, { ...DESIGN, size: 0.5 }), 200);
  assert.deepEqual(await list("owner b"), [{ pageId: B.page, design: { ...DESIGN, size: 0.5 } }, { pageId: other, design: { ...DESIGN, size: 1.2 } }], "saving again replaces it");

  assert.equal(await save("helper b", other, DESIGN), 403, "not one of their Pages");
  for (const bad of [{ size: 9 }, { colors: ["red", "#FFFFFF"] }, { col: 3 }, { words: "hello" }, { style: "<b>" }]) assert.equal(await save("owner b", B.page, { ...DESIGN, ...bad }), 400, JSON.stringify(bad));

  // Losing the Page hides its default, and removing the Page removes it.
  await q("DELETE FROM user_pages WHERE user_id = $1", [B.helper]);
  assert.deepEqual(await list("helper b"), []);
  await q("INSERT INTO user_pages (user_id, page_id) VALUES ($1, $2)", [B.helper, B.page]);
  await q("DELETE FROM pages WHERE id = $1", [other]);
  assert.deepEqual((await list("owner b")).map((d) => d.pageId), [B.page]);
});

test("a Page held by one workspace can't be connected by another", { skip }, async (t) => {
  t.after(() => (facebook = () => null));
  const before = await ofA();
  const connect = () => call("owner b", "POST", "/api/pages/connect", { token: "a-token-from-the-other-owner" });
  // With a Page's own token.
  facebook = (url) => (/\/me\?/.test(url) ? { id: A.page, name: "Taken" } : /accounts/.test(url) ? { error: { message: "(#100) Tried accessing nonexisting field (accounts)", code: 100 } } : null);
  const one = await connect();
  assert.equal(one.status, 400);
  assert.match(one.text, /already used in another workspace/);
  // With a person's token that also manages a free Page: nothing is written, not even the free one.
  facebook = (url) => (/accounts/.test(url) ? { data: [{ id: "7300000001", name: "Free", access_token: "t1" }, { id: A.page, name: "Taken", access_token: "t2" }] } : /\/me\?/.test(url) ? { id: "1", name: "Person" } : null);
  const two = await connect();
  assert.equal(two.status, 400);
  assert.match(two.text, /already used in another workspace/);
  assert.deepEqual(await q("SELECT 1 FROM pages WHERE id = '7300000001'"), []);
  assert.deepEqual(await ofA(), before);
  // And two owners at the same moment: the write itself refuses.
  facebook = (url) => (/accounts/.test(url) ? { data: [{ id: "7300000001", name: "Free", access_token: "t1" }] } : /\/me\?/.test(url) ? { id: "1", name: "Person" } : null);
  const race = await Promise.all(["owner a", "owner b"].map((w) => call(w, "POST", "/api/pages/connect", { token: "a-token-they-both-have" })));
  assert.deepEqual(race.map((r) => r.status).sort(), [200, 400], race.map((r) => r.text).join());
  await q("DELETE FROM pages WHERE id = '7300000001'");
});

test("a person in two workspaces has the role, Pages and access of the one that is open", { skip }, async () => {
  const { createSession, COOKIE } = await import("./auth.js");
  await q("INSERT INTO workspace_members (workspace_id, user_id, role, status, uploads_per_day, ai_per_day) VALUES ($1, $2, 'contributor', 'active', 3, 4)", [B.workspace, A.owner]);
  await q("INSERT INTO user_pages (user_id, page_id) VALUES ($1, $2)", [A.owner, B.page]);
  cookies.guest = `${COOKIE}=${await createSession(A.owner, B.workspace)}`;
  const me = async (who: string) => {
    const r = await call(who, "GET", "/api/me");
    return r.status === 200 ? JSON.parse(r.text).user : r.status;
  };
  assert.deepEqual([(await me("owner a")).role, (await me("owner a")).pageIds], ["owner", [A.page]]);
  assert.deepEqual([(await me("guest")).role, (await me("guest")).pageIds, (await me("guest")).uploadsPerDay], ["contributor", [B.page], 3]);
  assert.equal((await call("guest", "GET", `/api/pages/${A.page}/dashboard`)).status, 403);
  assert.equal((await call("guest", "GET", "/api/access-requests")).status, 403, "running the platform isn't a role in B");

  // B's owner may disable them in B, and that is all.
  assert.equal((await call("owner b", "PATCH", `/api/users/${A.owner}`, { status: "disabled", name: "renamed", pageIds: [] })).status, 200);
  assert.equal(await me("guest"), 401);
  assert.equal((await me("owner a")).name, "owner SECRET-A", "their name and other workspace stay theirs");

  // A suspended workspace is closed for everyone in it, and only for them.
  await q("UPDATE workspaces SET suspended_at = now() WHERE id = $1", [B.workspace]);
  assert.deepEqual([await me("owner b"), await me("helper b")], [401, 401]);
  assert.equal((await me("owner a")).role, "owner");
  await q("UPDATE workspaces SET suspended_at = NULL WHERE id = $1", [B.workspace]);
  // A session for a workspace they don't belong to opens nothing.
  cookies.stranger = `${COOKIE}=${await createSession(A.helper, B.workspace)}`;
  assert.equal(await me("stranger"), 401);
  await q("DELETE FROM workspace_members WHERE workspace_id = $1 AND user_id = $2", [B.workspace, A.owner]);
});

test("scheduled jobs and webhooks work for each Page inside its own workspace", { skip }, async (t) => {
  t.after(() => (facebook = () => null));
  facebook = (url) => (url.includes("graph.facebook.com") ? { data: [], name: null } : null);
  const { setPageGatewayKey } = await import("./ai/gatewayKey.js");
  const { inPageWorkspace } = await import("./workspace.js");
  await inPageWorkspace(B.page, () => setPageGatewayKey(B.page, "key-that-B-pays-for-itself"));
  await q("UPDATE settings SET value = value || '{\"aiProvider\":\"gateway\"}' WHERE workspace_id = $1 AND key = 'app'", [B.workspace]);
  await q("UPDATE automation_pages SET paused_at = NULL");
  await q("DELETE FROM automation_runs WHERE trigger_mid <> 'old'");
  await q("UPDATE inbox_threads SET last_fan_at = now() - interval '2 minutes', handler = 'none', handed_over_at = NULL WHERE kind = 'message'");
  await q("UPDATE inbox_items i SET created_at = t.last_fan_at, from_page = false FROM inbox_threads t WHERE t.id = i.thread_id AND i.fb_id LIKE 'm9%'");
  await q("UPDATE post_automations SET paused_at = NULL, enabled = true, armed_at = now() - interval '8 days', last_run_at = NULL, problem = NULL");
  const cron = (path: string) => call(null, "GET", path, undefined, { authorization: "Bearer cron-secret-for-this-test" });

  const sync = await cron("/api/cron/sync");
  assert.equal(sync.status, 200);
  assert.deepEqual(JSON.parse(sync.text).results.map((r: { ok: boolean }) => r.ok), [true, true], sync.text);

  asked = [];
  const auto = await cron("/api/cron/automation");
  assert.equal(auto.status, 200, auto.text);
  assert.equal(JSON.parse(auto.text).ran, 2, auto.text);
  const reasons = JSON.stringify([await q("SELECT page_id, outcome, reason FROM automation_runs WHERE trigger_mid <> 'old'"), await q("SELECT page_id, problem FROM post_automations")]);
  assert.doesNotMatch(reasons, /No workspace|not in the app/);
  const paidByB = asked.filter((a) => a.includes(`SECRET-B`));
  assert.ok(paidByB.length && paidByB.every((a) => a.includes("key-that-B-pays-for-itself") && !a.includes(PLATFORM_KEY)), "B's work is paid for with B's own key only");
  assert.ok(!asked.some((a) => a.includes("SECRET-A") && a.includes("key-that-B")), "and never A's work with it");
  assert.ok(!asked.some((a) => a.includes("SECRET-A") && a.includes("SECRET-B")), "nothing sent out mixes the two");

  // A new message for B, the way Meta sends it.
  const { createHmac } = await import("node:crypto");
  const raw = JSON.stringify({ object: "page", entry: [{ id: B.page, messaging: [{ sender: { id: "new-fan" }, recipient: { id: B.page }, timestamp: Date.now(), message: { mid: "hook-1", text: "hi" } }] }] });
  const hook = await app.inject({ method: "POST", url: `/api/webhooks/meta/${B.page}`, headers: { "content-type": "application/json", "x-hub-signature-256": `sha256=${createHmac("sha256", "app-secret-of-b").update(raw).digest("hex")}` }, payload: raw });
  assert.equal(hook.statusCode, 200);
  assert.deepEqual(await q("SELECT t.page_id FROM inbox_items i JOIN inbox_threads t ON t.id = i.thread_id WHERE i.fb_id = 'hook-1'"), [{ page_id: B.page }]);
  await q("DELETE FROM ai_spend WHERE id <> ALL($1::uuid[])", [[A.caption, B.caption]]);
});

test("each workspace adds its own AI keys, and only its own work uses them", { skip, timeout: 60_000 }, async (t) => {
  t.after(() => (facebook = () => null));
  await q("UPDATE pages SET ai_gateway_key_enc = NULL");
  await q("DELETE FROM workspace_ai_keys");
  await q("UPDATE settings SET value = value || '{\"aiProvider\":\"anthropic\",\"ollamaModel\":\"m\",\"gatewayModel\":\"x/m\"}' WHERE key = 'app'");
  const list = async (who: string) => (JSON.parse((await call(who, "GET", "/api/settings/ai-keys")).text) as { keys: { provider: string; source: string | null; last4: string | null }[] }).keys;
  const ready = async (who: string) => JSON.parse((await call(who, "GET", "/api/me")).text).app.aiReady as string[];
  /** What the Page says its AI can do, which decides whether the app shows its AI buttons. */
  const can = async (who: string) => (JSON.parse((await call(who, "GET", "/api/pages")).text) as { ai: object }[]).map((p) => p.ai);
  const put = (who: string, provider: string, key: string | null) => call(who, "PUT", `/api/settings/ai-keys/${provider}`, { key });
  const work = async (who: string, page: string) => {
    asked = [];
    const r = await call(who, "POST", "/api/ai/polish", { kind: "rules", text: "be kind", pageId: page });
    return { ...r, asked: asked.filter((a) => /anthropic\.com|ollama|ai-gateway/.test(a)) };
  };

  // With no key AI is off in B, and says so. A goes on with the app's keys.
  assert.deepEqual([await list("owner b"), await ready("helper b")], [["gateway", "anthropic", "ollama"].map((provider) => ({ provider, source: null, last4: null, fallback: false })), []]);
  assert.ok((await ready("helper a")).includes("gateway"));
  assert.deepEqual([await can("helper b"), await can("helper a")], [[{ text: false, pictures: false }], [{ text: true, pictures: true }]]);
  const off = await work("owner b", B.page);
  assert.deepEqual([off.status, off.asked], [503, []], off.text);
  assert.match(off.text, /no Claude key/);
  const pictures = await call("owner b", "POST", `/api/pages/${B.page}/assets/generate`, { prompt: "on a beach", style: "phone", aspect: "4:5" });
  assert.match(pictures.text, /needs a Vercel AI Gateway key/);

  // Only an owner may, and only a key its provider accepts is saved.
  assert.equal((await put("helper b", "gateway", "b-gateway-key-0000000001")).status, 403);
  assert.equal((await call("helper b", "GET", "/api/settings/ai-keys")).status, 403);
  assert.equal((await put("owner b", "openai", "b-gateway-key-0000000001")).status, 400);
  assert.equal((await put("owner b", "gateway", "short")).status, 400);
  const plain = globalThis.fetch;
  t.after(() => (globalThis.fetch = plain));
  let status = 401;
  globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
    await plain(url as string, init);
    return Response.json(status === 200 ? { data: [], has_more: false, balance: "1" } : { error: { message: "no" } }, { status });
  }) as typeof fetch;
  for (const provider of ["gateway", "anthropic", "ollama"]) {
    status = 401;
    const refused = await put("owner b", provider, `b-${provider}-key-0000000001`);
    assert.deepEqual([refused.status, /refused this key/.test(refused.text)], [400, true], refused.text);
    status = 500;
    assert.equal((await put("owner b", provider, `b-${provider}-key-0000000001`)).status, 502);
  }
  assert.deepEqual(await q("SELECT 1 FROM workspace_ai_keys"), []);

  // Saved: shown as 4 characters, stored encrypted, and used for B alone.
  for (const provider of ["gateway", "anthropic", "ollama"]) {
    status = provider === "ollama" ? 404 : 200; // Ollama: "no such model" means the key was accepted
    asked = [];
    const saved = await put("owner b", provider, `b-${provider}-key-0000000001`);
    assert.equal(saved.status, 200, saved.text);
    assert.ok(!saved.text.includes("key-0"), "the key isn't sent back");
    assert.equal(JSON.parse(saved.text).aiProvider, "gateway", "only the first key moves the default AI");
    assert.ok(asked.length === 1 && asked[0]!.includes(`b-${provider}-key-0000000001`) && !asked[0]!.includes(PLATFORM_KEY));
  }
  assert.deepEqual((await list("owner b")).map((k) => [k.source, k.last4]), Array(3).fill(["workspace", "0001"]));
  assert.ok((await list("owner a")).every((k) => k.source !== "workspace" && k.last4 === null));
  assert.ok(!JSON.stringify(await q("SELECT * FROM workspace_ai_keys")).includes("key-0"));
  assert.equal(JSON.parse((await call("owner b", "GET", "/api/settings")).text).settings.aiProvider, "gateway", "the first key added becomes the default AI");

  globalThis.fetch = plain;
  for (const provider of ["gateway", "anthropic", "ollama"]) {
    assert.equal((await call("owner b", "PUT", "/api/settings", { aiProvider: provider })).status, 200);
    const b = await work("owner b", B.page);
    assert.ok(b.asked.length && b.asked.every((x) => x.includes(`b-${provider}-key-0000000001`) && !x.includes(PLATFORM_KEY)), `${provider}: ${b.status} ${b.text} ${b.asked.join("\n")}`);
    assert.equal((await call("owner a", "PUT", "/api/settings", { aiProvider: provider })).status, 200);
    const a = await work("owner a", A.page);
    assert.ok(a.asked.length && a.asked.every((x) => !x.includes("b-")), `${provider}: ${a.status} ${a.text} ${a.asked.join("\n")}`);
  }
  assert.ok((await work("owner b", B.page)).asked.every((x) => x.startsWith("https://ollama.com/")), "never sent to the app's own Ollama server");
  asked = [];
  await call("owner b", "POST", `/api/pages/${B.page}/assets/generate`, { prompt: "on a beach", style: "phone", aspect: "4:5" });
  assert.ok(asked.some((x) => x.includes("ai-gateway") && x.includes("b-gateway-key-0000000001")), "pictures too");

  // A Page's own key still comes first; removing the workspace's turns AI off again.
  const { encryptSecret } = await import("./security.js");
  await q("UPDATE pages SET ai_gateway_key_enc = $2 WHERE id = $1", [B.page, encryptSecret("the-page-pays-itself")]);
  await call("owner b", "PUT", "/api/settings", { aiProvider: "gateway" });
  assert.ok((await work("owner b", B.page)).asked.every((x) => x.includes("the-page-pays-itself")));
  await q("UPDATE pages SET ai_gateway_key_enc = NULL WHERE id = $1", [B.page]);
  assert.equal((await put("owner b", "gateway", null)).status, 200);
  assert.equal((await work("owner b", B.page)).status, 503);
  assert.deepEqual(await ready("owner b"), ["anthropic", "ollama"]);
  assert.deepEqual(await can("owner b"), [{ text: false, pictures: false }]);
  await q("UPDATE pages SET settings = settings || '{\"aiProvider\":\"anthropic\"}' WHERE id = $1", [B.page]);
  assert.deepEqual(await can("owner b"), [{ text: true, pictures: false }], "the Page's own choice counts");
  await q("UPDATE pages SET ai_gateway_key_enc = $2, settings = settings - 'aiProvider' WHERE id = $1", [B.page, encryptSecret("the-page-pays-itself")]);
  assert.deepEqual(await can("owner b"), [{ text: true, pictures: true }], "and so does its own key");
  await q("UPDATE pages SET ai_gateway_key_enc = NULL WHERE id = $1", [B.page]);
});

test("B's own screens show nothing of A, even with one person in both", { skip, timeout: 120_000 }, async () => {
  // A contributor of A who also works for B, made artwork in both, and used up A's daily limits.
  await q("INSERT INTO workspace_members (workspace_id, user_id, role, status, uploads_per_day, ai_per_day) VALUES ($1, $2, 'contributor', 'active', 5, 5)", [B.workspace, A.helper]);
  await q("INSERT INTO user_pages (user_id, page_id) VALUES ($1, $2)", [A.helper, B.page]);
  await q("INSERT INTO usage_events (user_id, kind, workspace_id) SELECT $1, 'ai', $2 FROM generate_series(1, 5)", [A.helper, A.workspace]);
  await q("INSERT INTO video_artwork (id, page_id, prompt, model, cost_usd, created_by) VALUES (gen_random_uuid(), $1, 'p', 'm', 321, $2)", [A.page, A.helper]);
  const { createSession, COOKIE } = await import("./auth.js");
  cookies.both = `${COOKIE}=${await createSession(A.helper, B.workspace)}`;
  const me = JSON.parse((await call("both", "GET", "/api/me")).text);
  assert.deepEqual([me.user.pageIds, me.usage.ai], [[B.page], 0], "limits are counted per workspace");
  assert.notEqual((await call("both", "POST", `/api/inbox/threads/${B.chat}/draft`, {})).status, 429);
  const people = JSON.parse((await call("owner b", "GET", `/api/pages/${B.page}/dashboard`)).text).contributors as { id: string; spendUsd: number }[];
  assert.deepEqual(people.map((p) => p.id).sort(), [A.helper, B.owner, B.helper].sort());
  assert.equal(people.find((p) => p.id === A.helper)!.spendUsd, 0);
  const { monthSpend } = await import("./motion/motion.js");
  const { inWorkspace } = await import("./workspace.js");
  assert.equal(await inWorkspace(B.workspace, monthSpend), 1.5);

  // Changing them in B leaves A alone: their Pages, their access, and the way in to A they may still have to use.
  const inA = () => q("SELECT m.status, ARRAY(SELECT page_id FROM user_pages WHERE user_id = m.user_id AND page_id = $2) AS pages, (SELECT count(*)::int FROM invites WHERE user_id = m.user_id AND workspace_id = m.workspace_id AND used_at IS NULL) AS links FROM workspace_members m WHERE m.user_id = $1 AND m.workspace_id = $3", [A.helper, A.page, A.workspace]);
  await q("INSERT INTO invites (token_hash, user_id, purpose, expires_at, workspace_id) VALUES ('a-link', $1, 'invite', now() + interval '1 day', $2)", [A.helper, A.workspace]);
  const before = await inA();
  assert.equal((await call("owner b", "PATCH", `/api/users/${A.helper}`, { pageIds: [] })).status, 200);
  await call("owner b", "POST", `/api/users/${A.helper}/resend`); // retires B's links, then fails here: there is no mail
  assert.deepEqual(await inA(), before);
  // Someone of A invited to B by email. The mail can't be sent, so B's half is undone and A's is untouched.
  await q("DELETE FROM workspace_members WHERE workspace_id = $1 AND user_id = $2", [B.workspace, A.helper]);
  assert.ok((await call("owner b", "POST", "/api/users", { email: `helper-${"a".repeat(8)}@isolation.test`, name: "x", pageIds: [B.page] })).status >= 500);
  assert.deepEqual(await inA(), before);
  assert.deepEqual(await q("SELECT 1 FROM workspace_members WHERE workspace_id = $1 AND user_id = $2", [B.workspace, A.helper]), []);
  // Accepting B's invite opens B only: A's stays as it was, and so does its link.
  await q("UPDATE workspace_members SET status = 'invited' WHERE workspace_id = $1 AND user_id = $2", [A.workspace, A.helper]);
  await q("INSERT INTO workspace_members (workspace_id, user_id, role, status, uploads_per_day, ai_per_day) VALUES ($1, $2, 'contributor', 'invited', 5, 5)", [B.workspace, A.helper]);
  const { sha256 } = await import("./security.js");
  // Until they accept, B is told nothing of the account they have, and can't let them in by itself.
  const seen = async () => (JSON.parse((await call("owner b", "GET", "/api/users")).text) as { id: string; name: string; status: string; lastLoginAt: string | null }[]).find((u) => u.id === A.helper)!;
  await q("UPDATE users SET last_login_at = now() WHERE id = $1", [A.helper]);
  assert.deepEqual([(await seen()).name, (await seen()).lastLoginAt], ["", null]);
  for (const status of ["disabled", "active"]) assert.equal((await call("owner b", "PATCH", `/api/users/${A.helper}`, { status })).status, 200);
  assert.equal((await seen()).status, "invited");
  const token = "t".repeat(43);
  await q("INSERT INTO invites (token_hash, user_id, purpose, expires_at, workspace_id) VALUES ($1, $2, 'invite', now() + interval '1 day', $3)", [sha256(token), A.helper, B.workspace]);
  assert.equal((await call(null, "POST", "/api/auth/set-password", { token, password: "made-up-for-this-test" })).status, 200);
  assert.deepEqual(await inA(), [{ ...before[0], status: "invited" }]);
  assert.deepEqual(await q("SELECT status FROM workspace_members WHERE workspace_id = $1 AND user_id = $2", [B.workspace, A.helper]), [{ status: "active" }]);
  await q("DELETE FROM workspace_members WHERE workspace_id = $1 AND user_id = $2", [B.workspace, A.helper]);
  await q("UPDATE workspace_members SET status = 'active' WHERE user_id = $1", [A.helper]);

  // Every address again, now about B's own things.
  const a = await ofA();
  const wrong: string[] = [];
  for (const [route, c] of Object.entries(cases())) {
    asked = [];
    const url = urlOf(route, c, B).replaceAll(A.page, B.page);
    const r = await call("owner b", route.split(" ")[0]!, url, c.body?.(B));
    if (MARK.test(r.text)) wrong.push(`${route} → ${r.status} shows ${MARK.exec(r.text)![0]}: ${r.text.slice(0, 200)}`);
    if (asked.some((x) => MARK.test(x) || x.includes(PLATFORM_KEY))) wrong.push(`${route} sent out A's data or the platform's key`);
  }
  assert.deepEqual(wrong, []);
  assert.deepEqual(await ofA(), a);
});

test("work that names no workspace stops instead of guessing", { skip }, async () => {
  const { getPage, listPages } = await import("./facebook/pages.js");
  const { getSettings } = await import("./settings.js");
  for (const fn of [() => getPage(A.page), listPages, getSettings]) await assert.rejects(async () => fn(), /No workspace is open/);
});

test("A's own owner gets past every lookup, so the refusals above mean something", { skip, timeout: 120_000 }, async () => {
  const wrong: string[] = [];
  for (const [route, c] of Object.entries(cases())) {
    const r = await call("owner a", route.split(" ")[0]!, urlOf(route, c, A), c.body?.(A));
    if (r.text.includes("stand-in: refused")) continue; // it got as far as asking the outside
    if ([400, 401, 403, 404, 500].includes(r.status) && !c.ok?.includes(r.status)) wrong.push(`${route} → ${r.status} ${r.text.slice(0, 200)}`);
  }
  assert.deepEqual(wrong, []);
});

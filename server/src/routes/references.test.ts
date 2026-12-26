import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { FastifyInstance } from "fastify";

/**
 * Clothes and background photos of your own, on a draft and in Generate asset. The rest needs TEST_DATABASE_URL set to
 * a throwaway local Postgres; never a real one: the test writes to it. No request leaves this computer.
 */
const TEST_DB = process.env.TEST_DATABASE_URL;
if (TEST_DB && !/@?(localhost|127\.0\.0\.1)[:/]/.test(TEST_DB)) throw new Error("TEST_DATABASE_URL must be on this computer.");
process.env.VERCEL ??= "1"; // don't load .env
process.env.DATABASE_URL = TEST_DB ?? "postgres://nobody@127.0.0.1:1/none";
process.env.TOKEN_ENCRYPTION_KEY = Buffer.alloc(32, 1).toString("base64");
process.env.AI_GATEWAY_API_KEY = "test";

const OWNER = "00000000-0000-4000-8000-000000000001";
let app: FastifyInstance;
let role: "owner" | "contributor" | null = null;
type Method = "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
const call = async (method: Method, url: string, body?: object) => {
  const r = await app.inject({ method, url, ...(body ? { payload: body } : {}) });
  return { status: r.statusCode, body: r.json() };
};
let sent = "";
let files = 0;
const realFetch = globalThis.fetch;

before(async () => {
  globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
    if (init?.body instanceof FormData) {
      sent = String(init.body.get("prompt"));
      files = [...init.body.values()].filter((v) => typeof v !== "string").length;
    }
    throw new Error("offline");
  }) as typeof fetch;
  const { default: Fastify } = await import("fastify");
  const { openContext } = await import("../workspace.js");
  const { FIRST_WORKSPACE } = await import("../migrations/workspaces.js");
  app = Fastify();
  app.decorateRequest("user", null);
  app.addHook("onRequest", async (req) => {
    req.user = role ? ({ id: OWNER, role, pageIds: ["p1"], workspaceId: FIRST_WORKSPACE, isPlatformAdmin: role === "owner" } as unknown as typeof req.user) : null;
  });
  app.addHook("preValidation", openContext);
  await app.register((await import("./studio.js")).studioRoutes);
  await app.register((await import("./assets.js")).assetRoutes);
});
after(async () => {
  globalThis.fetch = realFetch;
  await app.close();
  await (await import("../db.js")).pool.end();
});

test("only the super admin can add or remove clothes and background photos", async () => {
  const id = "00000000-0000-4000-8000-0000000000aa";
  for (const [who, status] of [["contributor", 403], [null, 401]] as const) {
    role = who;
    for (const url of [`/api/photo-posts/${id}/references/clothes`, `/api/pages/p1/assets/references/${id}`]) assert.equal((await call("DELETE", url)).status, status);
    assert.equal((await call("PUT", `/api/photo-posts/${id}/references/clothes`, { jpeg: "x" })).status, status);
    assert.equal((await call("POST", "/api/pages/p1/assets/references", { jpeg: "x" })).status, status);
  }
});

test("clothes and background photos on a real database", { skip: !TEST_DB }, async (t) => {
  const { one, q } = await import("../db.js");
  role = "owner";
  await q("INSERT INTO users (id, email, role, status) VALUES ($1, 'owner@example.test', 'owner', 'active') ON CONFLICT DO NOTHING", [OWNER]);
  await q("INSERT INTO pages (id, name) VALUES ('p1', 'Test Page') ON CONFLICT DO NOTHING");
  const jpeg = (n: number) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(300, n), Buffer.from([0xff, 0xd9])]).toString("base64");
  const kept = async (id: string) => (await one<{ kept: boolean }>("SELECT image IS NOT NULL AS kept FROM ai_images WHERE id = $1", [id]))!.kept;
  const id = (await call("POST", "/api/pages/p1/photo-posts", {})).body.post.id as string;
  const put = async (kind: string, n: number) => (await call("PUT", `/api/photo-posts/${id}/references/${kind}`, { jpeg: jpeg(n) })).body.post;
  const pick = { prompt: "at a café", style: "phone", aspect: "4:5", model: "gpt-image-2", outfit: "y2k", place: "beach" };

  await t.test("a draft keeps one of each; replacing or removing drops the old photo", async () => {
    const first = (await put("clothes", 1)).clothesId;
    const both = await put("background", 2);
    assert.ok(both.clothesId === first && both.backgroundId);
    const second = (await put("clothes", 3)).clothesId;
    assert.deepEqual([await kept(first), await kept(second)], [false, true]);
    assert.equal((await call("PATCH", `/api/photo-posts/${id}`, { caption: "hi" })).body.post.clothesId, second);
    assert.equal((await call("DELETE", `/api/photo-posts/${id}/references/clothes`)).body.post.clothesId, null);
    assert.equal(await kept(second), false);
    assert.equal((await call("PUT", `/api/photo-posts/${id}/references/hat`, { jpeg: jpeg(1) })).status, 400);
  });

  await t.test("the photos go with the prompt and replace the outfit and place picks", async () => {
    await put("clothes", 4);
    await call("POST", `/api/photo-posts/${id}/images`, { ...pick, hair: "messy-bun" });
    assert.equal(files, 2);
    assert.doesNotMatch(sent, /^(Outfit|Place):/m);
    assert.match(sent, /^Hair: /m);
    assert.match(sent, /Image 1 shows the clothes: .*\nImage 2 shows the place: /);
    await call("DELETE", `/api/photo-posts/${id}/references/clothes`);
    await call("DELETE", `/api/photo-posts/${id}/references/background`);
    sent = "";
    // Without a photo nothing is sent as a file, so the picks are back in the prompt (checked in the wardrobe tests).
    await call("POST", `/api/photo-posts/${id}/images`, pick);
    assert.equal(sent, "");
  });

  await t.test("Generate asset: used once added, refused once dropped, never listed in Assets", async () => {
    const add = await call("POST", "/api/pages/p1/assets/references", { jpeg: jpeg(5) });
    const clothesId = add.body.id as string;
    const make = () => call("POST", "/api/pages/p1/assets/generate", { ...pick, characterId: null, clothesId, backgroundId: null });
    await make();
    assert.match(sent, /^Place: /m);
    assert.match(sent, /Image 1 shows the clothes/);
    const list = await call("GET", "/api/pages/p1/assets");
    assert.ok(!JSON.stringify(list.body).includes(clothesId));
    await call("DELETE", `/api/pages/p1/assets/references/${clothesId}`);
    assert.equal(await kept(clothesId), false);
    assert.equal((await make()).status, 404);
  });
});

test("a new photo replaces a single one, and never drops the others from a post with several", { skip: !TEST_DB }, async () => {
  const { q } = await import("../db.js");
  role = "owner";
  await q("INSERT INTO users (id, email, role, status) VALUES ($1, 'owner@example.test', 'owner', 'active') ON CONFLICT DO NOTHING", [OWNER]);
  await q("INSERT INTO pages (id, name) VALUES ('p1', 'Test Page') ON CONFLICT DO NOTHING");
  const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(300, 7), Buffer.from([0xff, 0xd9])]).toString("base64");
  const id = (await call("POST", "/api/pages/p1/photo-posts", {})).body.post.id as string;
  const add = async () => (await call("POST", `/api/photo-posts/${id}/uploads`, { jpeg })).body as { image: { id: string }; post: { imageIds: string[] } };
  const a = await add();
  assert.deepEqual(a.post.imageIds, [a.image.id]);
  const b = await add();
  assert.deepEqual(b.post.imageIds, [b.image.id]);
  await call("PATCH", `/api/photo-posts/${id}`, { imageIds: [a.image.id, b.image.id] });
  const c = await add();
  assert.deepEqual(c.post.imageIds, [a.image.id, b.image.id]);
  // Plan a week swaps the first; the rest stay.
  const swapped = await call("PATCH", `/api/photo-posts/${id}`, { imageIds: [c.image.id, b.image.id] });
  assert.deepEqual(swapped.body.post.imageIds, [c.image.id, b.image.id]);
});

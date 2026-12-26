import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { FastifyInstance } from "fastify";

/**
 * A reference photo, character (Figma 87) or video frame (Figma 90) on thumbnail artwork. Needs TEST_DATABASE_URL set to a throwaway local
 * Postgres; never a real one: the test writes to it. No request leaves this computer.
 */
const TEST_DB = process.env.TEST_DATABASE_URL;
if (TEST_DB && !/@?(localhost|127\.0\.0\.1)[:/]/.test(TEST_DB)) throw new Error("TEST_DATABASE_URL must be on this computer.");
process.env.VERCEL ??= "1"; // don't load .env
process.env.DATABASE_URL = TEST_DB ?? "postgres://nobody@127.0.0.1:1/none";
process.env.TOKEN_ENCRYPTION_KEY = Buffer.alloc(32, 1).toString("base64");
process.env.AI_GATEWAY_API_KEY = "test";

const id = (n: number) => `00000000-0000-4000-8000-0000000087${String(n).padStart(2, "0")}`;
const OWNER = "00000000-0000-4000-8000-000000000001"; // one super admin per workspace: the tests that share a database share this one
const HELPER = id(2);
const [MARA, EMPTY, ELSEWHERE] = [id(3), id(4), id(5)];
const [ASSET, OTHER_ASSET, LOOSE] = [id(6), id(7), id(8)];
const PAGE = "p-artref";
const OTHER = "p-artref-2";
const jpegBytes = (n: number, size = 300) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(size, n), Buffer.from([0xff, 0xd9])]);
const jpeg = jpegBytes(1).toString("base64");

let app: FastifyInstance;
let role: "owner" | "contributor" = "owner";
/** What was sent out: the writer's instructions, the painter's prompt and its files. */
let system = "";
let prompt = "";
let files = 0;
/** Paid requests only. */
let calls = 0;
const realFetch = globalThis.fetch;

const make = async (body: object, movie = "m-artref") => {
  system = prompt = "";
  files = calls = 0;
  const r = await app.inject({ method: "POST", url: `/api/batches/${movie}/artwork`, payload: { model: "gpt-image-2", aspect: "9:16", ...body } });
  return { status: r.statusCode, body: r.json() };
};

before(async () => {
  globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
    if (init?.method !== "POST") throw new Error("offline"); // the model price list, which costs nothing
    calls++;
    if (String(url).endsWith("/chat/completions")) {
      system = JSON.parse(String(init!.body)).messages[0].content;
      return Response.json({ choices: [{ message: { content: JSON.stringify({ prompt: "The person in the reference photo stands on a pier at night.", title: "The Last Boat" }) } }] });
    }
    const form = init?.body instanceof FormData ? init.body : null;
    prompt = form ? String(form.get("prompt")) : JSON.parse(String(init!.body)).prompt;
    files = form ? [...form.values()].filter((v) => typeof v !== "string").length : 0;
    return Response.json({ data: [{ b64_json: jpegBytes(9).toString("base64") }] });
  }) as typeof fetch;
  const { default: Fastify } = await import("fastify");
  const { openContext } = await import("../workspace.js");
  const { FIRST_WORKSPACE } = await import("../migrations/workspaces.js");
  app = Fastify({ bodyLimit: 1024 * 1024 });
  app.decorateRequest("user", null);
  app.addHook("onRequest", async (req) => {
    req.user = { id: role === "owner" ? OWNER : HELPER, role, pageIds: [PAGE], workspaceId: FIRST_WORKSPACE, isPlatformAdmin: role === "owner" } as unknown as typeof req.user;
  });
  app.addHook("preValidation", openContext);
  await app.register((await import("./api.js")).apiRoutes);
});
after(async () => {
  globalThis.fetch = realFetch;
  await app.close();
  await (await import("../db.js")).pool.end();
});

test("the photo's shape is checked: one kind at a time, no address, nothing unknown", async () => {
  const { ArtworkReference } = await import("../studio/artworkReference.js");
  const ok = (v: unknown) => ArtworkReference.safeParse(v).success;
  assert.ok(ok({ jpeg }) && ok({ assetId: ASSET }) && ok({ characterId: MARA }));
  assert.ok(!ok({ jpeg, assetId: ASSET }) && !ok({}) && !ok({ url: "https://example.test/a.jpg" }) && !ok({ jpeg: `data:image/jpeg;base64,${jpeg}` }));
  assert.ok(ok({ jpeg, frameAt: 0 }) && ok({ jpeg, frameAt: 42.3 }));
  assert.ok(!ok({ frameAt: 3 }) && !ok({ jpeg, frameAt: -1 }) && !ok({ jpeg, frameAt: "3" }) && !ok({ assetId: ASSET, frameAt: 3 }));
});

test("a reference on a movie's artwork", { skip: !TEST_DB }, async (t) => {
  const { one, q } = await import("../db.js");
  const { FIRST_WORKSPACE } = await import("../migrations/workspaces.js");
  await q("INSERT INTO users (id, email, role, status) VALUES ($1, 'owner@example.test', 'owner', 'active'), ($2, 'h87@example.test', 'contributor', 'active') ON CONFLICT DO NOTHING", [OWNER, HELPER]);
  await q("INSERT INTO pages (id, name) VALUES ($1, 'A'), ($2, 'B') ON CONFLICT DO NOTHING", [PAGE, OTHER]);
  await q("INSERT INTO settings (workspace_id, key, value) VALUES ($1, 'app', $2) ON CONFLICT (workspace_id, key) DO UPDATE SET value = excluded.value", [FIRST_WORKSPACE, JSON.stringify({ aiProvider: "gateway", gatewayModel: "test/writer" })]);
  await q("INSERT INTO batches (id, title, description, page_id, uploaded_by, workspace_id) VALUES ('m-artref', 'The Last Boat', 'An old sailor with a white beard.', $1, $2, $3) ON CONFLICT DO NOTHING", [PAGE, HELPER, FIRST_WORKSPACE]);
  await q("INSERT INTO characters (id, page_id, name) VALUES ($1, $4, 'Mara'), ($2, $4, 'Empty'), ($3, $5, 'Elsewhere') ON CONFLICT DO NOTHING", [MARA, EMPTY, ELSEWHERE, PAGE, OTHER]);
  await q("DELETE FROM ai_images WHERE page_id IN ($1, $2)", [PAGE, OTHER]);
  for (let i = 0; i < 6; i++) await q("INSERT INTO ai_images (id, page_id, character_id, purpose, source, image, in_set) VALUES (gen_random_uuid(), $1, $2, 'character', 'upload', $3, true)", [PAGE, MARA, jpegBytes(i)]);
  await q("INSERT INTO ai_images (id, page_id, purpose, source, image) VALUES ($1, $4, 'post', 'upload', $6), ($2, $5, 'post', 'upload', $6), ($3, $4, 'reference', 'upload', $6)", [ASSET, OTHER_ASSET, LOOSE, PAGE, OTHER, jpegBytes(3)]);
  const stored = async () => (await one<{ n: number }>("SELECT count(*)::int AS n FROM ai_images WHERE page_id = $1", [PAGE]))!.n;

  await t.test("without one, it works as before", async () => {
    const r = await make({});
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual([files, r.body.artwork.refsUsed, r.body.artwork.frameAt], [0, 0, null]);
    assert.doesNotMatch(system + prompt, /reference photo of|reference images show/);
  });

  await t.test("a contributor's own photo goes along, the writer is told, and it is not stored", async () => {
    role = "contributor";
    const before = await stored();
    const r = await make({ reference: { jpeg }, title: "The Last Boat", instructions: "Lanterns" });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual([files, r.body.artwork.refsUsed], [1, 1]);
    assert.match(system, /Do not describe or guess their face/);
    assert.match(prompt, /The reference images show this exact person[\s\S]*letter the film title "The Last Boat"[\s\S]*Direction from the user: Lanterns$/);
    assert.equal(await stored(), before);
    const list = await app.inject({ method: "GET", url: "/api/batches/m-artref/artwork" });
    assert.equal(list.json().artwork[0].refsUsed, 1);
  });

  await t.test("a contributor's video frame: the scene is kept, its moment is recorded, and it is not stored", async () => {
    role = "contributor";
    const before = await stored();
    const r = await make({ reference: { jpeg, frameAt: 42.3 }, title: "The Last Boat", instructions: "Make it night" });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual([files, r.body.artwork.refsUsed, r.body.artwork.frameAt], [1, 1, 42.3]);
    assert.match(system, /the scene in the reference frame/);
    assert.doesNotMatch(system, /the person in the reference photo/);
    assert.match(prompt, /a frame from this film[\s\S]*the clothes they wear and the place[\s\S]*letter the film title "The Last Boat"[\s\S]*Direction from the user: Make it night$/);
    assert.doesNotMatch(prompt, /Do not copy the reference photos' clothes/);
    assert.equal(await stored(), before);
    const list = await app.inject({ method: "GET", url: "/api/batches/m-artref/artwork" });
    assert.equal(list.json().artwork[0].frameAt, 42.3);
  });

  await t.test("a contributor can't use characters or Assets", async () => {
    role = "contributor";
    for (const reference of [{ characterId: MARA }, { assetId: ASSET }]) assert.deepEqual([(await make({ reference })).status, calls], [403, 0]);
  });

  await t.test("the super admin can: a character's first 4 pictures, or one from Assets", async () => {
    role = "owner";
    assert.equal((await make({ reference: { characterId: MARA } })).body.artwork.refsUsed, 4);
    assert.equal(files, 4);
    assert.equal((await make({ reference: { assetId: ASSET } })).body.artwork.refsUsed, 1);
  });

  await t.test("another Page's, a loose clothes photo, or a character without pictures is refused before anything is spent", async () => {
    role = "owner";
    for (const [reference, status] of [[{ characterId: ELSEWHERE }, 404], [{ assetId: OTHER_ASSET }, 404], [{ assetId: LOOSE }, 404], [{ characterId: EMPTY }, 409]] as const)
      assert.deepEqual([(await make({ reference })).status, calls], [status, 0]);
  });

  await t.test("a file that isn't a JPEG, and a model that can't use photos, are refused before anything is spent", async () => {
    assert.deepEqual([(await make({ reference: { jpeg: Buffer.alloc(200, 1).toString("base64") } })).status, calls], [400, 0]);
    const r = await make({ model: "kling-4", reference: { jpeg } });
    assert.deepEqual([r.status, calls], [400, 0]);
    assert.match(r.body.error, /can't use reference photos/);
    const f = await make({ model: "kling-4", reference: { jpeg, frameAt: 1 } });
    assert.deepEqual([f.status, calls], [400, 0]);
    assert.match(f.body.error, /can't use a video frame/);
  });

  await t.test("a photo of nearly 3 MB fits in the request", async () => {
    assert.equal((await make({ reference: { jpeg: jpegBytes(5, 2.8 * 1024 ** 2).toString("base64") } })).status, 200);
  });
});

import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { FastifyInstance } from "fastify";

/**
 * Who may use the wardrobe, and, with TEST_DATABASE_URL set to a throwaway local Postgres, the catalog itself.
 * Never point TEST_DATABASE_URL at a real database: the test writes to it.
 */
const TEST_DB = process.env.TEST_DATABASE_URL;
if (TEST_DB && !/@?(localhost|127\.0\.0\.1)[:/]/.test(TEST_DB)) throw new Error("TEST_DATABASE_URL must be on this computer.");
process.env.VERCEL ??= "1"; // don't load .env
process.env.DATABASE_URL = TEST_DB ?? "postgres://nobody@127.0.0.1:1/none";
process.env.TOKEN_ENCRYPTION_KEY = Buffer.alloc(32, 1).toString("base64");

const OWNER = "00000000-0000-4000-8000-000000000001";
let app: FastifyInstance;
let role: "owner" | "contributor" | null = null;
type Method = "GET" | "POST" | "PATCH" | "PUT";
const call = async (method: Method, url: string, body?: object) => {
  const r = await app.inject({ method, url, ...(body ? { payload: body } : {}) });
  return { status: r.statusCode, body: r.headers["content-type"]?.toString().includes("json") ? r.json() : r.rawPayload };
};

before(async () => {
  const { default: Fastify } = await import("fastify");
  const { openContext } = await import("../workspace.js");
  const { FIRST_WORKSPACE } = await import("../migrations/workspaces.js");
  const { wardrobeRoutes } = await import("./wardrobe.js");
  const { studioRoutes } = await import("./studio.js");
  app = Fastify();
  app.decorateRequest("user", null);
  app.addHook("onRequest", async (req) => {
    req.user = role ? ({ id: OWNER, role, pageIds: ["p1"], workspaceId: FIRST_WORKSPACE, isPlatformAdmin: role === "owner" } as unknown as typeof req.user) : null;
  });
  app.addHook("preValidation", openContext);
  await app.register(wardrobeRoutes);
  await app.register(studioRoutes);
});
after(async () => {
  await app.close();
  await (await import("../db.js")).pool.end();
});

const ROUTES: [Method, string][] = [
  ["GET", "/api/wardrobe"],
  ["POST", "/api/wardrobe/preview"],
  ["POST", "/api/wardrobe/saved"],
  ["POST", "/api/wardrobe/items"],
  ["PATCH", "/api/wardrobe/items/baby-tee"],
  ["POST", "/api/wardrobe/outfits"],
  ["PATCH", "/api/wardrobe/outfits/y2k"],
  ["POST", "/api/wardrobe/attributes"],
  ["PATCH", "/api/wardrobe/attributes/fitted"],
  ["POST", "/api/wardrobe/hair"],
  ["PATCH", "/api/wardrobe/hair/long-waves"],
  ["POST", "/api/wardrobe/hair/long-waves/generate-image"],
  ["GET", "/api/wardrobe/items/baby-tee/image"],
  ["PUT", "/api/wardrobe/items/baby-tee/image"],
  ["POST", "/api/wardrobe/items/baby-tee/generate-image"],
];
test("only the super admin can read, edit or generate for the wardrobe", async () => {
  for (const [method, url] of ROUTES) {
    role = "contributor";
    assert.equal((await call(method, url, method === "GET" ? undefined : {})).status, 403, `${method} ${url}`);
    role = null;
    assert.equal((await call(method, url, method === "GET" ? undefined : {})).status, 401, `${method} ${url}`);
  }
});

test("the catalog on a real database", { skip: !TEST_DB }, async (t) => {
  const { one, q } = await import("../db.js");
  role = "owner";
  await q("INSERT INTO users (id, email, role, status) VALUES ($1, 'owner@example.test', 'owner', 'active') ON CONFLICT DO NOTHING", [OWNER]);
  await q("INSERT INTO pages (id, name) VALUES ('p1', 'Test Page') ON CONFLICT DO NOTHING");
  const stamp = Date.now().toString(36);
  const draft = async () => (await call("POST", "/api/pages/p1/photo-posts", {})).body.post.id as string;

  await t.test("lists the whole seed", async () => {
    const { body } = await call("GET", "/api/wardrobe");
    assert.ok(body.items.length >= 105 && body.outfits.length >= 65 && body.attributes.length >= 47);
    assert.equal(body.outfits.find((o: { id: string }) => o.id === "trench-coat").image, "/presets/outfit/trench-coat.jpg");
  });

  await t.test("a draft from before the catalog still opens, saves and builds the same line", async () => {
    const id = await draft();
    await q("UPDATE photo_posts SET outfit = 'cottagecore', outfit_colour = 'cream' WHERE id = $1", [id]);
    const { post } = (await call("GET", `/api/photo-posts/${id}`)).body;
    assert.deepEqual([post.outfit, post.outfitColour, post.outfitCustom], ["cottagecore", "cream", null]);
    // An app tab opened before the update sends no custom fields.
    const saved = await call("PATCH", `/api/photo-posts/${id}`, { outfit: "cottagecore", outfitColour: "cream", caption: "hi" });
    assert.equal(saved.status, 200);
    const { text } = (await call("POST", "/api/wardrobe/preview", { outfit: "cottagecore", outfitColour: "cream" })).body;
    assert.match(text.line, /^Puff-sleeve prairie dress to mid-calf, cardigan, woven basket\. Main colour: cream/);
  });

  await t.test("a draft keeps a custom outfit; the last kind set wins; clearing empties it", async () => {
    const id = await draft();
    const custom = { pieces: [{ id: "baby-tee", colour: "pink" }, { id: "baggy-jeans" }], layered: false };
    const a = await call("PATCH", `/api/photo-posts/${id}`, { outfitCustom: custom, outfitOccasion: "shopping" });
    assert.deepEqual([a.body.post.outfitCustom, a.body.post.outfitOccasion, a.body.post.outfit], [custom, "shopping", null]);
    assert.equal((await call("PATCH", `/api/photo-posts/${id}`, { outfit: "y2k" })).body.post.outfitCustom, null);
    assert.equal((await call("PATCH", `/api/photo-posts/${id}`, { outfit: "nope" })).status, 400);
    assert.equal((await call("PATCH", `/api/photo-posts/${id}`, { outfitCustom: { pieces: [{ id: "nope" }], layered: false } })).status, 400);
    await call("PATCH", `/api/photo-posts/${id}`, { outfitCustom: custom });
    const cleared = (await call("POST", `/api/photo-posts/${id}/clear`)).body.post;
    assert.deepEqual([cleared.outfit, cleared.outfitCustom, cleared.outfitOccasion], [null, null, null]);
  });

  await t.test("a contradiction is refused before anything is generated", async () => {
    const since = new Date(Date.now() - 1000).toISOString();
    const id = await draft();
    const r = await call("POST", `/api/photo-posts/${id}/images`, { prompt: "at a café", style: "phone", aspect: "4:5", model: "x", outfitCustom: { pieces: [{ id: "slip-dress" }, { id: "baby-tee" }], layered: false } });
    assert.equal(r.status, 400);
    assert.match(r.body.error, /Layer on purpose/);
    // Only this file's Page, window and feature: other test files write to the same ledger.
    const paid = await one<{ n: number }>("SELECT count(*)::int AS n FROM ai_spend WHERE feature = 'photo' AND page_id = 'p1' AND created_at >= $1", [since]);
    assert.equal(paid!.n, 0);
  });

  await t.test("saves an outfit, refuses the same name, replaces when asked, and uses it by id", async () => {
    const name = `Mall day ${stamp}`;
    const body = { name, custom: { pieces: [{ id: "baby-tee" }, { id: "denim-skirt" }], layered: false }, occasion: "shopping" };
    const first = await call("POST", "/api/wardrobe/saved", body);
    assert.equal(first.status, 200);
    const again = await call("POST", "/api/wardrobe/saved", { ...body, name: name.toUpperCase() });
    assert.equal(again.status, 409);
    const replaced = await call("POST", "/api/wardrobe/saved", { ...body, custom: { pieces: [{ id: "maxi-dress" }], layered: false }, replace: true });
    assert.equal(replaced.body.outfit.id, first.body.outfit.id);
    assert.match((await call("POST", "/api/wardrobe/preview", { outfit: first.body.outfit.id })).body.text.line, /^Flowing ankle-length dress\./);
    assert.equal((await call("POST", "/api/wardrobe/saved", { ...body, name: `${name} 2`, custom: { pieces: [{ id: "maxi-dress" }, { id: "baby-tee" }], layered: false } })).status, 400);
  });

  await t.test("adds, edits and archives a piece; an archived one still dresses old drafts", async () => {
    const fields = { name: `Test Kimono ${stamp}`, category: "outerwear", prompt: "Long open kimono.", tags: ["Light", "light"], aesthetics: ["boho-chic"], occasions: ["travel"], materials: ["silk"], canChange: ["colour"], spot: null };
    const made = (await call("POST", "/api/wardrobe/items", fields)).body.item;
    assert.equal(made.id, `test-kimono-${stamp}`);
    assert.deepEqual(made.tags, ["light"]);
    assert.equal((await call("POST", "/api/wardrobe/items", fields)).body.item.id, `test-kimono-${stamp}-2`);
    const renamed = (await call("PATCH", `/api/wardrobe/items/${made.id}`, { name: "Renamed", archived: true })).body.item;
    assert.deepEqual([renamed.id, renamed.name, renamed.archived], [made.id, "Renamed", true]);
    assert.match((await call("POST", "/api/wardrobe/preview", { outfitCustom: { pieces: [{ id: made.id }], layered: false } })).body.text.line, /^Long open kimono\./);
    assert.equal((await call("PATCH", `/api/wardrobe/items/${made.id}`, { archived: false })).body.item.archived, false);
    assert.equal((await call("PATCH", `/api/wardrobe/items/${made.id}`, { category: "accessories" })).status, 400);
    assert.equal((await call("PATCH", `/api/wardrobe/items/${made.id}`, { category: "accessories", spot: "neck" })).body.item.spot, "neck");
    assert.equal((await call("PATCH", `/api/wardrobe/items/${made.id}`, { category: "tops" })).body.item.spot, null);
    assert.equal((await call("POST", "/api/wardrobe/items", { ...fields, aesthetics: ["nope"] })).status, 400);
    assert.equal((await call("PATCH", "/api/wardrobe/items/nope", { name: "x" })).status, 404);
  });

  await t.test("outfits and attributes", async () => {
    const made = (await call("POST", "/api/wardrobe/outfits", { name: `Café ${stamp}`, group: "Aesthetics", prompt: "Linen everything.", tags: [], occasions: ["brunch"] })).body.outfit;
    assert.deepEqual([made.id, made.kind], [`cafe-${stamp}`, "aesthetic"]);
    assert.equal((await call("PATCH", `/api/wardrobe/outfits/${made.id}`, { group: "Work" })).status, 400);
    const attr = (await call("POST", "/api/wardrobe/attributes", { kind: "fit", label: `Boxy ${stamp}`, words: "boxy", categories: ["tops"], excludes: ["fitted"] })).body.attribute;
    assert.equal((await call("PATCH", `/api/wardrobe/attributes/${attr.id}`, { archived: true })).body.attribute.archived, true);
    assert.equal((await call("PATCH", `/api/wardrobe/attributes/${attr.id}`, { kind: "material" })).status, 400);
  });

  await t.test("hairstyles: listed, kept on a draft, refused when unknown, cleared", async () => {
    const { body } = await call("GET", "/api/wardrobe");
    assert.ok(body.hair.length >= 35 && body.hairColours.length === 24 && body.hairBangs.length === 5);
    assert.equal(body.hair[0].image, "/presets/hair/long-waves.jpg");
    const id = await draft();
    const a = (await call("PATCH", `/api/photo-posts/${id}`, { hair: "space-buns", hairColour: "pastel-blue", hairBangs: "wispy" })).body.post;
    assert.deepEqual([a.hair, a.hairColour, a.hairBangs], ["space-buns", "pastel-blue", "wispy"]);
    assert.equal((await call("PATCH", `/api/photo-posts/${id}`, { caption: "hi" })).body.post.hair, "space-buns");
    assert.equal((await call("PATCH", `/api/photo-posts/${id}`, { hair: "nope" })).status, 400);
    assert.equal((await call("PATCH", `/api/photo-posts/${id}`, { hairColour: "nope" })).status, 400);
    const off = (await call("PATCH", `/api/photo-posts/${id}`, { hair: null })).body.post;
    assert.deepEqual([off.hair, off.hairColour, off.hairBangs], [null, null, null]);
    await call("PATCH", `/api/photo-posts/${id}`, { hair: "space-buns" });
    assert.equal((await call("POST", `/api/photo-posts/${id}/clear`)).body.post.hair, null);
  });

  await t.test("a hairstyle and an outfit never argue, and a clip is sent once", async () => {
    const preview = async (b: object) => (await call("POST", "/api/wardrobe/preview", b)).body;
    const both = await preview({ outfit: "y2k", hair: "messy-bun", hairColour: "copper", character: true });
    assert.doesNotMatch(both.text.keep, /hairstyle/);
    assert.match(both.hair.line, /undone bun.*Hair colour: copper red/);
    assert.match(both.hair.keep, /replaces any hair described above/);
    assert.match((await preview({ outfit: "y2k" })).text.keep, /same face, hairstyle,/);
    assert.equal((await preview({ hair: "messy-bun" })).hair.keep, null);
    const custom = { pieces: [{ id: "baby-tee" }, { id: "claw-clip" }], layered: false };
    assert.match((await preview({ outfitCustom: custom, hair: "messy-bun" })).text.line, /claw clip/i);
    assert.doesNotMatch((await preview({ outfitCustom: custom, hair: "claw-clip-updo" })).text.line, /claw clip/i);
    assert.equal((await preview({ outfitCustom: { pieces: [{ id: "claw-clip" }], layered: false }, hair: "claw-clip-updo" })).text, null);
    assert.equal((await call("POST", "/api/wardrobe/preview", { hair: "nope" })).status, 400);
  });

  await t.test("adds, edits, archives and pictures a hairstyle", async () => {
    const fields = { name: `Test Mullet ${stamp}`, group: "Short and medium", prompt: "A soft modern mullet.", tags: ["Edgy"], canChange: ["colour"] };
    const made = (await call("POST", "/api/wardrobe/hair", fields)).body.hair;
    assert.deepEqual([made.id, made.tags, made.image], [`test-mullet-${stamp}`, ["edgy"], null]);
    const edited = (await call("PATCH", `/api/wardrobe/hair/${made.id}`, { group: "Down", canChange: [], archived: true })).body.hair;
    assert.deepEqual([edited.group, edited.canChange, edited.archived], ["Down", [], true]);
    assert.equal((await call("POST", "/api/wardrobe/preview", { hair: made.id, hairColour: "copper" })).body.hair.line, "A soft modern mullet.");
    assert.equal((await call("PATCH", `/api/wardrobe/hair/${made.id}`, { group: "Nope" })).status, 400);
    assert.equal((await call("PATCH", "/api/wardrobe/hair/nope", { name: "x" })).status, 404);
    const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200, 7), Buffer.from([0xff, 0xd9])]);
    const { entry } = (await call("PUT", `/api/wardrobe/hair/${made.id}/image`, { jpeg: jpeg.toString("base64") })).body;
    assert.ok(jpeg.equals((await call("GET", entry.image)).body as Buffer));
  });

  await t.test("keeps a thumbnail and serves it", async () => {
    const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200, 7), Buffer.from([0xff, 0xd9])]);
    const { entry } = (await call("PUT", "/api/wardrobe/items/belt/image", { jpeg: jpeg.toString("base64") })).body;
    assert.match(entry.image, /^\/api\/wardrobe\/items\/belt\/image\?v=\d+$/);
    const got = await call("GET", entry.image);
    assert.ok(jpeg.equals(got.body as Buffer));
    assert.equal((await call("GET", "/api/wardrobe/items/tote-bag/image")).status, 404);
    assert.equal((await call("PUT", "/api/wardrobe/items/belt/image", { jpeg: Buffer.alloc(200, 1).toString("base64") })).status, 400);
    await q("UPDATE wardrobe_items SET image = NULL, image_at = NULL WHERE id = 'belt'");
  });
});

import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { FastifyInstance } from "fastify";

/**
 * Using a photo's setup again, and presets made from your own photos (Figma 80, 81). The database part needs
 * TEST_DATABASE_URL set to a throwaway local Postgres; never a real one: the test writes to it. No request leaves this
 * computer: a stand-in answers for the image and text models.
 */
const TEST_DB = process.env.TEST_DATABASE_URL;
if (TEST_DB && !/@?(localhost|127\.0\.0\.1)[:/]/.test(TEST_DB)) throw new Error("TEST_DATABASE_URL must be on this computer.");
process.env.VERCEL ??= "1"; // don't load .env
process.env.DATABASE_URL = TEST_DB ?? "postgres://nobody@127.0.0.1:1/none";
process.env.TOKEN_ENCRYPTION_KEY = Buffer.alloc(32, 1).toString("base64");
process.env.AI_GATEWAY_API_KEY = "test";

const { setupFromPrompt } = await import("../studio/setup.js");
const { presetOutfitLine } = await import("../studio/wardrobePrompt.js");
const { hairText } = await import("../studio/hairPrompt.js");
const { placeLine, shotLine } = await import("../studio/presets.js");
const { referenceNote } = await import("../studio/referenceNote.js");
const { STYLES } = await import("../studio/studio.js");

const OWNER = "00000000-0000-4000-8000-000000000001";
const VISION = "openai/sees";
let app: FastifyInstance;
let role: "owner" | "contributor" = "owner";
type Method = "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
const call = async (method: Method, url: string, body?: object) => {
  const r = await app.inject({ method, url, ...(body ? { payload: body } : {}) });
  return { status: r.statusCode, body: r.headers["content-type"]?.toString().includes("json") ? r.json() : r.rawPayload };
};
const jpeg = (n: number) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(300, n), Buffer.from([0xff, 0xd9])]).toString("base64");
let sent = "";
let chat: { model: string; messages: { role: string; content: unknown }[] } | null = null;
let answer: object = {};
const realFetch = globalThis.fetch;

before(async () => {
  globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
    if (String(url).endsWith("/v1/models"))
      return Response.json({
        data: [VISION, "openai/blind"].map((id) => ({ id, name: id, type: "language", tags: ["structured-output"], modalities: { input: id === VISION ? ["text", "image"] : ["text"], output: ["text"] }, pricing: { input: "0.000001", output: "0.000002" } })),
      });
    if (String(url).endsWith("/chat/completions")) {
      chat = JSON.parse(String(init?.body));
      return Response.json({ id: "gen-1", usage: { prompt_tokens: 900, completion_tokens: 80, cost: 0.002 }, choices: [{ message: { content: JSON.stringify(answer) } }] });
    }
    const body = init?.body;
    if (/\/images\//.test(String(url)) && body) {
      sent = body instanceof FormData ? String(body.get("prompt")) : JSON.parse(String(body)).prompt;
      return Response.json({ data: [{ b64_json: jpeg(9) }], usage: { input_tokens: 10, output_tokens: 10 } });
    }
    throw new Error("offline");
  }) as typeof fetch;
  const { default: Fastify } = await import("fastify");
  const { openContext } = await import("../workspace.js");
  const { FIRST_WORKSPACE } = await import("../migrations/workspaces.js");
  app = Fastify();
  app.decorateRequest("user", null);
  app.addHook("onRequest", async (req) => {
    req.user = { id: OWNER, role, pageIds: ["p-setup"], workspaceId: FIRST_WORKSPACE, isPlatformAdmin: false } as unknown as typeof req.user;
  });
  app.addHook("preValidation", openContext);
  await app.register((await import("./studio.js")).studioRoutes);
  await app.register((await import("./assets.js")).assetRoutes);
  await app.register((await import("./wardrobe.js")).wardrobeRoutes);
  await app.register((await import("./ownPresets.js")).ownPresetRoutes);
});
after(async () => {
  globalThis.fetch = realFetch;
  await app.close();
  await (await import("../db.js")).pool.end();
});

test("an older photo's setup is read back from its prompt, and what doesn't match is named", () => {
  const cat = {
    outfits: [{ id: "tee", line: "A white tee." }, { id: "tee-jeans", line: "A white tee. Blue jeans." }],
    hair: [{ id: "bun", line: "A messy bun." }],
    occasions: [{ id: "travel", words: "travelling" }],
  };
  const attributes = new Map([["travel", { id: "travel", kind: "occasion" as const, label: "Travel", words: "travelling", categories: [], excludes: [] }]]);
  const build = (o: { shot?: string; outfit?: string }) =>
    [
      "Photograph of Ana, a fictional adult (not a real person).",
      "Appearance: Tall.\nMood: not a preset, part of the look.",
      `Shot: ${o.shot ?? shotLine("waist-up")}`,
      `Outfit: ${o.outfit ?? presetOutfitLine("A white tee. Blue jeans.", "black", "travel", { attributes })}`,
      `Hair: ${hairText({ prompt: "A messy bun.", canChange: ["colour", "bangs"] }, { hairColour: "teal", hairBangs: "wispy" }, true).line}`,
      `Place: ${placeLine("cafe-window", "rainy")}`,
      "Scene: Laughing\nShot: my own words",
      STYLES.editorial,
      "Photorealistic, natural skin texture and realistic proportions, sharp focus. No text, captions, logos or watermarks.",
    ].join("\n") + `\n\n${referenceNote({ character: 2, clothes: true, name: "Ana" })}`;
  const { setup, lost } = setupFromPrompt(build({}), ["r1", "r2", "r3"], cat);
  assert.deepEqual(setup, {
    prompt: "Laughing\nShot: my own words", style: "editorial", shot: "waist-up", mood: null, outfit: "tee-jeans", outfitColour: "black", outfitCustom: null, outfitOccasion: "travel",
    hair: "bun", hairColour: "teal", hairBangs: "wispy", place: "cafe-window", environment: "rainy", clothesId: "r3", backgroundId: null,
  });
  assert.deepEqual(lost, ["mood"]);
  const other = setupFromPrompt(build({ shot: "From far away.", outfit: "A gown." }), [], cat);
  assert.deepEqual([other.setup.shot, other.setup.outfit, other.setup.outfitColour], [null, null, null]);
  assert.deepEqual(other.lost.sort(), ["mood", "outfit", "shot"]);
});

test("only the super admin can use any of it", async () => {
  role = "contributor";
  const id = "00000000-0000-4000-8000-0000000000aa";
  for (const [m, url] of [["GET", `/api/pages/p-setup/assets/${id}/setup`], ["POST", "/api/own-presets/read"], ["POST", "/api/own-presets"], ["PATCH", `/api/own-presets/shot/own-${id}`], ["GET", `/api/own-presets/own-${id}/image`]] as const)
    assert.equal((await call(m, url, m === "GET" ? undefined : {})).status, 403, url);
  role = "owner";
});

test("on a real database", { skip: !TEST_DB }, async (t) => {
  const { one, q } = await import("../db.js");
  await q("INSERT INTO users (id, email, role, status) VALUES ($1, 'owner@example.test', 'owner', 'active') ON CONFLICT DO NOTHING", [OWNER]);
  await q("INSERT INTO pages (id, name) VALUES ('p-setup', 'Test Page') ON CONFLICT DO NOTHING");
  const kept = async (id: string) => (await one<{ kept: boolean }>("SELECT image IS NOT NULL AS kept FROM ai_images WHERE id = $1", [id]))!.kept;
  const PICK = { characterId: null, prompt: "at a café", style: "editorial", aspect: "1:1", model: "gpt-image-2" };
  const make = async (more: object) => (await call("POST", "/api/pages/p-setup/assets/generate", { ...PICK, ...more })).body.image.id as string;
  const setupOf = async (id: string) => (await call("GET", `/api/pages/p-setup/assets/${id}/setup`)).body;

  await t.test("a new photo keeps its setup, whatever happens to its prompt", async () => {
    const custom = { pieces: [{ id: "baby-tee", colour: "black" }], layered: false };
    const id = await make({ shot: "waist-up", mood: null, outfitCustom: custom, hair: "messy-bun", hairColour: "teal", place: "beach", environment: "morning" });
    await q("UPDATE ai_images SET prompt = 'gone' WHERE id = $1", [id]);
    const { setup, lost } = await setupOf(id);
    assert.deepEqual(lost, []);
    assert.deepEqual(setup, {
      prompt: "at a café", style: "editorial", shot: "waist-up", mood: null, outfit: null, outfitColour: null, outfitCustom: custom, outfitOccasion: null, hair: "messy-bun", hairColour: "teal", hairBangs: null,
      place: "beach", environment: "morning", clothesId: null, backgroundId: null, characterId: null, model: "gpt-image-2", aspect: "1:1",
    });
  });

  await t.test("a photo from before setups were kept is read back; a model that is gone is named", async () => {
    const id = await make({ shot: "waist-up", outfit: "y2k", outfitColour: "black", place: "beach" });
    await q("UPDATE ai_images SET setup = NULL, model = 'flux-3.1' WHERE id = $1", [id]);
    const { setup, lost } = await setupOf(id);
    assert.deepEqual([setup.shot, setup.outfit, setup.outfitColour, setup.place, setup.prompt, setup.style, setup.model], ["waist-up", "y2k", "black", "beach", "at a café", "editorial", null]);
    assert.deepEqual(lost, ["model"]);
  });

  await t.test("a clothes photo stays as long as a photo made with it, and can be used again", async () => {
    const { dropOldLooseReferences } = await import("../assets/assets.js");
    const clothesId = (await call("POST", "/api/pages/p-setup/assets/references", { jpeg: jpeg(1) })).body.id as string;
    const unused = (await call("POST", "/api/pages/p-setup/assets/references", { jpeg: jpeg(2) })).body.id as string;
    const first = await make({ clothesId, outfit: "y2k" });
    await call("DELETE", `/api/pages/p-setup/assets/references/${clothesId}`); // the drawer closing
    await q("UPDATE ai_images SET created_at = now() - interval '3 days' WHERE purpose = 'reference'");
    await dropOldLooseReferences();
    assert.deepEqual([await kept(clothesId), await kept(unused)], [true, false]);
    const { setup, lost } = await setupOf(first);
    assert.deepEqual([setup.clothesId, setup.outfit, lost], [clothesId, null, []]);
    const second = await make({ clothesId });
    await call("DELETE", `/api/pages/p-setup/assets/${first}`);
    await dropOldLooseReferences();
    assert.equal(await kept(clothesId), true);
    await q("UPDATE ai_images SET image = NULL WHERE id = $1", [clothesId]);
    assert.deepEqual((await setupOf(second)).lost, ["clothes"]);
    await q("UPDATE ai_images SET image = $2 WHERE id = $1", [clothesId, Buffer.from(jpeg(1), "base64")]);
    await call("DELETE", `/api/pages/p-setup/assets/${second}`);
    await dropOldLooseReferences();
    assert.equal(await kept(clothesId), false);
  });

  await t.test("a draft's clothes photo outlives the draft when a library photo was made with it", async () => {
    const post = (await call("POST", "/api/pages/p-setup/photo-posts", {})).body.post.id as string;
    const clothesId = (await call("PUT", `/api/photo-posts/${post}/references/clothes`, { jpeg: jpeg(3) })).body.post.clothesId as string;
    const other = (await call("PUT", `/api/photo-posts/${post}/references/background`, { jpeg: jpeg(4) })).body.post.backgroundId as string;
    const id = await make({ clothesId });
    await call("DELETE", `/api/photo-posts/${post}`);
    assert.deepEqual([await kept(clothesId), await kept(other)], [true, false]);
    assert.equal((await setupOf(id)).setup.clothesId, clothesId);
  });

  await t.test("uploads have no setup, and a copy in a post keeps the original's", async () => {
    const up = (await call("POST", "/api/pages/p-setup/assets", { jpeg: jpeg(5) })).body.id as string;
    assert.equal((await call("GET", `/api/pages/p-setup/assets/${up}/setup`)).status, 409);
    const id = await make({ shot: "waist-up" });
    const copy = (await call("POST", `/api/pages/p-setup/assets/${id}/new-post`)).body.post.imageId as string;
    assert.equal((await setupOf(copy)).setup.shot, "waist-up");
  });

  await t.test("a photo is read by the Page's text model, and nothing is saved", async () => {
    const read = (kind: string) => call("POST", "/api/own-presets/read", { kind, jpeg: jpeg(6), pageId: "p-setup" });
    const model = (m: string) => q("UPDATE pages SET settings = jsonb_build_object('aiProvider', 'gateway', 'aiModel', $1::text) WHERE id = 'p-setup'", [m]);
    await model("openai/blind");
    chat = null;
    const blind = await read("outfit");
    assert.equal(blind.status, 409);
    assert.match(blind.body.error, /can't look at photos/);
    assert.equal(chat, null);

    await model(VISION);
    answer = { result: "ok", shows: "outfit", reason: "", name: "Linen set", prompt: `A cream linen shirt,\nwide trousers. ${"Long words here. ".repeat(40)}` };
    const ok = (await read("outfit")).body;
    assert.deepEqual([ok.result, ok.name, ok.model, ok.costUsd], ["ok", "Linen set", "Sees", 0.002]);
    assert.ok(ok.prompt.length <= 400 && !ok.prompt.includes("\n") && ok.prompt.endsWith("."));
    const parts = chat!.messages[1]!.content as { type: string; image_url?: { url: string } }[];
    assert.equal(parts[1]!.image_url!.url, `data:image/jpeg;base64,${jpeg(6)}`);
    assert.equal((await one<{ n: number }>("SELECT count(*)::int AS n FROM ai_spend WHERE what = 'Photo reading' AND page_id = 'p-setup'"))!.n, 1);
    answer = { result: "other", shows: "place", reason: "", name: "", prompt: "" };
    assert.deepEqual([(await read("outfit")).body.shows, (await read("place")).body.shows], ["place", null]);
    answer = { result: "refused", shows: "nothing", reason: "The photo is too blurry to read.", name: "", prompt: "" };
    assert.equal((await read("hair")).body.reason, "The photo is too blurry to read.");
    assert.equal((await one<{ n: number }>("SELECT count(*)::int AS n FROM photo_presets"))!.n, 0);
  });

  await t.test("what you add works like a preset in every kind, and only you can change it", async () => {
    const add = async (kind: string) => (await call("POST", "/api/own-presets", { kind, name: `My ${kind}`, prompt: `Own ${kind} wording.`, jpeg: jpeg(7) })).body.entry;
    const e = Object.fromEntries(await Promise.all(["shot", "mood", "outfit", "hair", "place"].map(async (k) => [k, await add(k)])));
    const id = await make({ shot: e.shot.id, mood: e.mood.id, outfit: e.outfit.id, outfitColour: "black", hair: e.hair.id, hairColour: "teal", place: e.place.id, environment: "rainy" });
    for (const line of ["Shot: Own shot wording.", "Mood: Own mood wording.", "Outfit: Own outfit wording. Main colour: black", "Hair: Own hair wording. Hair colour: deep teal", "Place: Own place wording. Time and weather: rainy"]) assert.ok(sent.includes(line), line);
    assert.equal((await setupOf(id)).setup.shot, e.shot.id);
    const lists = (await call("GET", "/api/image-presets")).body;
    assert.deepEqual([lists.shots[0].label, lists.shots[0].own, lists.places[0].id], ["My shot", true, e.place.id]);
    assert.ok(Buffer.isBuffer((await call("GET", lists.shots[0].image)).body));
    const wardrobe = (await call("GET", "/api/wardrobe")).body;
    assert.deepEqual([wardrobe.outfits.find((o: { id: string }) => o.id === e.outfit.id).own, wardrobe.outfits.find((o: { id: string }) => o.id === "y2k").own, wardrobe.hair.find((h: { id: string }) => h.id === e.hair.id).own], [true, false, true]);

    for (const k of ["shot", "outfit", "hair"]) assert.equal((await call("PATCH", `/api/own-presets/${k}/${e[k].id}`, { prompt: `New ${k} wording.` })).status, 200);
    assert.equal((await call("PATCH", "/api/own-presets/outfit/y2k", { name: "Mine" })).status, 404);
    assert.equal((await call("PATCH", `/api/own-presets/mood/${e.shot.id}`, { name: "x" })).status, 404);
    // Removed: still works where it is used.
    assert.equal((await call("PATCH", `/api/own-presets/shot/${e.shot.id}`, { archived: true })).body.entry.archived, true);
    await make({ shot: e.shot.id });
    assert.match(sent, /^Shot: New shot wording\.$/m);

    const post = (await call("POST", "/api/pages/p-setup/photo-posts", {})).body.post.id as string;
    assert.equal((await call("PATCH", `/api/photo-posts/${post}`, { shot: e.shot.id, place: e.place.id })).body.post.place, e.place.id);
    assert.equal((await call("PATCH", `/api/photo-posts/${post}`, { shot: "own-00000000-0000-4000-8000-0000000000ff" })).status, 400);
    assert.equal((await call("PATCH", `/api/photo-posts/${post}`, { shot: "nope" })).status, 400);
  });
});

import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { FastifyInstance } from "fastify";

/** Who may see AI spend and, with TEST_DATABASE_URL set to a throwaway local Postgres, the token totals. Never point it at a real database. */
const TEST_DB = process.env.TEST_DATABASE_URL;
if (TEST_DB && !/@?(localhost|127\.0\.0\.1)[:/]/.test(TEST_DB)) throw new Error("TEST_DATABASE_URL must be on this computer.");
process.env.VERCEL ??= "1"; // don't load .env
process.env.DATABASE_URL = TEST_DB ?? "postgres://nobody@127.0.0.1:1/none";
process.env.TOKEN_ENCRYPTION_KEY = Buffer.alloc(32, 1).toString("base64");

const OWNER = "00000000-0000-4000-8000-000000000001";
let app: FastifyInstance;
let role: "owner" | "contributor" | null = null;
const get = async (url: string) => {
  const r = await app.inject({ method: "GET", url });
  return { status: r.statusCode, body: r.json() };
};

before(async () => {
  const { default: Fastify } = await import("fastify");
  const { openContext } = await import("../workspace.js");
  const { FIRST_WORKSPACE } = await import("../migrations/workspaces.js");
  const { spendRoutes } = await import("./spend.js");
  app = Fastify();
  app.decorateRequest("user", null);
  app.addHook("onRequest", async (req) => {
    req.user = role ? ({ id: OWNER, role, pageIds: [], workspaceId: FIRST_WORKSPACE, isPlatformAdmin: role === "owner" } as unknown as typeof req.user) : null;
  });
  app.addHook("preValidation", openContext);
  await app.register(spendRoutes);
});
after(async () => {
  await app.close();
  await (await import("../db.js")).pool.end();
});

test("only the super admin sees AI spend", async () => {
  for (const url of ["/api/spend", "/api/spend/requests?month=2020-03&key=text", "/api/spend/budget"]) {
    role = "contributor";
    assert.equal((await get(url)).status, 403, url);
    role = null;
    assert.equal((await get(url)).status, 401, url);
  }
});

test("token totals on a real database", { skip: !TEST_DB }, async () => {
  const { q } = await import("../db.js");
  role = "owner";
  await q("DELETE FROM ai_spend WHERE created_at < '2021-01-01'");
  const add = (feature: string, tIn: number | null, tOut: number | null, cost: number | null, at: string) =>
    q("INSERT INTO ai_spend (id, feature, what, model, tokens_in, tokens_out, cost_usd, created_at) VALUES (gen_random_uuid(), $1, 'Test', 'a/b', $2, $3, $4, $5)", [feature, tIn, tOut, cost, at]);
  await add("text", 1000, 200, 0.01, "2020-03-02T12:00Z");
  await add("text", 500, null, null, "2020-03-02T13:00Z");
  await add("photo", null, null, 0.04, "2020-03-05T12:00Z");
  await add("text", 9, 9, 0.01, "2020-04-05T12:00Z");

  const { body } = await get("/api/spend?month=2020-03");
  assert.deepEqual(body.tokens, { in: 1500, out: 200 });
  assert.equal(body.untokened, 1);
  assert.equal(body.days[1].tokensIn, 1500);
  assert.equal(body.days[1].tokensOut, 200);
  assert.equal(body.days[4].tokensIn, 0);
  const group = (k: string) => body.groups.find((g: { key: string }) => g.key === k);
  assert.deepEqual(group("text").tokens, { in: 1500, out: 200 });
  assert.equal(group("photo").tokens, null, "no tokens reported is null, not zero");

  const text = await get("/api/spend/requests?month=2020-03&key=text");
  assert.deepEqual(text.body.requests.map((r: { tokens: unknown }) => r.tokens), [{ in: 500, out: 0 }, { in: 1000, out: 200 }]);
  assert.equal((await get("/api/spend/requests?month=2020-03&key=photo")).body.requests[0].tokens, null);
  assert.equal((await get("/api/spend?month=2020-02")).body.tokens, null, "an empty month has no tokens");
});

test("caption stars: who may give them, and the averages", { skip: !TEST_DB }, async () => {
  const { requestContext } = await import("../spend/context.js");
  const { FIRST_WORKSPACE } = await import("../migrations/workspaces.js");
  requestContext.enterWith({ userId: null, workspaceId: FIRST_WORKSPACE });
  const { q } = await import("../db.js");
  const { rateCaption, recordSpend, textModelRatings } = await import("../spend/spend.js");
  const asUser = (id: string, role = "contributor") => ({ id, role });
  const WRITER = "00000000-0000-4000-8000-0000000000aa";
  await q("INSERT INTO users (id, email, role, status) VALUES ($1, 'writer@example.test', 'contributor', 'active') ON CONFLICT DO NOTHING", [WRITER]);
  const model = `test/model-${Date.now()}`;
  const make = async (what: string) => {
    const id = (await recordSpend({ feature: "text", what, model, costUsd: 0.01 }))!;
    await q("UPDATE ai_spend SET user_id = $2 WHERE id = $1", [id, WRITER]);
    return id;
  };
  const a = await make("Movie caption");
  const b = await make("Photo caption");
  const reply = await make("Inbox reply");
  assert.equal(await rateCaption(a, 5, asUser(WRITER)), true);
  assert.equal(await rateCaption(a, 1, asUser(OWNER)), false, "someone else's caption");
  assert.equal(await rateCaption(b, 2, asUser(OWNER, "owner")), true);
  assert.equal(await rateCaption(reply, 5, asUser(WRITER)), false, "only captions are rated");
  assert.deepEqual((await textModelRatings())[model], { average: 3.5, count: 2 });
  await rateCaption(b, null, asUser(WRITER));
  assert.deepEqual((await textModelRatings())[model], { average: 5, count: 1 });
});

test("response times: the median per model, and old requests filled in from AI Gateway", { skip: !TEST_DB }, async (t) => {
  const { requestContext } = await import("../spend/context.js");
  const { FIRST_WORKSPACE } = await import("../migrations/workspaces.js");
  requestContext.enterWith({ userId: null, workspaceId: FIRST_WORKSPACE });
  const { q } = await import("../db.js");
  const { recordSpend, textModelTimes, timeUntimed } = await import("../spend/spend.js");
  const model = `test/timed-${Date.now()}`;
  const add = (o: object) => recordSpend({ feature: "text", what: "Inbox reply", model, costUsd: 0.01, ...o });
  for (const durationMs of [1000, 2000, 90_000]) await add({ durationMs });
  assert.deepEqual((await textModelTimes())[model], { ms: 2000, count: 3 }, "one slow request doesn't move it");

  await q("UPDATE ai_spend SET duration_ms = 0 WHERE duration_ms IS NULL"); // only the requests below are looked up
  const known = (await add({ generationId: "gen_known" }))!;
  const gone = (await add({ generationId: "gen_gone" }))!;
  const down = (await add({ generationId: "gen_down" }))!;
  process.env.AI_GATEWAY_API_KEY = "test-key";
  t.after(() => delete process.env.AI_GATEWAY_API_KEY);
  await q("UPDATE ai_spend SET created_at = now() - interval '1 hour' WHERE id = ANY($1)", [[known, gone, down]]);
  const fresh = (await add({ generationId: "gen_fresh" }))!;
  const lookup = t.mock.method(globalThis, "fetch", async (url: string) => {
    if (url.includes("gen_known")) return Response.json({ data: { latency: 4000, generation_time: 4304 } });
    return new Response("{}", { status: url.includes("gen_gone") ? 404 : 500 });
  });
  await timeUntimed();
  const ms = async (id: string) => (await q<{ ms: number | null }>("SELECT duration_ms AS ms FROM ai_spend WHERE id = $1", [id]))[0]!.ms;
  assert.deepEqual([await ms(known), await ms(gone), await ms(down), await ms(fresh)], [4304, 0, null, null]);
  assert.equal((await textModelTimes())[model]!.count, 4, "an unknown time isn't counted");
  await timeUntimed();
  assert.equal(lookup.mock.callCount(), 4, "only the failed lookup is tried again");
});

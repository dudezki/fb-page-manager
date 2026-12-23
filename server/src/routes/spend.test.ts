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
  const { spendRoutes } = await import("./spend.js");
  app = Fastify();
  app.decorateRequest("user", null);
  app.addHook("onRequest", async (req) => {
    req.user = role ? ({ id: OWNER, role, pageIds: [] } as unknown as typeof req.user) : null;
  });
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

import assert from "node:assert/strict";
import { test } from "node:test";
import { modelSpeeds, toModelSpeed } from "./modelSpeeds.js";

const endpoint = (latency: number | null, throughput: number | null) => ({
  latency_last_1h: latency === null ? null : { p50: latency, p95: latency * 3 },
  throughput_last_1h: throughput === null ? null : { p50: throughput, p95: throughput * 2 },
});
const reply = (...endpoints: unknown[]) => ({ data: { endpoints } });

test("a model's speed is its quickest start and its fastest writing", () => {
  assert.deepEqual(toModelSpeed(reply(endpoint(1645, 110), endpoint(549, 214), endpoint(null, null))), { startMs: 549, tokensPerSecond: 214 });
  assert.deepEqual(toModelSpeed(reply(endpoint(900, null))), { startMs: 900, tokensPerSecond: null });
});

test("not measured is null, and a broken reply is no reading at all", () => {
  assert.deepEqual(toModelSpeed(reply(endpoint(null, null), endpoint(0, 0), {}, null)), { startMs: null, tokensPerSecond: null });
  assert.deepEqual(toModelSpeed(reply()), { startMs: null, tokensPerSecond: null });
  for (const bad of [null, {}, { data: {} }, { error: "x" }]) assert.equal(toModelSpeed(bad), null);
});

test("speeds are kept for the hour, and a failed reading is left out and tried again", async (t) => {
  const asked: string[] = [];
  let down = true;
  t.mock.method(globalThis, "fetch", async (url: string) => {
    asked.push(url);
    if (url.includes("/b/two/") && down) return new Response("no", { status: 500 });
    return Response.json(reply(endpoint(500, 100)));
  });
  const speed = { startMs: 500, tokensPerSecond: 100 };
  assert.deepEqual(await modelSpeeds(["a/one", "b/two"]), { "a/one": speed });
  assert.equal(asked.length, 2);
  down = false;
  assert.deepEqual(await modelSpeeds(["a/one", "b/two"]), { "a/one": speed, "b/two": speed });
  assert.equal(asked.length, 3, "only the failed one is asked again");
});

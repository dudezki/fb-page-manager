import assert from "node:assert/strict";
import { test } from "node:test";
import { generationCost, replyCost } from "./cost.js";

test("reads the cost wherever the gateway puts it", () => {
  assert.equal(replyCost({ usage: { cost: 0.0021 } }), 0.0021);
  assert.equal(replyCost({ providerMetadata: { gateway: { cost: "0.0042" } } }), 0.0042);
  assert.equal(replyCost({ choices: [{ message: { provider_metadata: { gateway: { cost: "0.1" } } } }] }), 0.1);
});

test("no cost, or a nonsense one, is null rather than zero", () => {
  assert.equal(replyCost({ usage: { prompt_tokens: 3 } }), null);
  assert.equal(replyCost({ usage: { cost: "" } }), null);
  assert.equal(replyCost({ usage: { cost: -1 } }), null);
  assert.equal(replyCost(null), null);
});

test("generation lookup, wrapped or not", () => {
  assert.equal(generationCost({ data: { total_cost: 0.01 } }), 0.01);
  assert.equal(generationCost({ total_cost: 0 }), 0);
  assert.equal(generationCost({ error: "not found" }), null);
});

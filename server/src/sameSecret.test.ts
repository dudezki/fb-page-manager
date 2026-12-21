import assert from "node:assert/strict";
import { test } from "node:test";
import { sameSecret } from "./sameSecret.js";

test("sameSecret accepts only the exact secret", () => {
  assert.equal(sameSecret("Bearer abc123", "Bearer abc123"), true);
  assert.equal(sameSecret("Bearer abc124", "Bearer abc123"), false);
  assert.equal(sameSecret("Bearer abc12", "Bearer abc123"), false);
});

test("sameSecret refuses a missing value on either side", () => {
  assert.equal(sameSecret(undefined, "Bearer abc123"), false);
  assert.equal(sameSecret("Bearer abc123", undefined), false);
  assert.equal(sameSecret("", ""), false);
});

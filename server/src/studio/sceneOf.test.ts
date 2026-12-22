import assert from "node:assert/strict";
import { test } from "node:test";

// studio.ts reads the configuration when loaded; these values are never used to connect.
process.env.DATABASE_URL = "postgres://test@127.0.0.1:1/none";
process.env.TOKEN_ENCRYPTION_KEY = Buffer.alloc(32).toString("base64");
const { LIMITS, sceneOf, STYLES } = await import("./studio.js");

const REAL = "Photorealistic, natural skin texture and realistic proportions, sharp focus. No text, captions, logos or watermarks.";
const head = `Photograph of Skye, a fictional adult (not a real person).\nAppearance: ${"warm ".repeat(300)}`;

test("only the person's own words come back from a full prompt", () => {
  assert.equal(sceneOf(`${head}\nShot: Full body.\nScene: Work from home\nat my desk\n${STYLES.phone}\n${REAL}\n\nImage 1 shows this exact person.`), "Work from home\nat my desk");
  assert.equal(sceneOf(`Scene: A quiet beach\n${REAL}`), "A quiet beach");
});

test("no words of their own gives an empty description, and it always fits a draft", () => {
  assert.equal(sceneOf(`${head}\nShot: Full body.\n${STYLES.phone}\n${REAL}`), "");
  assert.equal(sceneOf(""), "");
  assert.ok(sceneOf(`Scene: ${"x".repeat(5000)}\n${REAL}`).length <= LIMITS.prompt);
});

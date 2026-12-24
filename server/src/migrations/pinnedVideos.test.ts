import assert from "node:assert/strict";
import { test } from "node:test";
import { pinnedVideosMigration } from "./pinnedVideos.js";
import { textPostsMigration } from "./textPosts.js";

process.env.VERCEL ??= "1"; // don't load .env
process.env.DATABASE_URL ??= "postgres://nobody@127.0.0.1:1/none";
process.env.TOKEN_ENCRYPTION_KEY ??= Buffer.alloc(32, 1).toString("base64");

test("a database that got either number 50 ends up with both text posts and pins", async () => {
  const { migrations } = await import("../db.js");
  assert.deepEqual(migrations.slice(49, 52), [textPostsMigration, pinnedVideosMigration, textPostsMigration]);
  assert.match(textPostsMigration, /ADD COLUMN IF NOT EXISTS/);
  assert.match(pinnedVideosMigration, /CREATE TABLE IF NOT EXISTS/);
  assert.doesNotMatch(pinnedVideosMigration, /ALTER|UPDATE|DROP/);
});

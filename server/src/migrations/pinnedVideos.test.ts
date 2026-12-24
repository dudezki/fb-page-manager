import assert from "node:assert/strict";
import { test } from "node:test";
import { pinnedVideosMigration } from "./pinnedVideos.js";
import { textPostsMigration } from "./textPosts.js";

process.env.VERCEL ??= "1"; // don't load .env
process.env.DATABASE_URL ??= "postgres://nobody@127.0.0.1:1/none";
process.env.TOKEN_ENCRYPTION_KEY ??= Buffer.alloc(32, 1).toString("base64");

test("pinned videos come after the text posts, as in the live database, and change no existing table", async () => {
  const { migrations } = await import("../db.js");
  assert.equal(migrations.indexOf(textPostsMigration), 49);
  assert.equal(migrations.indexOf(pinnedVideosMigration), 50);
  assert.doesNotMatch(pinnedVideosMigration, /ALTER|UPDATE|DROP/);
});

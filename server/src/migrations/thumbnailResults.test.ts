import assert from "node:assert/strict";
import { test } from "node:test";
import { thumbnailResultsMigration } from "./thumbnailResults.js";

process.env.VERCEL ??= "1"; // don't load .env
process.env.DATABASE_URL ??= "postgres://nobody@127.0.0.1:1/none";
process.env.TOKEN_ENCRYPTION_KEY ??= Buffer.alloc(32, 1).toString("base64");

test("thumbnail results come after the thumbnail defaults and change no existing table", async () => {
  const { migrations } = await import("../db.js");
  assert.equal(migrations.indexOf(thumbnailResultsMigration), 48);
  assert.doesNotMatch(thumbnailResultsMigration, /ALTER|UPDATE|DROP/);
});

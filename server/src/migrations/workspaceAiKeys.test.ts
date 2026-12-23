import assert from "node:assert/strict";
import { test } from "node:test";
import { workspaceAiKeysMigration } from "./workspaceAiKeys.js";

process.env.VERCEL ??= "1"; // don't load .env
process.env.DATABASE_URL ??= "postgres://nobody@127.0.0.1:1/none";
process.env.TOKEN_ENCRYPTION_KEY ??= Buffer.alloc(32, 1).toString("base64");

test("the AI keys migration comes after workspaces and touches no existing table", async () => {
  const { migrations } = await import("../db.js");
  assert.equal(migrations.indexOf(workspaceAiKeysMigration), 46);
  assert.doesNotMatch(workspaceAiKeysMigration, /ALTER|UPDATE|DROP|INSERT/);
});

import assert from "node:assert/strict";
import { test } from "node:test";

/** Needs TEST_DATABASE_URL: a throwaway local Postgres. Never point it at a real database: the test writes to it. */
const TEST_DB = process.env.TEST_DATABASE_URL;
if (TEST_DB && !/@?(localhost|127\.0\.0\.1)[:/]/.test(TEST_DB)) throw new Error("TEST_DATABASE_URL must be on this computer.");
process.env.VERCEL ??= "1"; // don't load .env
process.env.DATABASE_URL = TEST_DB ?? "postgres://nobody@127.0.0.1:1/none";
process.env.TOKEN_ENCRYPTION_KEY = Buffer.alloc(32, 1).toString("base64");

const PAGE = "9301";

test("a sync picks up a Page's new name, and keeps what Facebook doesn't answer", { skip: !TEST_DB && "needs TEST_DATABASE_URL" }, async (t) => {
  const { q, pool, ready } = await import("../db.js");
  const { encryptSecret } = await import("../security.js");
  const { syncPage } = await import("./insights.js");
  const { getPage } = await import("./pages.js");
  const { requestContext } = await import("../spend/context.js");
  const { FIRST_WORKSPACE } = await import("../migrations/workspaces.js");
  requestContext.enterWith({ userId: null, workspaceId: FIRST_WORKSPACE });
  await ready();
  const clean = () => q("DELETE FROM pages WHERE id = $1", [PAGE]);
  t.after(async () => {
    await clean();
    await pool.end();
  });
  await clean();
  await q("INSERT INTO pages (id, name, picture_url, token_enc) VALUES ($1, 'Old name', 'https://old.test/p.jpg', $2)", [PAGE, encryptSecret("token")]);

  let profile: object | null = { name: "New name", picture: { data: { url: "https://new.test/p.jpg" } } };
  t.mock.method(globalThis, "fetch", async (url: string | URL) => {
    const fields = new URL(String(url)).searchParams.get("fields") ?? "";
    if (!fields.includes("picture.width")) return Response.json({ data: [] });
    assert.match(fields, /^name,/);
    return profile ? Response.json(profile) : Response.json({ error: { message: "no", code: 1 } }, { status: 500 });
  });
  const shown = async () => {
    await syncPage(PAGE);
    const p = await getPage(PAGE);
    return [p?.name, p?.pictureUrl];
  };
  assert.deepEqual(await shown(), ["New name", "https://new.test/p.jpg"]);
  profile = {};
  assert.deepEqual(await shown(), ["New name", "https://new.test/p.jpg"]);
  profile = null;
  assert.deepEqual(await shown(), ["New name", "https://new.test/p.jpg"]);
});

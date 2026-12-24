import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { dropTestDatabase } from "../testDatabase.js";

const TEST_DB = process.env.TEST_DATABASE_URL;
const own = new URL(TEST_DB ?? "postgres://nobody@127.0.0.1:1/none");
own.pathname = `/sharp_test_${process.pid}`;
// Settings are read when the modules load, so they come first.
Object.assign(process.env, { VERCEL: "", DATABASE_URL: own.href, TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString("base64") });
const { chosenThumbnail, thumbnailOf } = await import("./sharpThumbnail.js");
const realFetch = globalThis.fetch;
afterEach(() => void (globalThis.fetch = realFetch));

const t = (uri: string, width: number, is_preferred = true) => ({ uri, width, height: width, is_preferred });

test("the chosen thumbnail at its largest; never another frame", () => {
  assert.equal(chosenThumbnail({ data: [t("https://a", 100), t("https://b", 900), t("https://c", 2000, false)] })?.uri, "https://b");
  assert.equal(chosenThumbnail({ data: [t("https://c", 2000, false)] }), null);
  assert.equal(chosenThumbnail({ data: [t("http://a", 100), { is_preferred: true }] }), null);
  assert.equal(chosenThumbnail({ data: [{ uri: "https://a", is_preferred: true }] })?.uri, "https://a");
  assert.equal(chosenThumbnail(undefined), null);
});

test("one video keeps its preview when Facebook refuses the full-size list", async () => {
  const ask = (refuse: (fields: string) => boolean) => {
    globalThis.fetch = (async (url: unknown) => {
      const fields = new URL(String(url)).searchParams.get("fields")!;
      if (refuse(fields)) return Response.json({ error: { message: "no", code: 100 } }, { status: 400 });
      return Response.json({ picture: "https://small", ...(fields.includes("thumbnails") && { thumbnails: { data: [t("https://big", 1080)] } }) });
    }) as typeof fetch;
    return thumbnailOf("1", "token");
  };
  assert.deepEqual(await ask(() => false), { picture: "https://small", best: "https://big" });
  assert.deepEqual(await ask((f) => f.includes("thumbnails")), { picture: "https://small", best: "https://small" });
  assert.deepEqual(await ask(() => true), { picture: null, best: null });
});

test("the list asks for less when Facebook refuses a field, and stops on other errors", { skip: !TEST_DB && "needs TEST_DATABASE_URL" }, async (t2) => {
  const { default: pg } = await import("pg");
  const admin = new pg.Client({ connectionString: TEST_DB });
  await admin.connect();
  await admin.query(`CREATE DATABASE sharp_test_${process.pid}`);
  const db = await import("../db.js");
  t2.after(async () => {
    await db.pool.end();
    await dropTestDatabase(admin, `sharp_test_${process.pid}`);
    await admin.end();
  });
  await db.ready();
  const { encryptSecret } = await import("../security.js");
  const { FIRST_WORKSPACE } = await import("../migrations/workspaces.js");
  const { inWorkspace } = await import("../workspace.js");
  const { listPageVideos } = await import("./thumbnails.js");
  await db.q("INSERT INTO pages (id, name, token_enc, workspace_id) VALUES ('71', 'Page', $1, $2)", [encryptSecret("t"), FIRST_WORKSPACE]);

  /** Refuses the first `n` tries with `code`, then answers. */
  const list = async (n: number, code: number) => {
    let calls = 0;
    globalThis.fetch = (async (url: unknown) => {
      const fields = new URL(String(url)).searchParams.get("fields") ?? "";
      if (calls++ < n) return Response.json({ error: { message: "no", code } }, { status: 400 });
      const v = { id: "1", picture: "https://small", ...(fields.includes("source") && { source: "https://v.fbcdn.net/a.mp4" }), ...(fields.includes("thumbnails") && { thumbnails: { data: [t("https://big", 1080)] } }) };
      return Response.json(/\/71\/videos/.test(String(url)) ? { data: [fields ? v : { id: "1" }] } : v);
    }) as typeof fetch;
    const v = (await inWorkspace(FIRST_WORKSPACE, () => listPageVideos("71", "video"))).videos[0]!;
    return [v.thumbnail, v.playable];
  };
  assert.deepEqual(await list(0, 100), ["https://big", true]);
  assert.deepEqual(await list(1, 100), ["https://small", true]);
  assert.deepEqual(await list(1, 1), ["https://small", true]);
  assert.deepEqual(await list(2, 100), ["https://small", null]);
  assert.deepEqual(await list(3, 100), ["https://small", null]);
  await assert.rejects(list(2, 1));
  await assert.rejects(list(1, 190));
});

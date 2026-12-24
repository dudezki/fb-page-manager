import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { chosenThumbnail } from "./sharpThumbnail.js";

const t = (uri: string, width: number, is_preferred = true) => ({ uri, width, height: width, is_preferred });

test("the chosen thumbnail at its largest; never another frame", () => {
  assert.equal(chosenThumbnail({ data: [t("https://a", 100), t("https://b", 900), t("https://c", 2000, false)] })?.uri, "https://b");
  assert.equal(chosenThumbnail({ data: [t("https://c", 2000, false)] }), null);
  assert.equal(chosenThumbnail({ data: [t("http://a", 100), { is_preferred: true }] }), null);
  assert.equal(chosenThumbnail({ data: [{ uri: "https://a", is_preferred: true }] })?.uri, "https://a");
  assert.equal(chosenThumbnail(undefined), null);
});

const TEST_DB = process.env.TEST_DATABASE_URL;
const realFetch = globalThis.fetch;
afterEach(() => void (globalThis.fetch = realFetch));

test("the list asks for less when Facebook refuses a field, and stops on other errors", { skip: !TEST_DB && "needs TEST_DATABASE_URL" }, async (t2) => {
  const { default: pg } = await import("pg");
  const own = new URL(TEST_DB!);
  own.pathname = `/sharp_test_${process.pid}`;
  const admin = new pg.Client({ connectionString: TEST_DB });
  await admin.connect();
  await admin.query(`CREATE DATABASE sharp_test_${process.pid}`);
  Object.assign(process.env, { VERCEL: "", DATABASE_URL: own.href, TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString("base64") });
  const db = await import("../db.js");
  t2.after(async () => {
    await db.pool.end();
    await admin.query(`DROP DATABASE sharp_test_${process.pid} WITH (FORCE)`);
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

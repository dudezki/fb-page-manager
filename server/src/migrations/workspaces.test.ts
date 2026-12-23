import assert from "node:assert/strict";
import { after, test } from "node:test";
import pg from "pg";

/**
 * Upgrades a filled database from the version before workspaces, and compares every table row by row. Needs
 * TEST_DATABASE_URL: a throwaway local Postgres. It makes a database of its own there and drops it at the end.
 */
const TEST_DB = process.env.TEST_DATABASE_URL;
if (TEST_DB && !/@?(localhost|127\.0\.0\.1)[:/]/.test(TEST_DB)) throw new Error("TEST_DATABASE_URL must be on this computer.");
process.env.VERCEL ??= "1"; // don't load .env
process.env.DATABASE_URL = TEST_DB ?? "postgres://nobody@127.0.0.1:1/none";
process.env.TOKEN_ENCRYPTION_KEY = Buffer.alloc(32, 1).toString("base64");

after(async () => (await import("../db.js")).pool.end());

const OWNER = "10000000-0000-4000-8000-000000000001";
const HELPER = "10000000-0000-4000-8000-000000000002";

test("everything lands in the first workspace and nothing is lost", { skip: !TEST_DB && "needs TEST_DATABASE_URL" }, async () => {
  const { migrations } = await import("../db.js");
  const { FIRST_WORKSPACE, workspacesMigration } = await import("./workspaces.js");
  const at = migrations.indexOf(workspacesMigration);
  assert.ok(at > 0);

  const name = `workspaces_test_${process.pid}`;
  const admin = new pg.Client({ connectionString: TEST_DB });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${name}`);
  const url = new URL(TEST_DB!);
  url.pathname = `/${name}`;
  const c = new pg.Client({ connectionString: url.href });
  await c.connect();
  const rows = async <T extends object>(sql: string, params: unknown[] = []) => (await c.query<T>(sql, params)).rows;
  try {
    for (const m of migrations.slice(0, at)) await c.query(m);
    await c.query(`
      INSERT INTO users (id, email, name, role, status, uploads_per_day, ai_per_day) VALUES
        ('${OWNER}', 'owner@ws.test', 'Olive', 'owner', 'active', 10, 40), ('${HELPER}', 'helper@ws.test', 'Hugo', 'contributor', 'disabled', 3, 7);
      INSERT INTO sessions (id_hash, user_id, expires_at) VALUES ('s', '${OWNER}', now() + interval '1 day');
      INSERT INTO pages (id, name) VALUES ('1', 'One'), ('2', 'Two');
      INSERT INTO user_pages (user_id, page_id) VALUES ('${HELPER}', '1');
      INSERT INTO batches (id, title, page_id) VALUES ('with-page', 'A', '1'), ('without-page', 'B', NULL);
      INSERT INTO usage_events (user_id, kind) VALUES ('${HELPER}', 'ai');
      INSERT INTO ai_spend (id, feature, what, model, page_id) VALUES (gen_random_uuid(), 'text', 'Caption', 'm', NULL);
      INSERT INTO settings (key, value) VALUES ('app', '{"timezone":"Asia/Manila"}') ON CONFLICT (key) DO NOTHING;
      INSERT INTO wardrobe_outfits (id, kind, name, group_name, custom, sort) VALUES ('saved-1', 'saved', 'Mine', 'Saved', '{"pieces":[]}', 1);
    `);

    const tables = (await rows<{ t: string }>("SELECT table_name AS t FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY 1")).map((r) => r.t);
    const columns = new Map<string, string>();
    for (const t of tables) {
      const cols = await rows<{ c: string }>("SELECT quote_ident(column_name) AS c FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1 ORDER BY ordinal_position", [t]);
      columns.set(t, cols.map((r) => r.c).join(", "));
    }
    // The columns each table had before, so the same query reads the same thing after.
    const contents = async () => {
      const out: Record<string, unknown[]> = {};
      for (const t of tables) out[t] = await rows(`SELECT x::text FROM (SELECT ${columns.get(t)} FROM ${t}) x ORDER BY 1`);
      return out;
    };
    const before = await contents();
    await c.query("BEGIN");
    await c.query(workspacesMigration);
    await c.query("COMMIT");
    assert.deepEqual(await contents(), before);

    assert.deepEqual(await rows("SELECT id, name FROM workspaces"), [{ id: FIRST_WORKSPACE, name: "Olive’s workspace" }]);
    const members = () => rows("SELECT user_id, role, status, uploads_per_day AS up, ai_per_day AS ai FROM workspace_members ORDER BY user_id");
    assert.deepEqual(await members(), [
      { user_id: OWNER, role: "owner", status: "active", up: 10, ai: 40 },
      { user_id: HELPER, role: "contributor", status: "disabled", up: 3, ai: 7 },
    ]);
    assert.deepEqual(await rows("SELECT id FROM users WHERE is_platform_admin"), [{ id: OWNER }]);
    for (const t of ["sessions", "pages", "batches", "ai_spend", "usage_events", "settings"]) {
      const [r] = await rows<{ all: number; first: number }>(`SELECT count(*)::int AS all, (count(*) FILTER (WHERE workspace_id = $1))::int AS first FROM ${t}`, [FIRST_WORKSPACE]);
      assert.ok(r!.all > 0 && r!.first === r!.all, t);
    }
    const catalog = "SELECT count(*)::int AS n FROM wardrobe_outfits WHERE (kind = 'saved') = (workspace_id IS NULL)";
    assert.deepEqual(await rows(catalog), [{ n: 0 }]);

    // What the version before this one writes: no query of its names a workspace.
    await c.query("INSERT INTO users (id, email, role) VALUES ('10000000-0000-4000-8000-000000000003', 'new@ws.test', 'contributor')");
    await c.query("UPDATE users SET status = 'active', uploads_per_day = 5 WHERE id = $1", [HELPER]);
    await c.query("INSERT INTO pages (id, name) VALUES ('1', 'One again') ON CONFLICT (id) DO UPDATE SET name = excluded.name");
    await c.query("INSERT INTO settings (key, value) VALUES ('app', '{}') ON CONFLICT (key) DO UPDATE SET value = excluded.value");
    await c.query("INSERT INTO wardrobe_outfits (id, kind, name, group_name, custom, sort) VALUES ('saved-2', 'saved', 'Later', 'Saved', '{\"pieces\":[]}', 2)");
    assert.deepEqual(await rows(catalog), [{ n: 0 }]);
    const now = (await members()) as { user_id: string; status: string; up: number }[];
    assert.equal(now.length, 3);
    assert.deepEqual([now[1]!.status, now[1]!.up], ["active", 5]);
    await c.query("DELETE FROM users WHERE id = '10000000-0000-4000-8000-000000000003'");
    assert.equal((await members()).length, 2);
    await assert.rejects(c.query("INSERT INTO workspace_members (workspace_id, user_id, role, status, uploads_per_day, ai_per_day) VALUES ($1, $2, 'owner', 'active', 1, 1) ON CONFLICT (workspace_id, user_id) DO UPDATE SET role = 'owner'", [FIRST_WORKSPACE, HELPER]), /one_owner_per_workspace/);
  } finally {
    await c.end();
    await admin.query(`DROP DATABASE ${name}`);
    await admin.end();
  }
});

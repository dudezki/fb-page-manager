import assert from "node:assert/strict";
import { after, test } from "node:test";
import pg from "pg";

/**
 * Upgrades a filled database from workspaces stage 1 to stage 2. Needs TEST_DATABASE_URL: a throwaway local Postgres.
 * It makes a database of its own there and drops it at the end.
 */
const TEST_DB = process.env.TEST_DATABASE_URL;
if (TEST_DB && !/@?(localhost|127\.0\.0\.1)[:/]/.test(TEST_DB)) throw new Error("TEST_DATABASE_URL must be on this computer.");
process.env.VERCEL ??= "1"; // don't load .env
process.env.DATABASE_URL = TEST_DB ?? "postgres://nobody@127.0.0.1:1/none";
process.env.TOKEN_ENCRYPTION_KEY = Buffer.alloc(32, 1).toString("base64");

after(async () => (await import("../db.js")).pool.end());

const OWNER = "10000000-0000-4000-8000-000000000001";
const HELPER = "10000000-0000-4000-8000-000000000002";
const SECOND = "20000000-0000-4000-8000-000000000001";

test("the upgrade loses nothing, and the old columns stay equal to the first workspace's membership", { skip: !TEST_DB && "needs TEST_DATABASE_URL" }, async () => {
  const { migrations } = await import("../db.js");
  const { FIRST_WORKSPACE } = await import("./workspaces.js");
  const { workspaceIsolationMigration } = await import("./workspaceIsolation.js");
  const at = migrations.indexOf(workspaceIsolationMigration);
  assert.ok(at > 0);

  const name = `isolation_upgrade_${process.pid}`;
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
        ('${OWNER}', 'owner@ws.test', 'Olive', 'owner', 'active', 10, 40), ('${HELPER}', 'helper@ws.test', 'Hugo', 'contributor', 'active', 3, 7);
      UPDATE users SET password_hash = 'x' WHERE id = '${OWNER}';
      INSERT INTO pages (id, name) VALUES ('1', 'One');
      INSERT INTO settings (key, value) VALUES ('app', '{"timezone":"Asia/Manila"}'), ('image_models', '{"models":[]}');
      INSERT INTO wardrobe_outfits (id, kind, name, group_name, custom, sort) VALUES ('saved-1', 'saved', 'Mine', 'Saved', '{"pieces":[]}', 1);
      INSERT INTO ai_spend (id, feature, what, model, page_id, cost_usd) VALUES (gen_random_uuid(), 'text', 'Caption', 'm', '1', 0.5);
      INSERT INTO motion_videos (id, page_id, status, started_at, cost_usd) VALUES (gen_random_uuid(), '1', 'done', now(), 1.5);
    `);
    const tables = (await rows<{ t: string }>("SELECT table_name AS t FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY 1")).map((r) => r.t);
    // The columns each table had before, so the same query reads the same thing after.
    const columns = new Map<string, string>();
    for (const t of tables) columns.set(t, (await rows<{ c: string }>("SELECT quote_ident(column_name) AS c FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1 ORDER BY ordinal_position", [t])).map((r) => r.c).join(", "));
    const contents = async () => {
      const out: Record<string, unknown[]> = {};
      for (const t of tables) out[t] = await rows(`SELECT x::text FROM (SELECT ${columns.get(t)} FROM ${t}) x ORDER BY 1`);
      return out;
    };
    const before = await contents();
    await c.query("BEGIN");
    await c.query(workspaceIsolationMigration);
    await c.query("COMMIT");
    assert.deepEqual(await contents(), before);
    assert.deepEqual(await rows("SELECT workspace_id, sum(cost)::float8 AS cost FROM ai_spend_all GROUP BY 1"), [{ workspace_id: FIRST_WORKSPACE, cost: 2 }]);

    assert.deepEqual(await rows("SELECT user_id FROM workspace_members WHERE accepted_at IS NOT NULL"), [{ user_id: OWNER }]); // the other never set a password

    const both = () =>
      rows(`SELECT u.status, u.uploads_per_day AS up, u.ai_per_day AS ai, m.status AS "mStatus", m.uploads_per_day AS "mUp", m.ai_per_day AS "mAi"
            FROM users u JOIN workspace_members m ON m.user_id = u.id AND m.workspace_id = $1 WHERE u.id = $2`, [FIRST_WORKSPACE, HELPER]);
    // This version writes the membership; the version before it writes the user. Either way both say the same.
    await c.query("UPDATE workspace_members SET status = 'disabled', uploads_per_day = 1 WHERE user_id = $1", [HELPER]);
    assert.deepEqual(await both(), [{ status: "disabled", up: 1, ai: 7, mStatus: "disabled", mUp: 1, mAi: 7 }]);
    await c.query("UPDATE users SET status = 'active', ai_per_day = 9 WHERE id = $1", [HELPER]);
    assert.deepEqual(await both(), [{ status: "active", up: 1, ai: 9, mStatus: "active", mUp: 1, mAi: 9 }]);

    // A second workspace: its own settings and outfit names, and a membership that says nothing about the first.
    await c.query("INSERT INTO workspaces (id, name) VALUES ($1, 'Second')", [SECOND]);
    await c.query("INSERT INTO settings (workspace_id, key, value) VALUES ($1, 'app', '{}')", [SECOND]);
    await c.query("INSERT INTO wardrobe_outfits (id, kind, name, group_name, custom, sort, workspace_id) VALUES ('saved-2', 'saved', 'mine', 'Saved', '{\"pieces\":[]}', 1, $1)", [SECOND]);
    await assert.rejects(c.query("INSERT INTO wardrobe_outfits (id, kind, name, group_name, custom, sort, workspace_id) VALUES ('saved-3', 'saved', 'MINE', 'Saved', '{\"pieces\":[]}', 1, $1)", [SECOND]), /wardrobe_saved_name/);
    await c.query("INSERT INTO workspace_members (workspace_id, user_id, role, status, uploads_per_day, ai_per_day) VALUES ($1, $2, 'owner', 'disabled', 99, 99)", [SECOND, HELPER]);
    assert.deepEqual(await both(), [{ status: "active", up: 1, ai: 9, mStatus: "active", mUp: 1, mAi: 9 }]);
    // A new account joins nothing by itself.
    await c.query("INSERT INTO users (id, email, role) VALUES ('10000000-0000-4000-8000-000000000003', 'new@ws.test', 'contributor')");
    assert.deepEqual(await rows("SELECT 1 FROM workspace_members WHERE user_id = '10000000-0000-4000-8000-000000000003'"), []);
  } finally {
    await c.end();
    await admin.query(`DROP DATABASE ${name}`);
    await admin.end();
  }
});

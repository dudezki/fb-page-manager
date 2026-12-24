import type pg from "pg";

/**
 * For tests: drops a throwaway database once its connections have closed. A pool says it has ended while they still are
 * closing, and cutting them off then fails a test whose checks all passed.
 */
export async function dropTestDatabase(admin: pg.Client, name: string) {
  for (let i = 0; i < 50; i++) {
    const open = await admin.query("SELECT 1 FROM pg_stat_activity WHERE datname = $1", [name]);
    if (!open.rowCount) break;
    await new Promise((r) => setTimeout(r, 20));
  }
  await admin.query(`DROP DATABASE ${name} WITH (FORCE)`);
}

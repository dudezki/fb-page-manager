import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

/**
 * Postgres gives a bare `make_interval(secs => $1)` the right type, but reads uncast parameters inside an expression
 * such as CASE as text, and the query fails with "function make_interval(secs => text) does not exist".
 */
function uncastIntervals(source: string): string[] {
  const bad: string[] = [];
  for (const m of source.matchAll(/make_interval\(/g)) {
    const start = m.index + m[0].length;
    let end = start;
    for (let depth = 1; end < source.length; end++) {
      if (source[end] === "(") depth++;
      else if (source[end] === ")" && --depth === 0) break;
    }
    const args = source.slice(start, end);
    if (/(?:THEN|ELSE) \$\d+(?!\d|::)/.test(args)) bad.push(args);
  }
  return bad;
}

test("finds uncast parameters in a make_interval CASE", () => {
  assert.equal(uncastIntervals("make_interval(secs => CASE WHEN id = ANY($2) THEN $3 ELSE $4 END)").length, 1);
  assert.equal(uncastIntervals("make_interval(secs => CASE WHEN id = ANY($2) THEN $3::int ELSE $14 END)").length, 1);
  assert.deepEqual(uncastIntervals("make_interval(secs => CASE WHEN id = ANY($2) THEN $3::int ELSE $14::int END)"), []);
  assert.deepEqual(uncastIntervals("make_interval(days => $1)"), []);
});

test("every make_interval in the server casts the parameters its CASE returns", () => {
  const root = path.dirname(fileURLToPath(import.meta.url));
  const files = fs.readdirSync(root, { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"));
  const bad = files.flatMap((f) => uncastIntervals(fs.readFileSync(path.join(root, f), "utf8")).map((args) => `${f}: ${args}`));
  assert.deepEqual(bad, []);
});

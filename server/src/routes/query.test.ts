import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";

test("no route refuses unknown query values: Vercel's rewrite adds its own `path` to every address", () => {
  const dir = new URL("./", import.meta.url);
  const files = readdirSync(dir).filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"));
  assert.ok(files.includes("calendar.ts"));
  for (const f of files) {
    const text = readFileSync(new URL(f, dir), "utf8");
    // Schemas written inline, and strict ones named first and used later.
    for (const [, schema] of text.matchAll(/parse\((.*), req\.query\)/g)) {
      const named = text.match(new RegExp(`const ${/^\w+/.exec(schema!)![0]} = [\\s\\S]*?;\\n`))?.[0] ?? "";
      assert.doesNotMatch(schema! + named, /\.strict\(\)|strictObject/, `${f}: ${schema}`);
    }
  }
});

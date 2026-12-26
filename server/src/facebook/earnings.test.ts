import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { dropTestDatabase } from "../testDatabase.js";
import pg from "pg";

/** Earnings against a stand-in Facebook. The stored half needs TEST_DATABASE_URL (a throwaway local Postgres). */
const TEST_DB = process.env.TEST_DATABASE_URL;
if (TEST_DB && !/@?(localhost|127\.0\.0\.1)[:/]/.test(TEST_DB)) throw new Error("TEST_DATABASE_URL must be on this computer.");
const NAME = `earnings_test_${process.pid}`;
const own = new URL(TEST_DB ?? "postgres://nobody@127.0.0.1:1/none");
own.pathname = `/${NAME}`;
Object.assign(process.env, { VERCEL: "", DATABASE_URL: own.href, TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString("base64") });
const skip = !TEST_DB && "needs TEST_DATABASE_URL";

const db = await import("../db.js");
const { FIRST_WORKSPACE } = await import("../migrations/workspaces.js");
const { inWorkspace } = await import("../workspace.js");
const { GraphError } = await import("./graph.js");
const { earnings, earningsFigure, isDenied, readAmount, readSeries, shapeOf, syncEarnings } = await import("./earnings.js");
const { syncPage } = await import("./insights.js");

test("an amount is read as a number or from an object, and millionths become whole units", () => {
  assert.deepEqual(readAmount(12.5), { amount: 12.5, currency: null });
  assert.deepEqual(readAmount(1_234_000_000, "micro_amount"), { amount: 1234, currency: null });
  assert.deepEqual(readAmount({ microAmount: 2_500_000, currency: "usd" }), { amount: 2.5, currency: "USD" });
  assert.deepEqual(readAmount({ micro_amount: "750000", currency: "PHP" }), { amount: 0.75, currency: "PHP" });
  assert.deepEqual(readAmount({ amount: 3.2, currency: "USD" }), { amount: 3.2, currency: "USD" });
  assert.deepEqual(readAmount({ value: 4_000_000, unit: "micro_amount", currency: "USD" }), { amount: 4, currency: "USD" });
  assert.deepEqual(readAmount({ amount: 1, currency: "dollars" }), { amount: 1, currency: null }, "only a three-letter code is a currency");
});

test("what holds no number is no amount", () => {
  for (const v of [null, undefined, "12", NaN, Infinity, [], {}, { currency: "USD" }, { amount: "" }]) assert.equal(readAmount(v), null);
});

test("a day is stamped with the midnight that ends it", () => {
  const rows = readSeries([{ name: "content_monetization_earnings", values: [{ value: 5, end_time: "2026-12-25T08:00:00+0000" }, { value: 7, end_time: "2026-12-26T08:00:00+0000" }] }]);
  assert.deepEqual(rows, [
    { day: "2026-12-24", source: "total", amount: 5, currency: null },
    { day: "2026-12-25", source: "total", amount: 7, currency: null },
  ]);
});

test("the unit and the currency may sit on the series or on each value", () => {
  const rows = readSeries([{ unit: "micro_amount", values: [{ value: 2_000_000, currency: "usd", end_time: "2026-12-25T08:00:00+0000" }] }]);
  assert.deepEqual(rows, [{ day: "2026-12-24", source: "total", amount: 2, currency: "USD" }]);
});

test("a day split by source is kept part by part, with their sum as the total", () => {
  const end_time = "2026-12-25T08:00:00+0000";
  const rows = readSeries([{ values: [{ value: 3, end_time, earning_source: "REELS" }, { value: 1.5, end_time, earning_source: "PHOTOS" }] }]);
  assert.deepEqual(
    rows.map((r) => [r.source, r.amount]),
    [["reels", 3], ["photos", 1.5], ["total", 4.5]],
  );
});

test("a split never adds to a total Facebook gave itself", () => {
  const end_time = "2026-12-25T08:00:00+0000";
  const rows = readSeries([{ values: [{ value: 9, end_time }] }, { values: [{ value: 3, end_time, content_type: "reels" }] }]);
  assert.deepEqual(rows.filter((r) => r.source === "total").map((r) => r.amount), [9]);
});

test("values without a day or a number are left out", () => {
  assert.deepEqual(readSeries([{ values: [{ value: 5 }, { value: "x", end_time: "2026-12-25T08:00:00+0000" }, { value: 1, end_time: "soon" }] }, {}]), []);
});

test("a refusal is told apart from a Page that earns nothing", () => {
  assert.equal(isDenied(new GraphError("(#200) Requires pages_read_engagement", 200, null, 403)), true);
  assert.equal(isDenied(new GraphError("This data is only visible to Page admins with access to monetization insights.", 100, null, 400)), true);
  assert.equal(isDenied(new GraphError("(#100) The value must be a valid insights metric", 100, null, 400)), false);
});

test("a logged shape holds no figures and no free text", () => {
  const shape = shapeOf({ data: [{ name: "content_monetization_earnings", title: "Daily earnings for you", values: [{ value: { microAmount: 1234567, currency: "USD" }, end_time: "2026-12-25T08:00:00+0000" }] }], paging: { next: "https://graph.facebook.com/x?access_token=secret" } });
  const text = JSON.stringify(shape);
  assert.equal(/1234567|secret|Daily earnings|2026/.test(text), false);
  assert.deepEqual(shape, { data: [{ name: "content_monetization_earnings", title: "string", values: [{ value: { microAmount: "number", currency: "USD" }, end_time: "string" }, "×1"] }, "×1"], paging: "…" });
});

// ---- Stored, against a stand-in Facebook

const PAGE = "7300000001";
const here = <T>(fn: () => Promise<T>) => inWorkspace(FIRST_WORKSPACE, fn);
const realFetch = globalThis.fetch;
const DAY = 86_400_000;
/** What the stand-in answers for the Page's earnings: amounts per day, nothing, or a refusal. */
let fb: { earnings: "amounts" | "empty" | "denied" | "broken"; perDay: number; asked: string[] };
const state = async () => (await db.one<{ s: string | null; probed: Date | null }>("SELECT earnings_state AS s, earnings_probed_at AS probed FROM pages WHERE id = $1", [PAGE]))!;

before(async () => {
  if (!TEST_DB) return;
  const admin = new pg.Client({ connectionString: TEST_DB });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${NAME}`);
  await admin.end();
  await db.ready();
  const { encryptSecret } = await import("../security.js");
  await db.q("INSERT INTO pages (id, name, token_enc, workspace_id) VALUES ($1, 'Page', $2, $3)", [PAGE, encryptSecret("t"), FIRST_WORKSPACE]);
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const metric = url.searchParams.get("metric") ?? "";
    fb.asked.push(`${url.pathname.split("/").slice(2).join("/")}?${metric}${url.searchParams.get("breakdown") ? `&${url.searchParams.get("breakdown")}` : ""}`);
    if (!metric.includes("earnings")) return Response.json({ data: [] });
    if (fb.earnings === "denied") return Response.json({ error: { message: "This data is only visible to Page admins with access to monetization insights.", code: 100 } }, { status: 400 });
    if (fb.earnings === "broken") return Response.json({ error: { message: "An unknown error occurred", code: 1 } }, { status: 500 });
    if (fb.earnings === "empty" || url.searchParams.get("period") !== "day") return Response.json({ data: [] });
    const values = [];
    for (let t = Date.parse(`${url.searchParams.get("since")}T08:00:00Z`) + DAY; t <= Date.parse(`${url.searchParams.get("until")}T08:00:00Z`); t += DAY) {
      values.push({ value: { microAmount: fb.perDay * 1e6, currency: "USD" }, end_time: new Date(t).toISOString() });
    }
    return Response.json({ data: [{ name: metric, period: "day", values }] });
  }) as typeof fetch;
});
beforeEach(async () => {
  fb = { earnings: "amounts", perDay: 2, asked: [] };
  if (!TEST_DB) return;
  await db.q("DELETE FROM page_earnings");
  await db.q("DELETE FROM posts");
  await db.q("DELETE FROM page_daily");
  await db.q("UPDATE pages SET earnings_state = NULL, earnings_synced_at = NULL, earnings_probed_at = NULL, sync_error = NULL WHERE id = $1", [PAGE]);
});
after(async () => {
  globalThis.fetch = realFetch;
  await db.pool.end();
  if (!TEST_DB) return;
  const admin = new pg.Client({ connectionString: TEST_DB });
  await admin.connect();
  await dropTestDatabase(admin, NAME);
  await admin.end();
});

test("a sync stores each day once, and a second sync corrects it instead of adding to it", { skip }, async () => {
  const problems: string[] = [];
  assert.equal(await syncEarnings(PAGE, "t", (l) => problems.push(l)), "ok");
  fb.perDay = 3;
  assert.equal(await syncEarnings(PAGE, "t", (l) => problems.push(l)), "ok");
  assert.deepEqual(problems, []);
  const e = await earnings(PAGE, 28);
  assert.equal(e.state, "ok");
  assert.equal(e.currency, "USD");
  assert.equal(e.series.length > 20 && e.series.every((d) => d.value === 3), true);
  assert.equal(e.total.value, e.series.reduce((a, d) => a + d.value, 0));
  assert.equal(e.total.change, 0, "the same amount each day is no change");
  assert.deepEqual([e.sources, e.posts], [[], []]);
});

test("the amount for each 1,000 views uses the Page's views of the same days", { skip }, async () => {
  await syncEarnings(PAGE, "t", () => {});
  await db.q("INSERT INTO page_daily (page_id, day, metric, value) SELECT $1, current_date - g, 'views', 1000 FROM generate_series(1, 7) g", [PAGE]);
  const e = await earnings(PAGE, 7);
  assert.equal(e.series.length, 7);
  assert.equal(e.total.value, 14);
  assert.equal(e.perThousand, 2);
});

test("a Page outside Content Monetization ends as none, a refusal as denied, and neither is a sync problem", { skip }, async () => {
  const problems: string[] = [];
  fb.earnings = "empty";
  assert.equal(await syncEarnings(PAGE, "t", (l) => problems.push(l)), "none");
  assert.equal((await earningsFigure(PAGE)).value, null);
  fb.earnings = "denied";
  assert.equal(await syncEarnings(PAGE, "t", (l) => problems.push(l)), "denied");
  assert.equal((await state()).s, "denied");
  assert.deepEqual(problems, []);
});

test("an answer nobody can read keeps the last state and is reported", { skip }, async () => {
  await syncEarnings(PAGE, "t", () => {});
  fb.earnings = "broken";
  const problems: string[] = [];
  assert.equal(await syncEarnings(PAGE, "t", (l) => problems.push(l)), null);
  assert.equal(problems.length, 1);
  assert.equal((await state()).s, "ok");
  assert.equal((await earnings(PAGE, 28)).total.value! > 0, true, "what was stored stays");
});

test("the variants are asked about once per Page", { skip }, async () => {
  await syncEarnings(PAGE, "t", () => {});
  assert.equal(fb.asked.some((a) => a.endsWith("&content_type")), true);
  assert.notEqual((await state()).probed, null);
  fb.asked = [];
  await syncEarnings(PAGE, "t", () => {});
  assert.deepEqual(fb.asked.filter((a) => a.includes("&")), []);
});

test("a full sync reads earnings too; the earnings part alone leaves the posts be", { skip }, async () => {
  await here(() => syncPage(PAGE));
  assert.equal((await state()).s, "ok");
  fb.asked = [];
  const r = await here(() => syncPage(PAGE, "earnings"));
  assert.deepEqual(r, { posts: 0, problems: [] });
  assert.equal(fb.asked.every((a) => a.includes("earnings")), true);
  fb.asked = [];
  await here(() => syncPage(PAGE, "page"));
  assert.equal(fb.asked.some((a) => a.includes("earnings")), false);
});

test("a period ends on the last day Facebook counted, so late days don't read as a drop", { skip }, async () => {
  // 60 days at 2 a day, the newest three not counted yet.
  await db.q("INSERT INTO page_earnings (page_id, day, source, amount, currency) SELECT $1, current_date - g, 'total', 2, 'USD' FROM generate_series(4, 63) g", [PAGE]);
  const e = await earnings(PAGE, 28);
  assert.equal(e.series.length, 28);
  assert.equal(e.total.value, 56);
  assert.equal(e.total.change, 0);
  assert.equal(e.through, e.series.at(-1)!.day);
  // 90 days have no whole 90 days before them: no change is shown instead of a flattering one.
  const long = await earnings(PAGE, 90);
  assert.equal(long.total.value, 120);
  assert.equal(long.total.change, null);
});

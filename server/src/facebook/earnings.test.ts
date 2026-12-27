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
const { MICRO, earnings, earningsFigure, isDenied, partsScale, readAmount, readPostAmount, readSeries, syncEarnings } = await import("./earnings.js");
const { syncPage } = await import("./insights.js");

test("an amount is read as a number or from an object, and micro amounts become whole units", () => {
  assert.deepEqual(readAmount(12.5), { amount: 12.5, currency: null });
  assert.deepEqual(readAmount(123_400_000_000, "micro_amount"), { amount: 1234, currency: null });
  assert.deepEqual(readAmount({ microAmount: 250_000_000, currency: "usd" }), { amount: 2.5, currency: "USD" });
  assert.deepEqual(readAmount({ micro_amount: "75000000", currency: "PHP" }), { amount: 0.75, currency: "PHP" });
  assert.deepEqual(readAmount({ amount: 3.2, currency: "USD" }), { amount: 3.2, currency: "USD" });
  assert.deepEqual(readAmount({ value: 400_000_000, unit: "micro_amount", currency: "USD" }), { amount: 4, currency: "USD" });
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
  const rows = readSeries([{ unit: "micro_amount", values: [{ value: 200_000_000, currency: "usd", end_time: "2026-12-25T08:00:00+0000" }] }]);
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

// ---- Stored, against a stand-in Facebook

const PAGE = "7300000001";
const here = <T>(fn: () => Promise<T>) => inWorkspace(FIRST_WORKSPACE, fn);
const realFetch = globalThis.fetch;
const DAY = 86_400_000;
/** What the stand-in answers for the Page's earnings: amounts per day, nothing, or a refusal. */
/** `posts`: what each post earned to date; null for an empty answer, absent for an error. */
let fb: { earnings: "amounts" | "empty" | "denied" | "broken"; perDay: number; asked: string[]; posts: Record<string, number | null>; sources: Record<string, number> | "refused"; ownIds: Record<string, string>; all: number | "refused" | null };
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
    if (url.searchParams.get("fields") === "post_id") return Response.json(fb.ownIds[url.pathname.split("/").pop()!] ? { post_id: fb.ownIds[url.pathname.split("/").pop()!], id: "x" } : { id: "x" });
    if (!metric.includes("earnings")) return Response.json({ data: [] });
    if (metric === "monetization_approximate_earnings") {
      // Every programme together: a bare number a day, an empty list, or a refusal.
      if (fb.all === null) return Response.json({ data: [] });
      if (fb.all === "refused") return Response.json({ error: { message: "(#100) The value must be a valid insights metric", code: 100 } }, { status: 400 });
      const values: Record<string, unknown>[] = [];
      for (let t = Date.parse(`${url.searchParams.get("since")}T08:00:00Z`) + DAY; t <= Date.parse(`${url.searchParams.get("until")}T08:00:00Z`); t += DAY) values.push({ value: fb.all, end_time: new Date(t).toISOString() });
      return Response.json({ data: [{ name: metric, period: "day", values }] });
    }
    const post = /^\/v[\d.]+\/\d+_(\w+)\/insights$/.exec(url.pathname)?.[1];
    if (post) {
      const answer = fb.posts[post];
      if (answer === undefined) return Response.json({ error: { message: "An unknown error has occurred.", code: 1 } }, { status: 500 });
      // As the live answer came: the metric twice, each a lifetime figure.
      const entry = { name: metric, period: "lifetime", values: [{ value: { currency: "USD", microAmount: answer * MICRO } }] };
      return Response.json({ data: answer === null ? [] : [entry, entry] });
    }
    if (fb.earnings === "denied") return Response.json({ error: { message: "This data is only visible to Page admins with access to monetization insights.", code: 100 } }, { status: 400 });
    if (fb.earnings === "broken") return Response.json({ error: { message: "An unknown error occurred", code: 1 } }, { status: 500 });
    if (fb.earnings === "empty" || url.searchParams.get("period") !== "day") return Response.json({ data: [] });
    const values: Record<string, unknown>[] = [];
    if (url.searchParams.get("breakdown")) {
      if (fb.sources === "refused") return Response.json({ error: { message: "(#100) The breakdown value is invalid", code: 100 } }, { status: 400 });
      // As the live answer came: bare numbers, each naming its source.
      for (let t = Date.parse(`${url.searchParams.get("since")}T08:00:00Z`) + DAY; t <= Date.parse(`${url.searchParams.get("until")}T08:00:00Z`); t += DAY) {
        for (const [earning_source, value] of Object.entries(fb.sources)) values.push({ value, earning_source, end_time: new Date(t).toISOString() });
      }
      return Response.json({ data: [{ name: metric, period: "day", values }] });
    }
    for (let t = Date.parse(`${url.searchParams.get("since")}T08:00:00Z`) + DAY; t <= Date.parse(`${url.searchParams.get("until")}T08:00:00Z`); t += DAY) {
      values.push({ value: { microAmount: fb.perDay * MICRO, currency: "USD" }, end_time: new Date(t).toISOString() });
    }
    return Response.json({ data: [{ name: metric, period: "day", values }] });
  }) as typeof fetch;
});
beforeEach(async () => {
  fb = { earnings: "amounts", perDay: 2, asked: [], posts: {}, sources: {}, ownIds: {}, all: null };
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
  assert.deepEqual([e.basis, e.parts], ["content", null]);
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

test("parts are scaled by what the same days' totals say, or left out", () => {
  assert.equal(partsScale(101.2, 100), 1);
  assert.equal(partsScale(99.4 * MICRO, 100), 1 / MICRO);
  assert.equal(partsScale(1.004, 100), null); // a hundredth: the totals were read in the wrong unit, not the parts
  assert.equal(partsScale(10_000, 100), null); // cents, or something else: not guessed at
  assert.equal(partsScale(0, 100), null);
  assert.equal(partsScale(5, 0), null);
});

test("the split by source is kept in the totals' unit and replaces the last one", { skip }, async () => {
  fb.sources = { video_reels: 1.5 * MICRO, image: 0.5 * MICRO, bonus: 0 };
  await syncEarnings(PAGE, "t", () => {});
  let e = await earnings(PAGE, 28);
  assert.deepEqual(e.sources, [{ source: "video_reels", amount: 42 }, { source: "image", amount: 14 }]);
  assert.equal(e.total.value, 56);
  // Facebook renames a source: the old name goes, and the total is the daily series' own, not the parts' sum.
  fb.sources = { reels: 2 };
  await syncEarnings(PAGE, "t", () => {});
  e = await earnings(PAGE, 28);
  assert.deepEqual([e.sources, e.total.value], [[{ source: "reels", amount: 56 }], 56]);
});

test("a split that doesn't add up to the totals is not shown, and one Facebook refuses is not a sync problem", { skip }, async () => {
  fb.sources = { video_reels: 150, image: 50 };
  const problems: string[] = [];
  assert.equal(await syncEarnings(PAGE, "t", (l) => problems.push(l)), "ok");
  assert.deepEqual((await earnings(PAGE, 28)).sources, []);
  fb.sources = "refused";
  assert.equal(await syncEarnings(PAGE, "t", (l) => problems.push(l)), "ok");
  assert.deepEqual([problems, (await earnings(PAGE, 28)).total.value], [[], 56]);
});

test("a post's amount is its lifetime figure, counted once however often Facebook repeats it", () => {
  const entry = (period: string, micro: number) => ({ name: "content_monetization_earnings", period, values: [{ value: { currency: "USD", microAmount: micro } }] });
  assert.deepEqual(readPostAmount([entry("lifetime", 425_000_000), entry("lifetime", 425_000_000)]), { amount: 4.25, currency: "USD" });
  assert.equal(readPostAmount([entry("day", 900_000_000), entry("lifetime", 400_000_000)])!.amount, 4);
  assert.equal(readPostAmount([entry("day", 300_000_000)])!.amount, 3);
  assert.equal(readPostAmount([{ name: "other_metric", period: "lifetime", values: [{ value: 5 }] }]), null);
  assert.equal(readPostAmount([]), null);
});

test("each recent post gets its own amount; one Facebook won't answer for keeps what it had", { skip }, async () => {
  const post = (id: string, daysAgo: number, views: number, earnings: number | null = null) =>
    db.q(
      "INSERT INTO posts (id, page_id, format, title, published_at, views, synced_at, earnings) VALUES ($1, $2, 'reel', $1, now() - make_interval(days => $3), $4, now(), $5)",
      [id, PAGE, daysAgo, views, earnings],
    );
  await post("911", 3, 4000);
  await post("912", 10, 1000);
  await post("913", 5, 500, 7); // Facebook errors for this one
  await post("914", 6, 500); // an empty answer
  await post("915", 200, 9000); // older than the window: not asked
  fb.posts = { "911": 12, "912": 30, "914": null, "915": 99 };
  const problems: string[] = [];
  assert.equal(await syncEarnings(PAGE, "t", (l) => problems.push(l)), "ok");
  assert.deepEqual(problems, []);
  assert.equal(fb.asked.some((a) => a.startsWith(`${PAGE}_915/`)), false);
  const stored = await db.q<{ id: string; e: number | null }>("SELECT id, earnings::float8 AS e FROM posts ORDER BY id");
  assert.deepEqual(stored.map((r) => [r.id, r.e]), [["911", 12], ["912", 30], ["913", 7], ["914", null], ["915", null]]);
  const e = await earnings(PAGE, 28);
  assert.deepEqual(e.posts.map((p) => [p.id, p.earnings]), [["912", 30], ["911", 12], ["913", 7]]);
  assert.deepEqual((await earnings(PAGE, 7)).posts.map((p) => p.id), ["911", "913"]);
});

test("a post Facebook doesn't know as {page}_{video} is asked for under its own post id", { skip }, async () => {
  await db.q("INSERT INTO posts (id, page_id, format, published_at, synced_at) VALUES ('931', $1, 'video', now(), now()), ('932', $1, 'video', now(), now())", [PAGE]);
  fb.posts = { "55501": 9 };
  fb.ownIds = { "931": `${PAGE}_55501`, "932": `${PAGE}_932` }; // 932: the same id again, so nothing more to try
  await syncEarnings(PAGE, "t", () => {});
  const stored = await db.q<{ id: string; e: number | null }>("SELECT id, earnings::float8 AS e FROM posts ORDER BY id");
  assert.deepEqual(stored.map((r) => [r.id, r.e]), [["931", 9], ["932", null]]);
});

test("a post that earned less than a cent is not a top earner: it would read as $0.00", { skip }, async () => {
  for (const [id, earned] of [["931", 0.004], ["932", 0.005], ["933", 0.2]] as const)
    await db.q("INSERT INTO posts (id, page_id, format, published_at, synced_at, views, earnings) VALUES ($1, $2, 'reel', now(), now(), 100, $3)", [id, PAGE, earned]);
  await syncEarnings(PAGE, "t", () => {});
  await db.q("UPDATE posts SET earnings = CASE id WHEN '931' THEN 0.004 WHEN '932' THEN 0.005 ELSE 0.2 END");
  assert.deepEqual((await earnings(PAGE, 28)).posts.map((p) => p.id), ["933", "932"]);
});

test("posts are not asked about when the Page's earnings were refused", { skip }, async () => {
  await db.q("INSERT INTO posts (id, page_id, format, published_at, synced_at) VALUES ('921', $1, 'reel', now(), now())", [PAGE]);
  fb.earnings = "denied";
  await syncEarnings(PAGE, "t", () => {});
  assert.equal(fb.asked.some((a) => a.includes("_921/")), false);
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

test("a micro amount is a millionth of a cent: what Facebook's own dashboard shows", () => {
  // 13 November 2026, as stored: 35 cents and a little, which the app had shown as $35.
  assert.equal(readAmount({ currency: "USD", microAmount: 35_001_300 })!.amount, 0.350013);
});

test("with every programme's figure, that is the total, and Content Monetization is one part of it", { skip }, async () => {
  fb.all = 5;
  fb.sources = { reel: 1.5, image: 0.5 };
  assert.equal(await syncEarnings(PAGE, "t", () => {}), "ok");
  const e = await earnings(PAGE, 28);
  assert.deepEqual([e.basis, e.total.value, e.parts], ["all", 140, { content: 56, other: 84, contentChange: 0, otherChange: 0 }]);
  assert.deepEqual(e.series[0] && [e.series[0].value, e.series[0].content], [5, 2]);
  assert.equal(e.series.length, 28);
  assert.deepEqual(e.sources, [{ source: "reel", amount: 42 }, { source: "image", amount: 14 }], "the split is Content Monetization's own");
  assert.equal((await earningsFigure(PAGE)).value, 140);
  assert.equal(e.total.change, 0, "compared with the 28 days before, of the same figure");
});

test("every programme's figure refused or absent leaves Content Monetization as it was", { skip }, async () => {
  fb.all = "refused";
  const problems: string[] = [];
  assert.equal(await syncEarnings(PAGE, "t", (l) => problems.push(l)), "ok");
  const e = await earnings(PAGE, 28);
  assert.deepEqual([problems, e.basis, e.total.value, e.parts], [[], "content", 56, null]);
});

test("a total smaller than its part shows no parts", { skip }, async () => {
  fb.all = 1;
  await syncEarnings(PAGE, "t", () => {});
  const e = await earnings(PAGE, 28);
  assert.deepEqual([e.basis, e.total.value, e.parts, e.series[0]?.content], ["all", 28, null, null]);
});

test("a Page that earns only outside Content Monetization still has earnings", { skip }, async () => {
  fb.earnings = "empty";
  fb.all = 3;
  assert.equal(await syncEarnings(PAGE, "t", () => {}), "ok");
  const e = await earnings(PAGE, 7);
  assert.deepEqual([e.basis, e.total.value, e.parts], ["all", 21, null]);
  // Nothing earned anywhere: still outside.
  await db.q("DELETE FROM page_earnings");
  fb.all = 0;
  assert.equal(await syncEarnings(PAGE, "t", () => {}), "none");
});

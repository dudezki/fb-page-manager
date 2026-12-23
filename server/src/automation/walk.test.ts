import assert from "node:assert/strict";
import { test } from "node:test";
import { asksFor, hasKeyword, inHours } from "./conditions.js";
import { deployProblems, type Graph } from "./graph.js";
import { templateGraph } from "./templates.js";
import type { PageSettings } from "../pageSettingsSchema.js";
import { replyProblem, unknownPrices } from "./replyCheck.js";
import { walk, type AgentResult, type Runners } from "./walk.js";

/** The run with a stand-in AI reads the app's settings, so it needs TEST_DATABASE_URL: a throwaway local Postgres, never a real database. */
const TEST_DB = process.env.TEST_DATABASE_URL;
if (TEST_DB && !/@?(localhost|127\.0\.0\.1)[:/]/.test(TEST_DB)) throw new Error("TEST_DATABASE_URL must be on this computer.");
process.env.VERCEL ??= "1"; // don't load .env
process.env.DATABASE_URL = TEST_DB ?? "postgres://nobody@127.0.0.1:1/none";
process.env.TOKEN_ENCRYPTION_KEY = Buffer.alloc(32, 1).toString("base64");
const { execute } = await import("./execute.js");

const CLOSED = { id: "7f8d2c1e-5b1a-4f4e-9b0a-1d2c3b4a5f60", name: "We’re closed" };
const answer = (o: Partial<AgentResult> = {}): AgentResult => ({ reply: "We open at 8.", exit: null, why: "Asked for hours", detail: "", label: "Agent", ...o });

function runners(o: { person?: "person" | "stop"; open?: boolean; agent?: AgentResult } = {}) {
  const log: string[] = [];
  const r: Runners = {
    stop: () => o.person === "stop",
    condition: (n) =>
      n.config.test === "asks_person"
        ? { yes: !!o.person, detail: "", reason: o.person ? "asked" : undefined }
        : { yes: o.open ?? true, detail: "" },
    savedReply: () => ({ text: "We're closed. We open at 8 AM.", name: CLOSED.name }),
    agent: async () => (log.push("agent"), o.agent ?? answer()),
    collect: async () => answer(),
    tag: async (n) => void log.push(`tag ${n.config.tag}`),
    note: async () => void log.push("note"),
    summary: async () => void log.push("summary"),
  };
  return { r, log };
}
const kinds = (x: { path: { kind: string }[] }) => x.path.map((p) => p.kind).join(" ");

test("an ordinary answer ends at the agent", async () => {
  const { r } = runners();
  const x = await walk(templateGraph("quotes", [CLOSED]), r);
  assert.equal(kinds(x), "trigger condition agent");
  assert.equal(x.reply, "We open at 8.");
  assert.equal(x.handedOver, false);
  assert.ok(x.notReached.includes("handover"));
});

/** Workflows from before the Agent decided this still have the step. */
function withPersonCheck(): Graph {
  const g = templateGraph("creator_chat");
  const first = g.edges.find((e) => e.from === g.nodes[0]!.id)!;
  const hours = { days: [1], from: "08:00", to: "21:00" };
  return {
    nodes: [...g.nodes, { id: "check", kind: "condition", x: 0, y: 0, config: { test: "asks_person", hours, keywords: [], tag: "" } }, { id: "team", kind: "handover", x: 0, y: 0, config: { message: "I’ve passed this to our team.", summary: false } }],
    edges: [...g.edges.filter((e) => e !== first), { ...first, to: "check" }, { from: "check", exit: "yes", to: "team" }, { from: "check", exit: "no", to: first.to }],
  };
}

test("an older workflow's check for a person still hands over with one line and no AI", async () => {
  assert.deepEqual(deployProblems(withPersonCheck()), []);
  const a = runners({ person: "person" });
  const x = await walk(withPersonCheck(), a.r);
  assert.equal(kinds(x), "trigger condition handover");
  assert.match(x.reply, /passed this to our team/);
  assert.deepEqual(a.log, []);
  assert.equal(x.label, "Asks for a person");
});

test("a workflow can go straight to the Agent, and stop is still met with silence before anything runs", async () => {
  assert.deepEqual(deployProblems(templateGraph("creator_chat")), []);
  for (const g of [templateGraph("creator_chat"), templateGraph("quotes", [CLOSED])]) {
    const { r, log } = runners({ person: "stop" });
    const x = await walk(g, r);
    assert.deepEqual([kinds(x), x.reply, x.handedOver, x.reason, log], ["trigger", "", true, "asked to stop", []]);
  }
});

/** A real run of the creator's workflow, up to the AI. */
const run = (texts: string[], o: { settings?: PageSettings; usedToday?: number } = {}) =>
  execute({
    graph: templateGraph("creator_chat"),
    pageId: "1",
    pageName: "Page",
    settings: o.settings ?? null,
    personName: "Ana",
    items: [{ fromPage: false, text: "hi" }, { fromPage: true, text: "Hello!" }, ...texts.map((text) => ({ fromPage: false, text }))],
    tz: "Asia/Manila",
    now: new Date(),
    openingLine: "This is our automated assistant.",
    repliesToday: 1,
    usedToday: o.usedToday ?? 0,
    what: "test",
    state: { notes: "", tags: [], quote: {} },
    effects: { saveQuote: async () => {}, addNote: async () => {}, addTag: async () => {} },
    savedReplies: [],
    pageData: async () => "",
    findPhotos: async () => [],
  });

test("plain words stop a real run, wherever they are in the latest messages, and no AI is asked", async () => {
  for (const texts of [["Stop"], ["tama na po"], ["stop messaging me", "please"]]) {
    const x = await run(texts);
    assert.deepEqual([x.reply, x.handedOver, x.reason, x.path.length, x.provider], ["", true, "asked to stop", 1, null], texts.join());
  }
  // Over the Agent's limit, a message that does reach it hands over without asking the AI.
  assert.match((await run(["Which bus stop is closest?"], { usedToday: 99 })).reason, /^reached/);
});

test("the Agent decides what the words miss: a misspelled stop is silence, a misspelled person is the team", { skip: !TEST_DB && "needs TEST_DATABASE_URL" }, async (t) => {
  const { requestContext } = await import("../spend/context.js");
  const { FIRST_WORKSPACE } = await import("../migrations/workspaces.js");
  requestContext.enterWith({ userId: null, workspaceId: FIRST_WORKSPACE });
  const { pool } = await import("../db.js");
  t.after(() => pool.end());
  let turn = {};
  const asked: string[] = [];
  t.mock.method(globalThis, "fetch", async (_: unknown, init: { body: string }) => {
    asked.push(init.body);
    return Response.json({ message: { content: JSON.stringify({ calls: [], sources: [], reason: "", ...turn }) } });
  });
  const settings = { aiProvider: "ollama", aiModel: "stand-in", persona: "", language: "" } as unknown as PageSettings;

  turn = { outcome: "stop", reply: "Okay, goodbye!" };
  const stop = await run(["stpo mesaging me"], { settings });
  assert.deepEqual([kinds(stop), stop.reply, stop.handedOver, stop.reason, stop.held], ["trigger agent", "", true, "asked to stop", null]);

  turn = { outcome: "not_sure", reply: "" };
  const person = await run(["cn i tlk to a hooman"], { settings });
  assert.equal(kinds(person), "trigger agent handover");
  assert.match(person.reply, /passed this to our team/);

  turn = { outcome: "answered", reply: "I’m the Page’s automated assistant!" };
  const question = await run(["are you a real person?"], { settings });
  assert.equal(question.handedOver, false);
  assert.match(question.reply, /automated assistant!$/);
  assert.equal(asked.length, 3, "one request each");
});

test("outside business hours the saved reply is said, then the chat waits for a person", async () => {
  const { r, log } = runners({ open: false });
  const x = await walk(templateGraph("quotes", [CLOSED]), r);
  assert.equal(x.reply, "We're closed. We open at 8 AM.");
  assert.equal(x.handedOver, true);
  assert.equal(x.reason, "after “We’re closed”");
  assert.deepEqual(log, []);
});

test("a ready quote is tagged, summed up and handed over, keeping the agent's own words", async () => {
  const { r, log } = runners({ agent: answer({ reply: "Got it, the team will send the price.", exit: "quote_ready" }) });
  const x = await walk(templateGraph("quotes", [CLOSED]), r);
  assert.equal(kinds(x), "trigger condition agent tag handover");
  assert.deepEqual(log, ["agent", "tag Quote", "summary"]);
  assert.equal(x.reply, "Got it, the team will send the price.");
  assert.equal(x.reason, "quote ready");
});

test("a draft with a missing connector or a loop still ends with a person, never in silence", async () => {
  const g = templateGraph("quotes", [CLOSED]);
  const agent = g.nodes.find((n) => n.kind === "agent")!;
  g.edges = g.edges.filter((e) => e.from !== agent.id);
  const x = await walk(g, runners({ agent: answer({ reply: "", exit: "not_sure" }) }).r);
  assert.equal(x.handedOver, true);

  const loop: Graph = { nodes: [g.nodes[0]!, { id: "n", kind: "note", x: 0, y: 0, config: { text: "hi" } }], edges: [{ from: g.nodes[0]!.id, exit: "next", to: "n" }, { from: "n", exit: "next", to: "n" }] };
  assert.equal((await walk(loop, runners().r)).handedOver, true);
});

test("asks for a person or to stop, in English and Tagalog, without false alarms", () => {
  for (const t of ["Can I talk to a real person?", "human please", "agent", "pwede po makausap yung owner?", "I want to speak with someone", "Connect me to your staff"]) assert.equal(asksFor(t), "person", t);
  for (const t of ["STOP", "stop po", "Please stop messaging me", "unsubscribe", "don’t message me again", "tama na"]) assert.equal(asksFor(t), "stop", t);
  for (const t of ["Which bus stop is closest?", "Good for one person?", "How many person per table", "Do you stop serving at 9?", "magkano po?", "Is this for a team of 10?"]) assert.equal(asksFor(t), null, t);
  // Asking what they are talking to is a question for the Agent, unless they also ask for a person.
  for (const t of ["are you a human?", "Are you a real person?", "is this a real person", "am I talking to a real person?", "are you a real human or a bot?", "real person ka ba?", "tao ka ba?"]) assert.equal(asksFor(t), null, t);
  for (const t of ["Are you a real person? I want to talk to a human", "are you a bot? human please", "pwede makausap ang owner ba?", "is there a real person here?"]) assert.equal(asksFor(t), "person", t);
});

test("business hours follow the Page's time zone and may run past midnight", () => {
  const h = { days: [1, 2, 3, 4, 5, 6], from: "08:00", to: "21:00" };
  assert.equal(inHours(new Date("2026-12-23T02:41:00Z"), "Asia/Manila", h), true); // Wed 10:41 AM
  assert.equal(inHours(new Date("2026-12-23T13:00:00Z"), "Asia/Manila", h), false); // 9:00 PM
  assert.equal(inHours(new Date("2026-12-27T02:00:00Z"), "Asia/Manila", h), false); // Sunday
  const night = { days: [5], from: "18:00", to: "02:00" };
  assert.equal(inHours(new Date("2026-12-25T17:30:00Z"), "Asia/Manila", night), true); // Sat 1:30 AM, opened Friday
  assert.equal(inHours(new Date("2026-12-26T17:30:00Z"), "Asia/Manila", night), false);
});

test("keywords match whole words and phrases", () => {
  assert.equal(hasKeyword("Magkano po ang BULK order?", ["bulk order"]), "bulk order");
  assert.equal(hasKeyword("pricey", ["price"]), null);
});

test("a reply with a blank, a made-up price, a card request or a claim to be a person is held back", () => {
  const o = { persona: "", sources: ["Iced latte ₱120. Delivery 1,500 minimum."] };
  assert.equal(replyProblem("The oat milk upgrade is [price].", o)?.reason, "a blank it couldn’t fill");
  assert.equal(replyProblem("It’s ₱6,000 for 50.", o)?.reason, "a price it wasn’t given");
  assert.equal(replyProblem("Please send your card number to confirm.", o)?.reason, "it asked for card or bank details");
  assert.ok(replyProblem("I'm a real person po!", o)?.rewrite);
  assert.ok(replyProblem("a".repeat(601), o)?.rewrite);
  assert.equal(replyProblem("Iced latte is ₱120.00, minimum P1500 for delivery. We never ask for card numbers.", o), null);
  assert.deepEqual(unknownPrices("₱120 or 99 pesos", o.sources), ["99 pesos"]);
});

test("each step is announced with the steps before it, and says how long it took", async () => {
  const { r } = runners();
  const seen: string[] = [];
  const x = await walk(templateGraph("quotes", [CLOSED]), { ...r, onStep: async (n, before) => void seen.push(`${before.length} ${n.kind}`) });
  assert.deepEqual(seen, ["0 trigger", "1 condition", "2 agent"]);
  assert.ok(x.path.every((p) => typeof p.ms === "number"));
});

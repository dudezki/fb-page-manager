import assert from "node:assert/strict";
import { test } from "node:test";
import { deployProblems, Graph } from "./graph.js";
import { AGENT_ROOM, AGENT_ROOM_WIDE, agentRow, TEMPLATE_IDS, templateGraph, TEMPLATES } from "./templates.js";
import { walk, type Runners } from "./walk.js";

const CLOSED = { id: "7f8d2c1e-5b1a-4f4e-9b0a-1d2c3b4a5f60", name: "We’re closed" };

test("every template is listed once, is valid and can be deployed", () => {
  assert.deepEqual(TEMPLATES.map((t) => t.id), [...TEMPLATE_IDS]);
  for (const id of TEMPLATE_IDS) {
    const g = templateGraph(id, [CLOSED]);
    assert.equal(Graph.safeParse(g).success, true, id);
    assert.deepEqual(deployProblems(g, new Set([CLOSED.id])), [], id);
    if (id !== "quotes") assert.deepEqual(deployProblems(templateGraph(id), new Set()), [], `${id} without saved replies`);
  }
});

test("each copy has its own step ids, and no two steps overlap", () => {
  for (const id of TEMPLATE_IDS) {
    const [a, b] = [templateGraph(id), templateGraph(id)];
    assert.equal(a.nodes.some((n) => b.nodes.some((m) => m.id === n.id)), false, id);
    assert.equal(new Set(a.nodes.map((n) => `${n.x}:${n.y}`)).size, a.nodes.length, id);
  }
});

test("connectors run right or down, the way the canvas draws them, and an agent's ways out open on its right", () => {
  for (const id of TEMPLATE_IDS) {
    const g = templateGraph(id);
    for (const e of g.edges) {
      const [from, to] = [e.from, e.to].map((x) => g.nodes.find((n) => n.id === x)!) as [(typeof g.nodes)[0], (typeof g.nodes)[0]];
      if (from.kind === "agent") {
        assert.ok(to.x > from.x && to.y >= from.y && to.y < from.y + AGENT_ROOM, `${id}: ${e.exit}`);
        continue;
      }
      // Same rule as sideExit in web/src/lib/automationApi.ts. An agent's own steps carry on to the right.
      const side = from.kind === "condition" ? (from.config.test === "asks_person" ? "yes" : "no") : from.kind === "tag" ? "next" : null;
      if (e.exit === side) assert.ok(to.x > from.x && to.y === from.y, `${id}: ${e.exit}`);
      else assert.ok(to.x === from.x && to.y > from.y, `${id}: ${e.exit}`);
    }
  }
});

test("nothing sits where an agent's reply and capabilities are drawn", () => {
  for (const id of TEMPLATE_IDS) {
    const g = templateGraph(id);
    for (const a of g.nodes.filter((n) => n.kind === "agent")) {
      const under = g.nodes.filter((n) => n.id !== a.id && n.x + 190 > a.x && n.x < a.x + AGENT_ROOM_WIDE && n.y >= a.y + agentRow(a.config.capabilities.quote ? 3 : 2) && n.y < a.y + AGENT_ROOM);
      assert.deepEqual(under.map((n) => n.kind), [], id);
      const reply = g.nodes.filter((n) => n.x === a.x + 300 && n.y < a.y + agentRow(1) && n.y + 80 > a.y + agentRow(0));
      assert.deepEqual(reply.map((n) => n.kind), [], id);
    }
  }
});

test("after hours only: silent and with the team while open, the assistant answers while closed", async () => {
  const run = (open: boolean) => {
    const answer = { reply: "We open at 8.", exit: null, why: "", detail: "", label: "Agent" };
    const r: Runners = {
      condition: (n) => ({ yes: n.config.test === "business_hours" && open, detail: "" }),
      savedReply: () => null,
      agent: async () => answer,
      collect: async () => answer,
      tag: async () => {},
      note: async () => {},
      summary: async () => {},
    };
    return walk(templateGraph("after_hours"), r);
  };
  const open = await run(true);
  assert.equal(open.reply, "");
  assert.equal(open.handedOver, true);
  const closed = await run(false);
  assert.equal(closed.reply, "We open at 8.");
  assert.equal(closed.handedOver, false);
});

test("creator welcome: the first message is welcomed, later ones are just chatted with", async () => {
  const run = async (first: boolean) => {
    let instructions = "";
    const r: Runners = {
      condition: (n) => ({ yes: n.config.test === "first_message" && first, detail: "" }),
      savedReply: () => null,
      agent: async (n) => {
        instructions = n.config.instructions;
        return { reply: "Hi!", exit: null, why: "", detail: "", label: "Agent" };
      },
      collect: async () => ({ reply: "", exit: null, why: "", detail: "", label: "" }),
      tag: async () => {},
      note: async () => {},
      summary: async () => {},
    };
    await walk(templateGraph("creator_welcome"), r);
    return instructions;
  };
  assert.match(await run(true), /first message/);
  assert.match(await run(false), /^Chat with followers/);
});

test("creator templates only collect details for brand deals", () => {
  for (const id of TEMPLATE_IDS.filter((t) => t.startsWith("creator_"))) {
    const collects = templateGraph(id).nodes.some((n) => n.kind === "agent" && n.config.capabilities.quote);
    assert.equal(collects, id === "creator_collabs", id);
  }
});

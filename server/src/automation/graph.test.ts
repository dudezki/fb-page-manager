import assert from "node:assert/strict";
import { test } from "node:test";
import { countChanges, deployProblems, Graph, type Graph as G, type NodeKind } from "./graph.js";
import { templateGraph } from "./templates.js";

const CLOSED = { id: "7f8d2c1e-5b1a-4f4e-9b0a-1d2c3b4a5f60", name: "We’re closed" };
const good = () => templateGraph("quotes", [CLOSED]);
const ids = new Set([CLOSED.id]);
const find = (g: G, kind: NodeKind, n = 0) => g.nodes.filter((x) => x.kind === kind)[n]!;
const messages = (g: G) => deployProblems(g, ids).map((p) => p.message).join("\n");

test("the starter workflow is valid and can be deployed once its saved reply is chosen", () => {
  assert.equal(Graph.safeParse(good()).success, true);
  assert.deepEqual(deployProblems(good(), ids), []);
  assert.match(messages(templateGraph("quotes")), /no reply chosen/);
});

test("a condition needs a step on both exits, and the message names it", () => {
  const g = good();
  const hours = find(g, "condition", 1);
  g.edges = g.edges.filter((e) => !(e.from === hours.id && e.exit === "no"));
  const p = deployProblems(g, ids);
  assert.equal(p[0]!.message, "“In business hours?” has no step for No. Every path must end in a reply or a hand over.");
  assert.equal(p[0]!.nodeId, hours.id);
  assert.match(messages(g), /isn't connected/); // the closed reply is now loose
});

test("asking for a person can't be removed, bypassed or sent anywhere but a hand over", () => {
  const g = good();
  const guard = find(g, "condition", 0);
  const removed = { nodes: g.nodes.filter((n) => n.id !== guard.id), edges: g.edges.filter((e) => e.from !== guard.id && e.to !== guard.id) };
  assert.match(messages(removed), /can be moved, but not removed/);

  const rerouted = good();
  rerouted.edges.find((e) => e.from === find(rerouted, "condition", 0).id && e.exit === "yes")!.to = find(rerouted, "saved_reply").id;
  assert.match(messages(rerouted), /must lead straight to a Hand over/);

  // Hours first, and the closed reply answers before anyone checked for "stop".
  const moved = good();
  const [t, person, hours] = [find(moved, "trigger"), find(moved, "condition", 0), find(moved, "condition", 1)];
  moved.edges.find((e) => e.from === t.id)!.to = hours.id;
  moved.edges.find((e) => e.from === hours.id && e.exit === "yes")!.to = person.id;
  moved.edges.find((e) => e.from === person.id && e.exit === "no")!.to = find(moved, "agent").id;
  assert.match(messages(moved), /can answer before/);
});

test("a Hand over with a message can't speak before the check for a person; a silent one can", () => {
  const g = good();
  const [t, person, hours] = [find(g, "trigger"), find(g, "condition", 0), find(g, "condition", 1)];
  const early: Extract<G["nodes"][number], { kind: "handover" }> = { id: "early", kind: "handover", x: 600, y: 0, config: { message: "We’ll reply soon.", summary: false } };
  g.nodes.push({ ...structuredClone(hours), id: "first" } as G["nodes"][number], early);
  g.edges.find((e) => e.from === t.id)!.to = "first";
  g.edges.push({ from: "first", exit: "no", to: "early" }, { from: "first", exit: "yes", to: person.id });
  assert.match(messages(g), /“To the team” can answer before/);
  early.config.message = "";
  assert.equal(messages(g), "");
});

test("loops, extra triggers, double connectors and dead ends are refused", () => {
  const g = good();
  const tag = find(g, "tag");
  g.edges.find((e) => e.from === tag.id)!.to = find(g, "condition", 1).id;
  assert.match(messages(g), /path comes back/);

  const two = good();
  two.nodes.push({ id: "t2", kind: "trigger", x: 0, y: 0, config: {} });
  assert.match(messages(two), /one trigger/);

  const twice = good();
  twice.edges.push({ from: find(twice, "trigger").id, exit: "next", to: find(twice, "agent").id });
  assert.match(messages(twice), /two connectors/);

  const dead = good();
  dead.edges = dead.edges.filter((e) => e.from !== find(dead, "tag").id);
  assert.match(messages(dead), /“Tag the chat “Quote”” has no next step/);
});

test("a deleted saved reply, an empty tag and an exit the step doesn't have are found", () => {
  assert.match(deployProblems(good(), new Set()).map((p) => p.message).join(), /was deleted/);
  const g = good();
  const tag = find(g, "tag");
  if (tag.kind === "tag") tag.config.tag = "";
  assert.match(messages(g), /no tag/);
  const agent = find(g, "agent");
  if (agent.kind === "agent") agent.config.capabilities.quote = false;
  assert.match(messages(g), /no “Quote ready” way out/);
});

test("handing over can't be switched off", () => {
  const g = JSON.parse(JSON.stringify(good()));
  g.nodes.find((n: { kind: string }) => n.kind === "agent").config.capabilities.handover = false;
  assert.equal(Graph.safeParse(g).success, false);
});

test("changes count steps and connectors, not positions or key order", () => {
  const live = good();
  const draft: G = structuredClone(live);
  draft.nodes[0]!.x = 500;
  assert.equal(countChanges(draft, live), 0);
  const shuffled = structuredClone(live);
  shuffled.nodes = shuffled.nodes.map((n) => ({ ...n, config: Object.fromEntries(Object.entries(n.config).reverse()) }) as (typeof shuffled.nodes)[number]);
  assert.equal(countChanges(shuffled, live), 0);
  const tag = find(draft, "tag");
  if (tag.kind === "tag") tag.config.tag = "Order";
  draft.edges.find((e) => e.exit === "not_sure")!.to = find(draft, "handover", 0).id;
  assert.equal(countChanges(draft, live), 2);
  assert.equal(countChanges(draft, null), draft.nodes.length);
});

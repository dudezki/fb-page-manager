import { randomUUID } from "node:crypto";
import { z } from "zod";

/**
 * A Page's workflow: steps joined by connectors. Pure, so the rules can be tested. The web app draws the same shape
 * (web/src/lib/automation.ts); this file is what decides whether a workflow may be deployed.
 */

export const DEFAULT_DETAILS = ["Item", "Quantity", "Delivery city", "Date", "Mobile number"];

const Id = z.string().min(1).max(40);
const Place = { id: Id, x: z.number().min(-20_000).max(20_000), y: z.number().min(-20_000).max(20_000) };
const Clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use a time like 08:00.");
const Tag = z.string().trim().max(30);
const Details = z.array(z.string().trim().min(1).max(40)).max(10);

export const CAPABILITIES = ["savedReplies", "pageData", "quote", "photo", "note", "tag", "handover"] as const;
export type Capability = (typeof CAPABILITIES)[number];

export const AgentConfig = z.object({
  instructions: z.string().max(12_000),
  /** Handing over to a person can't be switched off. */
  capabilities: z.object({ savedReplies: z.boolean(), pageData: z.boolean(), quote: z.boolean(), photo: z.boolean(), note: z.boolean(), tag: z.boolean(), handover: z.literal(true) }),
  /** An AI Gateway model for this step only. Empty follows the Page's own AI choice. */
  model: z.string().trim().max(100),
  repliesPerChat: z.number().int().min(1).max(50),
  /** What "Collect quote details" asks for. */
  details: Details,
});
export type AgentConfig = z.infer<typeof AgentConfig>;

export const ConditionConfig = z.object({
  test: z.enum(["asks_person", "business_hours", "first_message", "keywords", "has_tag"]),
  /** 0 is Sunday. `from` after `to` runs past midnight. */
  hours: z.object({ days: z.array(z.number().int().min(0).max(6)).max(7), from: Clock, to: Clock }),
  keywords: z.array(z.string().trim().min(1).max(60)).max(30),
  tag: Tag,
});
export type ConditionConfig = z.infer<typeof ConditionConfig>;

export const Node = z.discriminatedUnion("kind", [
  z.object({ ...Place, kind: z.literal("trigger"), config: z.object({}) }),
  z.object({ ...Place, kind: z.literal("condition"), config: ConditionConfig }),
  z.object({ ...Place, kind: z.literal("agent"), config: AgentConfig }),
  /** `thenWait`: after it, the chat waits for a person. Only used when nothing follows. */
  z.object({ ...Place, kind: z.literal("saved_reply"), config: z.object({ replyId: z.uuid().nullable(), name: z.string().max(60), thenWait: z.boolean() }) }),
  z.object({ ...Place, kind: z.literal("collect"), config: z.object({ details: Details, model: z.string().trim().max(100) }) }),
  z.object({ ...Place, kind: z.literal("tag"), config: z.object({ tag: Tag }) }),
  z.object({ ...Place, kind: z.literal("note"), config: z.object({ text: z.string().trim().max(500) }) }),
  /** `message` is said when the path has not answered the customer yet. `summary` writes the collected details in the notes. */
  z.object({ ...Place, kind: z.literal("handover"), config: z.object({ message: z.string().trim().max(600), summary: z.boolean() }) }),
]);
export type Node = z.infer<typeof Node>;
export type NodeKind = Node["kind"];
export type NodeOf<K extends NodeKind> = Extract<Node, { kind: K }>;

export const Exit = z.enum(["next", "yes", "no", "quote_ready", "not_sure", "complete"]);
export type Exit = z.infer<typeof Exit>;
export const Edge = z.object({ from: Id, exit: Exit, to: Id });
export type Edge = z.infer<typeof Edge>;

export const Graph = z.object({ nodes: z.array(Node).min(1).max(60), edges: z.array(Edge).max(120) });
export type Graph = z.infer<typeof Graph>;

export const EXIT_LABEL: Record<Exit, string> = { next: "the next step", yes: "Yes", no: "No", quote_ready: "Quote ready", not_sure: "Not sure", complete: "Complete" };

/** The ways out of a step. */
export function exitsOf(n: Node): Exit[] {
  switch (n.kind) {
    case "condition":
      return ["yes", "no"];
    case "agent":
      return n.config.capabilities.quote ? ["quote_ready", "not_sure"] : ["not_sure"];
    case "collect":
      return ["complete"];
    case "handover":
      return [];
    default:
      return ["next"];
  }
}

const quoted = (s: string) => `“${s}”`;

/** The one line a step shows on the canvas, in messages and in the log. */
export function titleOf(n: Node): string {
  switch (n.kind) {
    case "trigger":
      return "New Messenger message";
    case "condition": {
      const c = n.config;
      if (c.test === "asks_person") return "Asks for a person, or says stop?";
      if (c.test === "business_hours") return "In business hours?";
      if (c.test === "first_message") return "First message of the chat?";
      if (c.test === "keywords") return c.keywords.length ? `Mentions ${c.keywords.slice(0, 3).join(", ")}${c.keywords.length > 3 ? "…" : ""}?` : "Mentions a keyword?";
      return c.tag ? `Tagged ${quoted(c.tag)}?` : "Has a tag?";
    }
    case "agent":
      return "Agent";
    case "saved_reply":
      return n.config.name ? quoted(n.config.name) : "Saved reply";
    case "collect":
      return "Collect details";
    case "tag":
      return n.config.tag ? `Tag the chat ${quoted(n.config.tag)}` : "Tag the chat";
    case "note":
      return "Write a note";
    case "handover":
      return n.config.summary ? "To the team, with a summary in the notes" : "To the team";
  }
}

export interface Problem {
  /** The step to look at; null when the problem is the workflow as a whole. */
  nodeId: string | null;
  message: string;
}

const RULE = "Every path must end in a reply or a hand over.";
const REPLIES: NodeKind[] = ["agent", "saved_reply", "collect"];

/**
 * Why a workflow can't be deployed; empty when it can. Drafts may break these while they are being built.
 * `savedReplyIds`: the Page's saved replies, to notice one that was deleted.
 */
export function deployProblems(g: Graph, savedReplyIds?: ReadonlySet<string>): Problem[] {
  const out: Problem[] = [];
  const add = (n: Node | null, message: string) => out.push({ nodeId: n?.id ?? null, message });
  const byId = new Map(g.nodes.map((n) => [n.id, n]));
  if (byId.size !== g.nodes.length) return [{ nodeId: null, message: "Two steps share an id. Reload the page and try again." }];

  const triggers = g.nodes.filter((n) => n.kind === "trigger");
  if (triggers.length !== 1) {
    add(null, triggers.length ? "A workflow has one trigger. Remove the extra one." : "The trigger is missing.");
    return out;
  }

  const next = new Map<string, Node>();
  for (const e of g.edges) {
    const from = byId.get(e.from);
    const to = byId.get(e.to);
    if (!from || !to) add(from ?? to ?? null, "A connector leads to a step that no longer exists.");
    else if (!exitsOf(from).includes(e.exit)) add(from, `${quoted(titleOf(from))} has no ${quoted(EXIT_LABEL[e.exit])} way out. Remove that connector.`);
    else if (to.kind === "trigger") add(to, "Nothing can lead back to the trigger.");
    else if (next.has(`${e.from}:${e.exit}`)) add(from, `${quoted(titleOf(from))} has two connectors for ${EXIT_LABEL[e.exit]}. Keep one.`);
    else next.set(`${e.from}:${e.exit}`, to);
  }
  const after = (n: Node) => exitsOf(n).flatMap((x) => next.get(`${n.id}:${x}`) ?? []);

  // Loops: a step that can reach itself would answer the same message for ever.
  const state = new Map<string, "open" | "done">();
  let loop: Node | null = null;
  const visit = (n: Node) => {
    state.set(n.id, "open");
    for (const m of after(n)) {
      if (state.get(m.id) === "open") loop ??= m;
      else if (!state.has(m.id)) visit(m);
    }
    state.set(n.id, "done");
  };
  visit(triggers[0]!);
  if (loop) add(loop, `The path comes back to ${quoted(titleOf(loop))}. Remove the connector that goes back.`);

  for (const n of g.nodes) {
    const title = quoted(titleOf(n));
    if (!state.has(n.id)) {
      add(n, `${title} isn't connected. Connect it or delete it.`);
      continue;
    }
    for (const x of exitsOf(n)) {
      if (next.has(`${n.id}:${x}`)) continue;
      if (n.kind === "saved_reply") continue; // a reply may end a path
      add(n, x === "next" ? `${title} has no next step. ${RULE}` : `${title} has no step for ${EXIT_LABEL[x]}. ${RULE}`);
    }
    if (n.kind === "saved_reply") {
      if (!n.config.replyId) add(n, "A Saved reply step has no reply chosen.");
      else if (savedReplyIds && !savedReplyIds.has(n.config.replyId)) add(n, `The saved reply ${title} was deleted. Choose another.`);
    }
    if (n.kind === "condition") {
      if (n.config.test === "keywords" && !n.config.keywords.length) add(n, "A Condition has no keywords to look for.");
      if (n.config.test === "has_tag" && !n.config.tag) add(n, "A Condition has no tag to look for.");
      if (n.config.test === "business_hours" && (!n.config.hours.days.length || n.config.hours.from === n.config.hours.to)) add(n, `${title} has no open hours.`);
    }
    if (n.kind === "tag" && !n.config.tag) add(n, "A Tag step has no tag.");
    if (n.kind === "note" && !n.config.text) add(n, "A Note step has nothing to write.");
    if (n.kind === "collect" && !n.config.details.length) add(n, "Collect details has no details to ask for.");
    if (n.kind === "agent" && n.config.capabilities.quote && !n.config.details.length) add(n, "The Agent collects quote details, but none are listed.");
  }

  // Asking for a person, or to stop, always reaches one, and is checked before anything answers.
  const guards = g.nodes.filter((n) => n.kind === "condition" && n.config.test === "asks_person");
  if (!guards.length) add(null, "“Asks for a person, or says stop?” can be moved, but not removed. Add it back.");
  for (const n of guards) {
    const yes = next.get(`${n.id}:yes`);
    if (yes && yes.kind !== "handover") add(n, `${quoted(titleOf(n))} must lead straight to a Hand over for Yes.`);
  }
  if (guards.length && !loop) {
    const seen = new Set<string>();
    const unguarded = (n: Node): Node | null => {
      if (seen.has(n.id) || guards.includes(n)) return null;
      seen.add(n.id);
      if (REPLIES.includes(n.kind)) return n;
      for (const m of after(n)) {
        const found = unguarded(m);
        if (found) return found;
      }
      return null;
    };
    const early = unguarded(triggers[0]!);
    if (early) add(early, `${quoted(titleOf(early))} can answer before “Asks for a person, or says stop?” is checked. Move that condition above it.`);
  }
  return out;
}

/** How many things differ between the draft and the live version. Moving a step on the canvas is not a change. */
export function countChanges(draft: Graph, live: Graph | null): number {
  if (!live) return draft.nodes.length;
  const nodes = (g: Graph) => new Map(g.nodes.map((n) => [n.id, canonical({ kind: n.kind, config: n.config })]));
  const edges = (g: Graph) => new Set(g.edges.map((e) => `${e.from}:${e.exit}:${e.to}`));
  const [a, b] = [nodes(draft), nodes(live)];
  const [c, d] = [edges(draft), edges(live)];
  let n = 0;
  for (const [id, v] of a) if (b.get(id) !== v) n++;
  for (const id of b.keys()) if (!a.has(id)) n++;
  // A connector of an added or removed step belongs to that change.
  const both = (e: string) => a.has(e.split(":")[0]!) && b.has(e.split(":")[0]!);
  const moved = new Set([...[...c].filter((e) => !d.has(e)), ...[...d].filter((e) => !c.has(e))].filter(both).map((e) => e.split(":").slice(0, 2).join(":")));
  return n + moved.size;
}

/** JSON with sorted keys: Postgres jsonb does not keep their order. */
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (v && typeof v === "object") return `{${Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => `${k}:${canonical(x)}`).join(",")}}`;
  return JSON.stringify(v);
}

export const HANDOVER_LINE = "I’ve passed this to our team. They’ll reply to you here.";

/** "Answer and collect quotes", the ready-made workflow a Page starts from (Figma 52, A). */
export function starterGraph(savedReplies: { id: string; name: string }[] = []): Graph {
  const closed = savedReplies.find((r) => /clos|outside|after hours/i.test(r.name));
  const id = () => randomUUID().slice(0, 8);
  const [trigger, person, team, hours, shut, agent, unsure, tag, done] = Array.from({ length: 9 }, id) as [string, string, string, string, string, string, string, string, string];
  const condition = (test: ConditionConfig["test"]): ConditionConfig => ({ test, hours: { days: [1, 2, 3, 4, 5, 6], from: "08:00", to: "21:00" }, keywords: [], tag: "" });
  return {
    nodes: [
      { id: trigger, kind: "trigger", x: 0, y: 0, config: {} },
      { id: person, kind: "condition", x: 0, y: 140, config: condition("asks_person") },
      { id: team, kind: "handover", x: 300, y: 140, config: { message: HANDOVER_LINE, summary: false } },
      { id: hours, kind: "condition", x: 0, y: 270, config: condition("business_hours") },
      { id: shut, kind: "saved_reply", x: 300, y: 270, config: { replyId: closed?.id ?? null, name: closed?.name ?? "", thenWait: true } },
      {
        id: agent,
        kind: "agent",
        x: 0,
        y: 400,
        config: {
          instructions: "Answer customers’ questions. When someone wants a quote, get the details, then pass it to us.",
          capabilities: { savedReplies: true, pageData: true, quote: true, photo: false, note: true, tag: true, handover: true },
          model: "",
          repliesPerChat: 6,
          details: [...DEFAULT_DETAILS],
        },
      },
      { id: unsure, kind: "handover", x: 300, y: 400, config: { message: HANDOVER_LINE, summary: false } },
      { id: tag, kind: "tag", x: 0, y: 550, config: { tag: "Quote" } },
      { id: done, kind: "handover", x: 0, y: 660, config: { message: HANDOVER_LINE, summary: true } },
    ],
    edges: [
      { from: trigger, exit: "next", to: person },
      { from: person, exit: "yes", to: team },
      { from: person, exit: "no", to: hours },
      { from: hours, exit: "no", to: shut },
      { from: hours, exit: "yes", to: agent },
      { from: agent, exit: "not_sure", to: unsure },
      { from: agent, exit: "quote_ready", to: tag },
      { from: tag, exit: "next", to: done },
    ],
  };
}

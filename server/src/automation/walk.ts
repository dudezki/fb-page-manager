import { titleOf, type Capability, type Exit, type Graph, type Node, type NodeKind, type NodeOf } from "./graph.js";
import type { Signs } from "./signs.js";

/**
 * Follows a workflow from its trigger for one message. Pure apart from the runners it is given, so the same walker
 * serves real messages, the Playground and the tests. It decides; it never sends or saves anything itself.
 */

/** Why a chat went to the team when they asked for no more messages. */
export const ASKED_TO_STOP = "asked to stop";

export interface PathStep {
  id: string;
  kind: NodeKind;
  title: string;
  /** What happened there, in a few words. */
  detail: string;
  /** How long it took. Missing on runs from before this was kept. */
  ms?: number;
  /** What the customer saw while an Agent answered, and whether Facebook accepted it. Older runs have `shown` instead, in words. */
  signs?: Signs;
  /** What an Agent used, in order. Missing on runs from before this was kept. */
  used?: Capability[];
}

export interface AgentResult {
  reply: string;
  /** Null when the reply is the whole answer; otherwise the way out it takes. */
  exit: Exit | null;
  /** Why it answered like that, in a few words. */
  why: string;
  /** They asked the Page to stop, in words the check at the trigger does not know. */
  stopped?: boolean;
  /** Why it hands over, when it does. */
  reason?: string;
  detail: string;
  /** For the log: "Agent · quote details". */
  label: string;
  photoId?: string | null;
  used?: Capability[];
}

export interface Runners {
  /** Whether they plainly asked the Page to stop. Checked before any step, whatever the workflow looks like: Meta requires it. */
  stop?(): boolean;
  /** Whether the customer was already told exactly this, so it is not repeated. */
  said?(text: string): boolean;
  condition(n: NodeOf<"condition">): { yes: boolean; detail: string; reason?: string };
  savedReply(n: NodeOf<"saved_reply">): { text: string; name: string } | null;
  agent(n: NodeOf<"agent">): Promise<AgentResult>;
  collect(n: NodeOf<"collect">): Promise<AgentResult>;
  tag(n: NodeOf<"tag">): Promise<void>;
  note(n: NodeOf<"note">): Promise<void>;
  summary(n: NodeOf<"handover">): Promise<void>;
  /** Told about each step as it starts, with the steps before it, so a run can be watched. */
  onStep?(n: Node, before: PathStep[]): Promise<void> | void;
}

export interface WalkResult {
  path: PathStep[];
  reply: string;
  photoId: string | null;
  handedOver: boolean;
  /** Why it was handed over: "quote ready", "asked for a person". */
  reason: string;
  why: string;
  /** The step that answered, for the log. */
  label: string;
  /** The kinds of step this message did not reach. */
  notReached: NodeKind[];
}

export async function walk(g: Graph, run: Runners): Promise<WalkResult> {
  const byId = new Map(g.nodes.map((n) => [n.id, n]));
  const to = (n: Node, exit: Exit) => {
    const e = g.edges.find((x) => x.from === n.id && x.exit === exit);
    return e ? (byId.get(e.to) ?? null) : null;
  };
  const r: WalkResult = { path: [], reply: "", photoId: null, handedOver: false, reason: "", why: "", label: "", notReached: [] };
  const say = (text: string) => (r.reply = [r.reply, text.trim()].filter(Boolean).join("\n\n"));
  /** Silence, and the team has the chat. */
  const stop = () => Object.assign(r, { reply: "", photoId: null, handedOver: true, reason: ASKED_TO_STOP, why: "", label: "Asked to stop" });
  const STOPPED = "Asked to stop: to the team, without a reply";
  const visited = new Set<string>();

  let at: Node | null = g.nodes.find((n) => n.kind === "trigger") ?? null;
  while (at && !visited.has(at.id)) {
    const n: Node = at;
    visited.add(n.id);
    await run.onStep?.(n, r.path);
    const started = Date.now();
    const step = (detail: string, used?: Capability[]) => r.path.push({ id: n.id, kind: n.kind, title: titleOf(n), detail, ms: Date.now() - started, ...(used && { used }) });
    at = null;
    switch (n.kind) {
      case "trigger":
        if (run.stop?.()) {
          step(STOPPED);
          stop();
          break;
        }
        step("Inside 24 hours");
        at = to(n, "next");
        break;
      case "condition": {
        const c = run.condition(n);
        step(c.detail);
        if (c.yes && c.reason) {
          r.reason = c.reason;
          r.label ||= n.config.test === "asks_person" ? "Asks for a person" : titleOf(n);
        }
        at = to(n, c.yes ? "yes" : "no");
        break;
      }
      case "saved_reply": {
        const s = run.savedReply(n);
        r.label ||= "Saved reply";
        if (!s) {
          step("This saved reply no longer exists");
          r.handedOver = true;
          r.reason = "its saved reply was deleted";
          break;
        }
        const said = run.said?.(s.text);
        step(`${said ? "Already said" : "Said"} “${s.name}”`);
        if (!said) say(s.text);
        at = to(n, "next");
        if (!at && n.config.thenWait) {
          r.handedOver = true;
          r.reason ||= `after “${s.name}”`;
        }
        break;
      }
      case "agent":
      case "collect": {
        const a = n.kind === "agent" ? await run.agent(n) : await run.collect(n);
        step(a.stopped ? STOPPED : a.detail, n.kind === "agent" ? a.used : undefined);
        if (a.stopped) {
          stop();
          break;
        }
        say(a.reply);
        r.photoId ??= a.photoId ?? null;
        r.why = a.why;
        r.label = a.label;
        if (a.exit) {
          r.reason = a.reason || (a.exit === "quote_ready" ? "quote ready" : a.exit === "complete" ? "details complete" : "not sure of the answer");
          at = to(n, a.exit);
          // A live workflow was checked, so this is a draft in the Playground: say where it stops instead of going quiet.
          if (!at) r.handedOver = true;
        }
        break;
      }
      case "tag":
        await run.tag(n);
        step("Tagged");
        at = to(n, "next");
        break;
      case "note":
        await run.note(n);
        step("Written in the notes");
        at = to(n, "next");
        break;
      case "handover":
        if (n.config.summary) await run.summary(n);
        r.handedOver = true;
        r.reason ||= "the workflow says so";
        r.label ||= "Hand over";
        // One goodbye at most: an answer already given says enough.
        if (!r.reply && !run.said?.(n.config.message)) say(n.config.message);
        step("To the team");
        break;
    }
  }
  // Nothing said and nobody told would leave the customer waiting for ever.
  if (!r.reply && !r.handedOver) {
    r.handedOver = true;
    r.reason = "the workflow had no answer";
  }
  r.notReached = [...new Set(g.nodes.filter((n) => !visited.has(n.id)).map((n) => n.kind))];
  return r;
}

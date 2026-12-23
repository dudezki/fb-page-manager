import { reach, REPLY_TOP, type Side } from "./addStep";
import type { Graph, NodeKind, RunView } from "./automationApi";

/**
 * "Reply in Messenger" (Figma 60): the card drawn where a path answers the customer, so the canvas shows whether a
 * reply really went out. It is only drawn: it is never saved in the workflow, and can't be moved, deleted or forgotten.
 * Pure, and in the canvas's own pixels.
 */
export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}
export interface ReplyCard extends Box {
  id: string;
  /** The step whose answer it sends. */
  after: string;
  /** On the line that leads to it. */
  label: string;
  /** The side of the step the line leaves from. */
  side: Exclude<Side, "top">;
}

export const REPLY_TITLE = "Reply in Messenger";
export const REPLY_ID = "reply:";
/** The server names this instead of a step while the reply is on its way (SENDING in server/src/automation/store.ts). */
export const SENDING = "reply";
export const replyId = (after: string) => REPLY_ID + after;
export const REPLY_SIZE = { w: 232, h: 60 };
/** From one column of cards to the next. */
const COLUMN = 366;
const BELOW = 56;
const STACK = 28;
const CLEAR = 16;
/** How far down the right column still reads as next to the step. */
const NEAR = 200;

const WRITES: NodeKind[] = ["agent", "collect", "saved_reply"];

/**
 * The steps a path can end at with an answer. An Agent, and Collect details while it is still asking, answer without
 * taking a way out. The others end a path only when nothing follows. A hand over is an ending of its own.
 */
export function repliesAfter(g: Graph): { after: string; label: string }[] {
  const leads = new Set(g.edges.map((e) => e.from));
  const kindOf = new Map(g.nodes.map((n) => [n.id, n.kind]));
  return g.nodes.flatMap((n) => {
    if (n.kind === "agent") return [{ after: n.id, label: "Answered" }];
    if (n.kind === "collect") return [{ after: n.id, label: "Asked" }];
    if (leads.has(n.id)) return [];
    const answered = n.kind === "saved_reply" || ((n.kind === "tag" || n.kind === "note") && [...reach(g, n.id, true)].some((id) => WRITES.includes(kindOf.get(id)!)));
    return answered ? [{ after: n.id, label: "" }] : [];
  });
}

const hits = (a: Box, b: Box, by = CLEAR) => a.x < b.x + b.w + by && b.x < a.x + a.w + by && a.y < b.y + b.h + by && b.y < a.y + a.h + by;

/**
 * Finds each reply card a place that covers nothing. `boxes`: the steps as drawn. `taken`: other things on the canvas,
 * such as an Agent's capabilities. `used`: the sides connectors already leave from or arrive at, as "id:side".
 */
export function placeReplies(g: Graph, boxes: Map<string, Box>, taken: Box[] = [], used: Set<string> = new Set()): ReplyCard[] {
  const full = [...boxes.values(), ...taken];
  const agents = new Set(g.nodes.filter((n) => n.kind === "agent").map((n) => n.id));
  const out: ReplyCard[] = [];
  // An Agent's place is kept for it (`covers` in addStep.ts), so the others go around it.
  for (const { after, label } of repliesAfter(g).sort((a, b) => Number(agents.has(b.after)) - Number(agents.has(a.after)))) {
    const at = boxes.get(after);
    if (!at) continue; // not drawn yet
    const box = (x: number, y: number): Box => ({ x, y, ...REPLY_SIZE });
    const free = (b: Box) => !full.some((o) => hits(b, o));
    /** The first free place going down from `y`. */
    const down = (x: number, y: number) => {
      let b = box(x, y);
      for (let o = full.find((f) => hits(b, f)); o; o = full.find((f) => hits(b, f))) b = box(x, o.y + o.h + STACK);
      return b;
    };
    const kept = box(at.x + COLUMN, at.y + REPLY_TOP);
    const below = box(at.x, at.y + at.h + BELOW);
    const right = down(at.x + COLUMN, at.y);
    const left = box(at.x - COLUMN, at.y);
    const open = (side: Side) => !used.has(`${after}:${side}`);
    const near = right.y - at.y <= NEAR;
    // An Agent's reply is its first way out, on its right like the rest.
    const spot: [ReplyCard["side"], Box] =
      agents.has(after)
        ? ["right", full.some((o) => hits(kept, o, 0)) ? down(kept.x, kept.y) : kept]
        : open("bottom") && free(below) ? ["bottom", below]
        : open("right") && near ? ["right", right]
        : open("left") && free(left) ? ["left", left]
        : ["right", right];
    full.push(spot[1]);
    out.push({ id: replyId(after), after, label, side: spot[0], ...spot[1] });
  }
  return out;
}

export interface ReplyStatus {
  /** The step whose card this is about. */
  after: string;
  state: "sending" | "sent" | "draft" | "held" | "failed";
  text: string;
}
/**
 * What became of the reply, for the one card the run ended at. `done`: the run has been played to its end. `sending`:
 * the server is handing it to Facebook. Null when no reply was written, or the path ended elsewhere.
 */
export function replyStatus(g: Graph, run: Pick<RunView, "path" | "outcome" | "mode" | "reply" | "reason">, o: { done: boolean; sending: boolean; sentAt: string }): ReplyStatus | null {
  const last = run.path.at(-1)?.id;
  if (!last || !repliesAfter(g).some((r) => r.after === last)) return null;
  if (!o.done) return o.sending ? { after: last, state: "sending", text: "Sending…" } : null;
  if (!run.reply) return null;
  if (run.outcome === "not_sent") return { after: last, state: "held", text: "Held back, not sent" };
  if (run.outcome === "failed") return { after: last, state: "failed", text: /^Facebook refused/.test(run.reason ?? "") ? "Facebook refused it" : /^Facebook didn/.test(run.reason ?? "") ? "Facebook didn’t confirm it" : "Not sent" };
  if (run.outcome === "skipped" || !run.outcome) return null;
  // A saved reply may also leave the chat to a person: it was still sent.
  return run.mode === "test" ? { after: last, state: "draft", text: "Draft only, not sent" } : { after: last, state: "sent", text: `Sent · ${o.sentAt}` };
}

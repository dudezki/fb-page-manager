import { exitsOf, sideExit, type Exit, type Graph, type NodeKind, type Step } from "./automationApi";

/**
 * Adding a step from the + on a step's side (Figma 58): which way out it uses, where the new step lands and which steps
 * make room. Pure, so the canvas can show the outcome before anything is chosen.
 */
export type Side = "top" | "right" | "bottom" | "left";
export type NewKind = Exclude<NodeKind, "trigger">;
/** On top: before the step. Any other side: after it, by the way out `exit`. */
export interface Adding {
  id: string;
  side: Side;
  exit: Exit | null;
}

export const CARD = 190;
export const MAX_STEPS = 60;
const COLUMN = 300;
const GAP = 56;
/** A card's height until it has been measured. */
const HEIGHT = 80;
export type HeightOf = (id: string) => number | undefined;

/** Nothing comes before the trigger, and nothing after a hand over. */
export const sidesOf = (s: Step): Side[] => (s.kind === "trigger" ? ["right", "bottom", "left"] : s.kind === "handover" ? ["top"] : ["top", "right", "bottom", "left"]);

/** The way out that carries on down the workflow. */
const mainExit = (s: Step): Exit | null => exitsOf(s).find((x) => x !== sideExit(s)) ?? exitsOf(s)[0] ?? null;
const goesTo = (g: Graph, id: string, exit: Exit) => g.edges.find((e) => e.from === id && e.exit === exit)?.to;

/** The way out a side stands for: the one usually drawn there, unless only another is still free. */
export function exitFor(g: Graph, s: Step, side: Side): Exit | null {
  const usual = (side === "right" ? sideExit(s) : null) ?? mainExit(s);
  return [usual, ...exitsOf(s)].find((x) => x && !goesTo(g, s.id, x)) ?? usual;
}

/** The steps an addition could go before: what the chosen way out leads to now, or the step itself. */
export const followedBy = (g: Graph, a: Adding) => (a.side === "top" ? a.id : a.exit ? goesTo(g, a.id, a.exit) : undefined);

/** All steps reachable from `id`, itself included. */
export function reach(g: Graph, id: string, back = false): Set<string> {
  const seen = new Set([id]);
  for (const x of seen) for (const e of g.edges) if ((back ? e.to : e.from) === x) seen.add(back ? e.from : e.to);
  return seen;
}

/** The workflow with `step` added, connected and placed. */
export function addStep(g: Graph, a: Adding, step: Step, heightOf: HeightOf): Graph {
  const at = g.nodes.find((n) => n.id === a.id);
  if (!at || (a.side !== "top" && !a.exit)) return g;
  const height = (n: Step) => heightOf(n.id) || HEIGHT;
  const next = followedBy(g, a);
  const out = next ? mainExit(step) : null;
  const edges =
    a.side === "top"
      ? g.edges.map((e) => (e.to === a.id ? { ...e, to: step.id } : e))
      : [...g.edges.filter((e) => !(e.from === a.id && e.exit === a.exit)), { from: a.id, exit: a.exit!, to: step.id }];
  if (next && out) edges.push({ from: step.id, exit: out, to: next });

  let nodes = g.nodes;
  const move = (which: (n: Step) => boolean, dx: number, dy: number) => (nodes = nodes.map((n) => (which(n) ? { ...n, x: n.x + dx, y: n.y + dy } : n)));
  const inWay = (x: number, y: number, but?: Set<string>) => nodes.filter((n) => !but?.has(n.id) && Math.abs(n.x - x) < CARD + 16 && n.y < y + HEIGHT + 16 && n.y + height(n) + 16 > y);
  let [x, y] = [at.x, at.y];
  const upstream = reach(g, a.id, true); // stays where it is, so the way in doesn't bend

  if (a.side === "top") {
    // Takes the step's place; it and what is level with it or lower moves down.
    move((n) => n.id === a.id || (n.y >= at.y - 40 && !upstream.has(n.id)), 0, HEIGHT + GAP);
  } else if (a.side === "bottom") {
    y = at.y + height(at) + GAP;
    const blocks = inWay(x, y).filter((n) => !upstream.has(n.id));
    if (blocks.length) {
      const first = Math.min(...blocks.map((n) => n.y));
      move((n) => n.y >= first - 40 && !upstream.has(n.id), 0, y + HEIGHT + GAP - first);
    }
  } else {
    const dx = a.side === "right" ? COLUMN : -COLUMN;
    x += dx;
    // What followed moves one column on when it is in the way, if there is room for it.
    const group = next ? new Set([...reach(g, next)].filter((id) => !upstream.has(id))) : new Set<string>();
    const blocks = inWay(x, y);
    if (blocks.length && blocks.every((n) => group.has(n.id)) && nodes.every((n) => !group.has(n.id) || !inWay(n.x + dx, n.y, group).length)) move((n) => group.has(n.id), dx, 0);
  }
  for (let i = 0; i < MAX_STEPS && inWay(x, y).length; i++) y = Math.max(...inWay(x, y).map((n) => n.y + height(n))) + GAP;
  return { nodes: [...nodes, { ...step, x: Math.round(x), y: Math.round(y) }], edges };
}

/** The sides a connector leaves from and arrives at: the ones that face each other. */
export function facing(from: Step, to: Step, heightOf: HeightOf): [Side, Side] {
  const [h1, h2] = [heightOf(from.id) || HEIGHT, heightOf(to.id) || HEIGHT];
  const apart = to.x >= from.x + CARD + 20 ? to.x - from.x - CARD : from.x >= to.x + CARD + 20 ? from.x - to.x - CARD : 0;
  const below = to.y >= from.y + h1 + 8;
  const level = Math.abs(to.y + h2 / 2 - from.y - h1 / 2) <= apart * 1.2;
  if (apart && (level || !below)) return to.x > from.x ? ["right", "left"] : ["left", "right"];
  return below ? ["bottom", "top"] : ["right", "right"];
}

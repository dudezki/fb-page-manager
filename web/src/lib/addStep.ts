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
/** Under an Agent, its capabilities: how far down from its card, and how wide. Kept free for a full row of them. */
const ROOM = 230;
const ROOM_WIDE = 500;
/** Between the steps an Agent's ways out lead to. The reply is the first of them, a little above the Agent's top. */
const ROW = 88;
export const REPLY_TOP = -24;
/** Below what is in the way. An Agent's reply starts above its card, so less than this would still touch, forever. */
const CLEAR = ROW - HEIGHT - REPLY_TOP + 2;
const besides = (i: number) => REPLY_TOP + ROW * i;
export type HeightOf = (id: string) => number | undefined;

/** An Agent's card (Figma 62): its name, then a row for each way out. The first is the reply, which leads to no step. */
export type Row = Exit | "answered";
export const rowsOf = (s: Step): Row[] => ["answered", ...exitsOf(s)];
const ROW_HEIGHT = 28;
/** The middle of a row, where its line starts. */
export const rowAt = (i: number) => 74 + ROW_HEIGHT * i;
const agentHeight = (rows: number) => 64 + ROW_HEIGHT * rows;
export const tall = (s: Step, heightOf: HeightOf) => (s.kind === "agent" ? agentHeight(rowsOf(s).length) : heightOf(s.id) || HEIGHT);

/** Nothing comes before the trigger, and nothing after a hand over. */
export const sidesOf = (s: Step): Side[] => (s.kind === "trigger" ? ["right", "bottom", "left"] : s.kind === "handover" ? ["top"] : s.kind === "agent" ? ["top", "right"] : ["top", "right", "bottom", "left"]);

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

type Rect = [x: number, y: number, w: number, h: number, pad: number];
/** What an Agent's capabilities cover. A row on its right for each way out stays free. */
export function under(s: Step, x = s.x, y = s.y): Rect[] {
  if (s.kind !== "agent") return [];
  const rows = rowsOf(s).length;
  const h = agentHeight(rows);
  return [[x, y + h, CARD, ROOM, 0], [x, y + besides(rows), ROOM_WIDE, h + ROOM - besides(rows), 0]];
}
/** What a step covers: its card and, for an Agent, its reply and its capabilities. */
const covers = (s: Step, h: number, x = s.x, y = s.y): Rect[] => [
  [x, y, CARD, h, ROW - HEIGHT],
  ...(s.kind === "agent" ? [[x + COLUMN, y + REPLY_TOP, CARD, 60, ROW - HEIGHT] as Rect] : []),
  ...under(s, x, y),
];
const clash = (a: Rect[], b: Rect[]) =>
  a.some(([x, y, w, h, p]) => b.some(([x2, y2, w2, h2, p2]) => ((pad) => x < x2 + w2 + pad && x2 < x + w + pad && y < y2 + h2 + pad && y2 < y + h + pad)(Math.min(p, p2))));

/**
 * Makes room under an Agent. What it leads to opens on its right, a column for each step on; anything else in the way
 * moves down. Unless `force`, a workflow with nothing in the way stays as it is.
 */
function roomFor(g: Graph, id: string, heightOf: HeightOf, force = false): Graph {
  const a = g.nodes.find((n) => n.id === id)!;
  const rects = (n: Step) => covers(n, tall(n, heightOf));
  const upstream = reach(g, id, true);
  const byId = new Map(g.nodes.map((n) => [n.id, n]));
  const next = (n: Step) => exitsOf(n).flatMap((x) => byId.get(goesTo(g, n.id, x) ?? "") ?? []).filter((n) => !upstream.has(n.id));
  const tree = reach({ ...g, edges: g.edges.filter((e) => !upstream.has(e.to)) }, id);
  tree.delete(id);
  const inWay = (n: Step) => n.id !== id && clash(rects(a), rects(n));

  let nodes = g.nodes;
  if (force || nodes.some((n) => tree.has(n.id) && inWay(n))) {
    const at = new Map<string, Step>([[id, a]]);
    /** Places a step at `y`, or below what is there already, and what follows it. Returns where the next one may go. */
    const lay = (n: Step, column: number, y: number): number => {
      if (at.has(n.id)) return y;
      const x = a.x + COLUMN * column;
      for (;;) {
        const taken = [...at.values()].flatMap(rects).filter((r) => clash([r], covers(n, tall(n, heightOf), x, y)));
        if (!taken.length) break;
        y = Math.max(...taken.map((r) => r[1] + r[3])) + CLEAR;
      }
      at.set(n.id, { ...n, x, y });
      let free = y;
      for (const m of next(n)) free = lay(m, column + 1, free);
      return Math.max(free, y + ROW);
    };
    let y = a.y;
    for (const [i, x] of exitsOf(a).entries()) {
      const n = byId.get(goesTo(g, id, x) ?? "");
      if (n && !upstream.has(n.id)) y = lay(n, 1, Math.max(y, a.y + besides(i + 1)));
    }
    nodes = nodes.map((n) => at.get(n.id) ?? n);
  }
  const mine = nodes.filter((n) => n.id === id || tree.has(n.id)).flatMap(rects);
  for (let i = 0; i < MAX_STEPS; i++) {
    const others = nodes.filter((n) => n.id !== id && !tree.has(n.id) && clash(mine, rects(n)));
    if (!others.length) break;
    const first = Math.min(...others.map((n) => n.y));
    const down = Math.max(...others.flatMap((n) => mine.filter((r) => clash([r], rects(n))).map((r) => r[1] + r[3] + CLEAR - n.y)));
    const fixed = others.some((n) => upstream.has(n.id)) ? new Set<string>() : upstream;
    nodes = nodes.map((n) => (n.id !== id && !tree.has(n.id) && !fixed.has(n.id) && n.y >= first - 40 ? { ...n, y: n.y + down } : n));
  }
  return { ...g, nodes };
}
/** A workflow saved before capabilities were drawn, with room made for them. Only places change. */
export function makeRoom(g: Graph, heightOf: HeightOf = () => undefined): Graph {
  const agents = g.nodes.filter((n) => n.kind === "agent").sort((a, b) => a.y - b.y);
  return agents.reduce((all, n) => roomFor(all, n.id, heightOf), g);
}

/** The workflow with `step` added, connected and placed. */
export function addStep(g: Graph, a: Adding, step: Step, heightOf: HeightOf): Graph {
  const at = g.nodes.find((n) => n.id === a.id);
  if (!at || (a.side !== "top" && !a.exit)) return g;
  const height = (n: Step) => tall(n, heightOf);
  const next = followedBy(g, a);
  const out = next ? mainExit(step) : null;
  const edges =
    a.side === "top"
      ? g.edges.map((e) => (e.to === a.id ? { ...e, to: step.id } : e))
      : [...g.edges.filter((e) => !(e.from === a.id && e.exit === a.exit)), { from: a.id, exit: a.exit!, to: step.id }];
  if (next && out) edges.push({ from: step.id, exit: out, to: next });

  let nodes = g.nodes;
  const move = (which: (n: Step) => boolean, dx: number, dy: number) => (nodes = nodes.map((n) => (which(n) ? { ...n, x: n.x + dx, y: n.y + dy } : n)));
  const inWay = (x: number, y: number, but?: Set<string>, s = step) => nodes.filter((n) => !but?.has(n.id) && clash(covers(s, tall(s, heightOf), x, y), covers(n, height(n))));
  let [x, y] = [at.x, at.y];
  const upstream = reach(g, a.id, true); // stays where it is, so the way in doesn't bend

  if (step.kind === "agent") {
    // Takes its place, and then the room it needs.
    if (a.side === "bottom") y += height(at) + GAP;
    if (a.side === "right" || a.side === "left") x += a.side === "right" ? COLUMN : -COLUMN;
    return makeRoom(roomFor({ nodes: [...nodes, { ...step, x: Math.round(x), y: Math.round(y) }], edges }, step.id, heightOf, true), heightOf);
  }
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
    const way = at.kind === "agent" ? exitsOf(at).indexOf(a.exit!) : -1;
    if (way >= 0) y += besides(way + 1);
    // What followed moves one column on when it is in the way, if there is room for it.
    const group = next ? new Set([...reach(g, next)].filter((id) => !upstream.has(id))) : new Set<string>();
    const blocks = inWay(x, y);
    if (blocks.length && blocks.every((n) => group.has(n.id)) && nodes.every((n) => !group.has(n.id) || !inWay(n.x + dx, n.y, group, n).length)) move((n) => group.has(n.id), dx, 0);
  }
  for (let i = 0; i < MAX_STEPS && inWay(x, y).length; i++) y = Math.max(...inWay(x, y).map((n) => n.y + height(n))) + GAP;
  const all = { nodes: [...nodes, { ...step, x: Math.round(x), y: Math.round(y) }], edges };
  // An Agent's ways out are in the order of its rows, so what they lead to is too, or the lines would cross.
  const ways = at.kind === "agent" ? exitsOf(at).flatMap((e) => all.nodes.find((n) => n.id === goesTo(all, at.id, e) && !upstream.has(n.id))?.y ?? []) : [];
  return makeRoom(ways.some((v, i) => i > 0 && v < ways[i - 1]!) ? roomFor(all, at.id, heightOf, true) : all, heightOf);
}

/**
 * The workflow without a step. What led to it goes on to what followed it, which closes the gap. A hand over that only
 * this step led to goes with it. An Agent has no way out that simply carries on, so what followed one is left as it is.
 */
export function removeStep(g: Graph, id: string, heightOf: HeightOf = () => undefined): Graph {
  const s = g.nodes.find((n) => n.id === id)!;
  const main = s.kind === "agent" ? null : mainExit(s);
  const next = main ? goesTo(g, id, main) : undefined;
  const alone = new Set(g.nodes.filter((n) => n.kind === "handover" && n.id !== next && g.edges.some((e) => e.to === n.id) && g.edges.every((e) => e.to !== n.id || e.from === id)).map((n) => n.id));
  const nodes = g.nodes.filter((n) => n.id !== id && !alone.has(n.id));
  const edges = g.edges.filter((e) => e.from !== id && (e.to !== id || (next && next !== e.from))).map((e) => (e.to === id ? { ...e, to: next! } : e));
  const out = { nodes, edges };
  const to = nodes.find((n) => n.id === next);
  if (!to) return out;
  // Steps that lead here some other way stay put, and so does everything if it would land on them.
  const group = reach(out, to.id);
  const up = reach(g, id, true);
  if ([...group].some((x) => up.has(x)) || edges.some((e) => group.has(e.to) && !group.has(e.from) && !up.has(e.from))) return out;
  const moved = nodes.map((n) => (group.has(n.id) ? { ...n, x: n.x + s.x - to.x, y: n.y + s.y - to.y } : n));
  const rects = (n: Step) => covers(n, tall(n, heightOf));
  const still = moved.filter((n) => !group.has(n.id)).flatMap(rects);
  return moved.some((n) => group.has(n.id) && clash(rects(n), still)) ? out : { nodes: moved, edges };
}

/** The sides a connector leaves from and arrives at: the ones that face each other. */
export function facing(from: Step, to: Step, heightOf: HeightOf): [Side, Side] {
  const [h1, h2] = [tall(from, heightOf), tall(to, heightOf)];
  const apart = to.x >= from.x + CARD + 20 ? to.x - from.x - CARD : from.x >= to.x + CARD + 20 ? from.x - to.x - CARD : 0;
  const below = to.y >= from.y + h1 + 8;
  // Under an Agent are its capabilities, so it is always left from the right.
  if (from.kind === "agent") return ["right", to.x >= from.x + CARD + 20 ? "left" : below ? "top" : "right"];
  const level = Math.abs(to.y + h2 / 2 - from.y - h1 / 2) <= apart * 1.2;
  if (apart && (level || !below)) return to.x > from.x ? ["right", "left"] : ["left", "right"];
  // Nothing comes into an Agent on the right: its ways out are there.
  return below ? ["bottom", "top"] : ["right", to.kind === "agent" ? "left" : "right"];
}

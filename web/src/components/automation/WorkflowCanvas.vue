<script setup lang="ts">
import "@vue-flow/core/dist/style.css";
import { BezierEdge, ConnectionMode, EdgeLabelRenderer, getBezierPath, Handle, MarkerType, Position, useVueFlow, VueFlow, type Connection, type Edge, type EdgeProps, type Node } from "@vue-flow/core";
import { computed, nextTick, ref, watch } from "vue";
import { addStep, CARD, exitFor, facing, makeRoom, MAX_STEPS, rowAt, rowsOf, sidesOf, tall, under as roomUnder, type Adding, type NewKind, type Row, type Side } from "../../lib/addStep";
import { canDelete, capabilitiesOf, CAPABILITY, describe, EXIT_LABEL, exitsOf, KIND, newStep, sideExit, type Capability, type Exit, type Graph, type Part, type Problem, type Step } from "../../lib/automationApi";
import { placeReplies, REPLY_ID, REPLY_SIZE, REPLY_TITLE, type Box, type ReplyCard, type ReplyStatus } from "../../lib/replyCards";
import type { Trace } from "../../lib/runPlayer";
import Icon from "../Icon.vue";
import ModelLogo from "../ModelLogo.vue";
import AgentCapabilities, { PITCH, REACH, type Use } from "./AgentCapabilities.vue";

/**
 * The workflow canvas (Figma 52), and the only file that knows Vue Flow: it draws the draft and turns clicks, drags
 * and keys back into changes to it. A step's four sides each carry a + (Figma 58): a click asks for a new step there, a
 * drag connects to another step. Cards are an icon and what the step does (Figma 59). An Agent has the logo of its
 * model, a row for each way out (Figma 62), and what it may use under it (Figma 61). Where a path answers, the reply is
 * drawn as its last card (Figma 60). Connectors are dashed, curved and moving, as the owner asked; they stand still
 * for people who prefer reduced motion.
 */
const graph = defineModel<Graph>({ required: true });
const selected = defineModel<string | null>("selected", { required: true });
/** The capability open for the selected Agent, instead of the Agent. */
const part = defineModel<Part | null>("part", { default: null });
/** The + that was clicked: the new step's place is drawn until one is chosen. */
const adding = defineModel<Adding | null>("adding", { default: null });
const props = defineProps<{ modelOf: (id: string) => string; /** Whose model it is, for its logo. */ makerOf: (id: string) => string; problems: Problem[]; /** Only to look at: no adding, moving or connecting. */ preview?: boolean; /** With `preview`: a message on its way through (Figma 57). */ trace?: Trace | null }>();
const emit = defineEmits<{ remove: [id: string]; cut: [before: Graph, what: string]; detach: [id: string, c: Capability] }>();

const SIDES: Record<Side, { position: Position; label: string }> = {
  top: { position: Position.Top, label: "Add a step before" },
  right: { position: Position.Right, label: "Add a step on the right of" },
  bottom: { position: Position.Bottom, label: "Add a step below" },
  left: { position: Position.Left, label: "Add a step on the left of" },
};
const root = ref<HTMLElement | null>(null);
const pickedEdge = ref<string | null>(null);
const flowId = props.preview ? "workflow-preview" : "workflow";
/** Steps are saved for cards CARD wide; drawn wider, their columns move apart to match, and nothing saved changes. */
const WIDTH = 232;
const WIDER = WIDTH / CARD;
const START = { x: 28, y: 24, zoom: 1 };
const { viewport, zoomIn, zoomOut, zoomTo, setViewport, connectionStartHandle, findNode } = useVueFlow(flowId);
const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

const troubled = computed(() => new Map(props.problems.filter((p) => p.nodeId).map((p) => [p.nodeId!, p.message])));
const heightOf = (id: string) => findNode(id)?.dimensions.height;
const NEW = "new-step";
/** The workflow as drawn: the draft, with room made for the step being added. What is only looked at may be from before capabilities were drawn. */
const shown = computed(() => (props.preview ? makeRoom(graph.value) : adding.value && graph.value.nodes.length < MAX_STEPS ? addStep(graph.value, adding.value, { ...newStep("note", 0, 0), id: NEW }, heightOf) : graph.value));
const byId = computed(() => new Map(shown.value.nodes.map((n) => [n.id, n])));
const edgeId = (e: { from: string; exit: string }) => `${e.from}:${e.exit}`;
const nodes = computed<Node[]>(() => [
  ...shown.value.nodes.map((s) => ({ id: s.id, type: "step", position: { x: s.x * WIDER, y: s.y }, data: s })),
  ...replies.value.map((r) => ({ id: r.id, type: "reply", position: { x: r.x, y: r.y }, data: r, draggable: false, connectable: false })),
]);
/** The connectors the message went along, and the one it is coming in on. */
const ways = computed(() => {
  const t = props.trace;
  const between = (from?: string, to?: string | null) => graph.value.edges.filter((e) => e.from === from && e.to === to).slice(0, 1).map(edgeId);
  return { passed: new Set(t?.passed.flatMap((id, i) => between(id, t.passed[i + 1]))), moving: t ? between(t.passed.at(-1), t.current)[0] : undefined };
});
const passed = computed(() => new Set(props.trace?.passed));
/** The sides each connector runs between. Two ways out never share a line. */
const sides = computed(() => {
  const out = new Map<string, [Side | `exit:${Exit}`, Side]>();
  for (const e of shown.value.edges) {
    const [from, to] = [byId.value.get(e.from), byId.value.get(e.to)];
    if (!from || !to) continue;
    const [a, b] = facing(from, to, heightOf);
    const shares = exitsOf(from).length > 1 && a === "bottom" && sideExit(from) === e.exit && shown.value.edges.some((o) => o.from === e.from && o.exit !== e.exit && facing(from, byId.value.get(o.to) ?? to, heightOf)[0] === "bottom");
    out.set(edgeId(e), shares ? ["right", "right"] : [from.kind === "agent" ? `exit:${e.exit}` : a, b]);
  }
  return out;
});
/** Drawn where a path answers, wherever there is room. Not part of the workflow, so never saved. */
const replies = computed(() => {
  const boxes = new Map<string, Box>(shown.value.nodes.map((s) => [s.id, { x: s.x * WIDER, y: s.y, w: WIDTH, h: s.kind === "agent" ? tall(s, heightOf) : heightOf(s.id) || 60 }]));
  const taken = shown.value.nodes.flatMap((s) => roomUnder(s)).map(([x, y, w, h]): Box => ({ x: x * WIDER, y, w: w * WIDER, h }));
  const used = new Set(shown.value.edges.flatMap((e) => ((s) => (s ? [`${e.from}:${s[0]}`, `${e.to}:${s[1]}`] : []))(sides.value.get(edgeId(e)))));
  return placeReplies(shown.value, boxes, taken, used).filter((r) => r.after !== NEW);
});
/** Where the canvas opens: at the first step, with a reply on its left in view too. */
const start = computed(() => ({ ...START, x: START.x - Math.min(0, ...replies.value.map((r) => r.x)) }));
const OPPOSITE = { bottom: "top", right: "left", left: "right" } as const;
const replyEdges = computed<Edge[]>(() =>
  replies.value.map((r) => {
    const status = replyOf(r);
    const agent = byId.value.get(r.after)?.kind === "agent";
    const color = status?.state === "sending" ? "var(--color-accent)" : status?.state === "sent" ? "var(--color-ok)" : "var(--color-fg-3)";
    return {
      id: `${r.id}:line`,
      source: r.after,
      sourceHandle: agent ? "exit:answered" : r.side,
      target: r.id,
      targetHandle: OPPOSITE[r.side],
      type: "line",
      selectable: false,
      class: props.trace && !status ? "is-faded" : "",
      animated: !calm && (!props.trace || status?.state === "sending"),
      label: (!agent && r.label) || undefined,
      labelStyle: { fill: status?.state === "sending" || status?.state === "sent" ? color : "var(--color-fg-2)", fontSize: "12px" },
      labelBgStyle: { fill: "var(--color-app)" },
      labelBgPadding: [5, 2] as [number, number],
      style: { stroke: color, strokeWidth: status ? 2 : 1.5, strokeDasharray: status?.state === "sent" ? "none" : 5 },
      data: { moving: status?.state === "sending" && !calm, fixed: true },
      markerEnd: { type: MarkerType.ArrowClosed, color, width: 16, height: 16 },
      ariaLabel: `${describe(byId.value.get(r.after)!, props).title}, ${r.label || "next"}, to ${REPLY_TITLE}`,
    };
  }),
);
const edges = computed<Edge[]>(() => [
  ...replyEdges.value,
  ...shown.value.edges.flatMap((e) => {
    const [from, to] = [byId.value.get(e.from), byId.value.get(e.to)];
    if (!from || !to) return [];
    const picked = pickedEdge.value === edgeId(e);
    const way = ways.value.moving === edgeId(e) ? "moving" : ways.value.passed.has(edgeId(e)) ? "passed" : null;
    const lit = picked || way === "moving" || e.from === NEW || e.to === NEW ? "var(--color-accent)" : way ? "var(--color-ok)" : null;
    const color = lit ?? "var(--color-fg-3)";
    return [
      {
        id: edgeId(e),
        source: e.from,
        sourceHandle: sides.value.get(edgeId(e))![0],
        target: e.to,
        targetHandle: sides.value.get(edgeId(e))![1],
        type: "line",
        class: props.trace && !way ? "is-faded" : "",
        animated: !calm && (!props.trace || way === "moving"),
        label: (from.kind !== "agent" && EXIT_LABEL[e.exit]) || undefined, // named on the Agent's row
        labelStyle: { fill: lit ?? "var(--color-fg-2)", fontSize: "12px" },
        labelBgStyle: { fill: "var(--color-app)" },
        labelBgPadding: [5, 2] as [number, number],
        style: { stroke: color, strokeWidth: way ? 2 : 1.5, strokeDasharray: way === "passed" ? "none" : 5 },
        data: { moving: way === "moving" && !calm },
        markerEnd: { type: MarkerType.ArrowClosed, color, width: 16, height: 16 },
        ariaLabel: `${describe(from, props).title}, ${EXIT_LABEL[e.exit] || "next"}, to ${describe(to, props).title}`,
      },
    ];
  }),
]);

/** Connecting `from` to `to` must not lead back to where it started. */
function loops(from: string, to: string) {
  const seen = new Set<string>();
  const queue = [to];
  while (queue.length) {
    const id = queue.pop()!;
    if (id === from) return true;
    if (seen.has(id)) continue;
    seen.add(id);
    queue.push(...graph.value.edges.filter((e) => e.from === id).map((e) => e.to));
  }
  return false;
}
/** A drag from the top leads into the step; from any other side, out of it. */
function ends(c: Connection) {
  const [from, to, side] = c.sourceHandle === "top" ? [c.target, c.source, c.targetHandle?.startsWith("exit:") ? c.targetHandle : "bottom"] : [c.source, c.target, c.sourceHandle ?? "right"];
  const step = byId.value.get(from);
  const exit = side.startsWith("exit:") ? (side.slice(5) as Row) : step ? exitFor(graph.value, step, side as Side) : null;
  return { from, to, exit: step && exit !== "answered" ? exit : null };
}
const valid = (c: Connection) => {
  const { from, to, exit } = ends(c);
  return !!exit && from !== to && byId.value.has(to) && byId.value.get(to)?.kind !== "trigger" && !loops(from, to);
};
/** Vue Flow asks this of every line, not only of one being dragged. A reply's own line is ours; nobody can drag one there. */
const allowed = (c: Connection) => ("id" in c && c.target.startsWith(REPLY_ID)) || valid(c);
function connect(from: string, exit: Exit, to: string | null) {
  const rest = graph.value.edges.filter((e) => !(e.from === from && e.exit === exit));
  graph.value = { ...graph.value, edges: to && !loops(from, to) ? [...rest, { from, exit, to }] : rest };
}
function removeEdge(id: string) {
  const e = graph.value.edges.find((x) => edgeId(x) === id);
  if (!e) return;
  const before = graph.value;
  connect(e.from, e.exit, null);
  pickedEdge.value = pointed.value = null;
  emit("cut", before, `the line${EXIT_LABEL[e.exit] ? ` “${EXIT_LABEL[e.exit]}”` : ""}`);
}
/** The line under the pointer. It lingers, so the pointer can get to its button. */
const pointed = ref<string | null>(null);
let leaving: ReturnType<typeof setTimeout> | undefined;
function pointAt(id: string | null) {
  clearTimeout(leaving);
  if (id) pointed.value = id;
  else leaving = setTimeout(() => (pointed.value = null), 150);
}
function onConnect(c: Connection) {
  const { from, to, exit } = ends(c);
  if (valid(c)) connect(from, exit!, to);
}

const place = (id: string, x: number, y: number) => (graph.value = { ...graph.value, nodes: graph.value.nodes.map((n) => (n.id === id ? { ...n, x: Math.round(x), y: Math.round(y) } : n)) });
function openPart(id: string, p: Part) {
  pickedEdge.value = null;
  adding.value = null;
  selected.value = id;
  part.value = p;
}
function ask(s: Step, side: Side, exit?: Exit) {
  pickedEdge.value = null;
  selected.value = null;
  adding.value = { id: s.id, side, exit: side === "top" ? null : (exit ?? exitFor(graph.value, s, side)) };
}
/** Puts the chosen step where its place was drawn. */
function add(kind: NewKind) {
  if (!adding.value || graph.value.nodes.length >= MAX_STEPS) return;
  const step = newStep(kind, 0, 0);
  graph.value = addStep(graph.value, adding.value, step, heightOf);
  adding.value = null;
  selected.value = step.id;
}

function open(id: string) {
  if (props.preview || id === NEW || id.startsWith(REPLY_ID)) return;
  pickedEdge.value = null;
  adding.value = null;
  selected.value = id;
  part.value = null;
}
function onCardKey(e: KeyboardEvent, s: Step) {
  const by = { ArrowUp: [0, -10], ArrowDown: [0, 10], ArrowLeft: [-10, 0], ArrowRight: [10, 0] }[e.key];
  if (e.key === "Enter" || e.key === " ") open(s.id);
  else if (by) place(s.id, s.x + by[0]!, s.y + by[1]!);
  else return;
  e.preventDefault();
}
function onKey(e: KeyboardEvent) {
  if (props.preview) return;
  if (e.key === "Escape") {
    pickedEdge.value = null;
    selected.value = null;
    adding.value = null;
  }
  if ((e.key !== "Delete" && e.key !== "Backspace") || adding.value) return;
  const [agent, cap] = ((document.activeElement as HTMLElement | null)?.dataset.cap ?? (part.value ? `${selected.value}:${part.value}` : "")).split(":") as [string, Part | undefined];
  if (cap && !pickedEdge.value) {
    if (cap !== "add") emit("detach", agent, cap);
    return e.preventDefault();
  }
  const focused = (document.activeElement as HTMLElement | null)?.dataset.step;
  const edge = graph.value.edges.find((x) => edgeId(x) === pickedEdge.value);
  const id = focused ?? selected.value;
  if (edge) removeEdge(edgeId(edge));
  else if (id && byId.value.has(id) && canDelete(byId.value.get(id)!)) emit("remove", id);
  else return;
  e.preventDefault();
}
/** Low enough for Fit to show the longest workflow, MAX_STEPS in one column. */
const MIN_ZOOM = 0.05;
/** Vue Flow's own fit only knows the cards, not what is drawn under an Agent. */
function fit() {
  const box = root.value?.getBoundingClientRect();
  if (!box) return;
  const all = shown.value.nodes.map((s) => {
    const [x, y, h] = [s.x * WIDER, s.y, tall(s, heightOf)];
    return s.kind === "agent" ? [x, y, x + Math.max(WIDTH, (capabilitiesOf(s).length + (props.preview ? 0 : 1)) * PITCH), y + h + REACH] : [x, y, x + WIDTH, y + h];
  });
  all.push(...replies.value.map((r) => [r.x, r.y, r.x + r.w, r.y + r.h]));
  const [left, top, right, bottom] = [0, 1, 2, 3].map((i) => (i < 2 ? Math.min : Math.max)(...all.map((r) => r[i]!))) as [number, number, number, number];
  const zoom = Math.max(MIN_ZOOM, Math.min(1, box.width / ((right - left) * 1.24), box.height / ((bottom - top) * 1.24)));
  void setViewport({ x: box.width / 2 - ((left + right) / 2) * zoom, y: box.height / 2 - ((top + bottom) / 2) * zoom, zoom }, { duration: calm ? 0 : 200 });
}
/** Borders gain contrast as the workflow gets smaller. */
const edgeColor = computed(() => `color-mix(in srgb, var(--color-fg-3) ${Math.round(Math.min(1, Math.max(0, (1 - viewport.value.zoom) / 0.6)) * 100)}%, var(--color-line-strong))`);
/** Brings a step into view when the drawer or a message opens it. */
const spot = (id: string, p?: Part | null) => root.value?.querySelector<HTMLElement>(p ? `[data-cap="${id}:${p}"]` : `[data-step="${id}"]`);
function reveal(id: string, p?: Part | null) {
  void nextTick(() => {
    const at = spot(id, p)?.getBoundingClientRect();
    // While a message is at an Agent, what it uses is worth seeing too.
    const more = at && props.trace && byId.value.get(id)?.kind === "agent" ? REACH * viewport.value.zoom : 0;
    const r = at && { left: at.left, right: at.right, top: at.top, bottom: at.bottom + more };
    const box = root.value?.getBoundingClientRect();
    if (!r || !box) return;
    // Only as far as it takes: the rest of the workflow stays where the person left it.
    const dx = Math.max(0, box.left + 24 - r.left) || Math.min(0, box.right - 24 - r.right);
    const dy = Math.max(0, box.top + 20 - r.top) || Math.min(0, box.bottom - 56 - r.bottom);
    if (dx || dy) void setViewport({ x: viewport.value.x + dx, y: viewport.value.y + dy, zoom: viewport.value.zoom }, { duration: calm ? 0 : 200 });
  });
}
watch([selected, part], ([id, p]) => id && setTimeout(() => reveal(id, p), 30)); // after the drawer has taken its room
watch(adding, (a) => a && setTimeout(() => reveal(NEW), 60)); // and once the new place is drawn

watch(graph, () => props.preview && void setViewport(start.value)); // another template starts from its top
watch(() => props.trace?.current ?? (props.trace?.reply && REPLY_ID + props.trace.reply.after), (id) => id && reveal(id)); // follows the message down a long workflow

/** Where a step stands while a message goes through. */
type State = "working" | "waiting" | "done" | "held" | "failed" | "off";
function stateOf(s: Step): State | null {
  const t = props.trace;
  if (!t) return null;
  if (t.stopped?.id === s.id) return t.stopped.tone === "bad" ? "failed" : "held";
  if (t.waiting === s.id) return "waiting";
  if (t.current === s.id) return "working";
  return passed.value.has(s.id) ? "done" : "off";
}
const BORDER: Record<State, string> = { working: "", waiting: "", done: "border-ok ring-ok", held: "border-warn ring-warn", failed: "border-bad ring-bad", off: "" };
const SAID: Record<State, string> = { working: "The message is here", waiting: "Waiting for the customer", done: "Passed", held: "Held back here", failed: "Failed here", off: "Not reached" };
function look(s: Step) {
  const state = stateOf(s);
  if (state && BORDER[state]) return `ring-1 ring-inset ${BORDER[state]}`;
  if (!state && selected.value === s.id && !part.value) return "border-accent ring-1 ring-inset ring-accent";
  return !state && troubled.value.has(s.id) ? "border-warn/60" : "at-rest";
}
const replyOf = (r: ReplyCard) => (props.trace?.reply?.after === r.after ? props.trace.reply : null);
const REPLY_LOOK: Record<ReplyStatus["state"], { card: string; text: string }> = {
  sending: { card: "", text: "text-accent" },
  sent: { card: "ring-1 ring-inset border-ok ring-ok", text: "text-fg-2" },
  draft: { card: "at-rest", text: "text-fg-2" },
  held: { card: "ring-1 ring-inset border-warn ring-warn", text: "text-warn" },
  failed: { card: "ring-1 ring-inset border-bad ring-bad", text: "text-bad" },
};
/** The way out the message took. */
function leftBy(s: Step): Exit | null {
  const t = props.trace!;
  const next = t.passed[t.passed.indexOf(s.id) + 1] ?? t.current;
  return graph.value.edges.find((e) => e.from === s.id && e.to === next)?.exit ?? null;
}
/** An Agent's row the message left by. */
function tookBy(s: Step): Row | null {
  const state = stateOf(s);
  if (!state || state === "off" || state === "working" || state === "waiting") return null;
  return leftBy(s) ?? (props.trace?.reply?.after === s.id ? "answered" : null);
}
/** The rows it didn't leave by fade once it is known. */
const isPast = (s: Step) => ["done", "held", "failed"].includes(stateOf(s) ?? "");
const ROW_LABEL: Record<Row, string> = { ...EXIT_LABEL, answered: "Answered" };
/** The smaller line: what the step is set to, or what is happening there. */
function under(s: Step) {
  const [t, state] = [props.trace, stateOf(s)];
  if (t && (state === "held" || state === "failed") && t.stopped!.reason) return { text: t.stopped!.reason[0]!.toUpperCase() + t.stopped!.reason.slice(1), tone: state === "held" ? "text-warn" : "text-bad" };
  if (t && state === "working" && t.line) return { text: t.line, tone: "text-accent" };
  if (t && state === "waiting") return { text: t.line || "Waiting for an answer", tone: "text-fg-2" };
  const note = t?.notes[s.id];
  if (state === "done" && s.kind === "agent" && note?.time) {
    const way = leftBy(s);
    return { text: `${way ? EXIT_LABEL[way] : "Answered"} · ${note.time}`, tone: "text-fg-2" };
  }
  return { text: describe(s, props).sub, tone: "text-fg-2" };
}
/** How one of an Agent's capabilities stands while a message goes through. */
function useOf(s: Step, c: Capability): Use | null {
  const [t, state] = [props.trace, stateOf(s)];
  if (!t || state === "off") return t ? "off" : null;
  if (c === "seen" || c === "typing") {
    const sign = (state === "working" ? t.signs : t.notes[s.id]?.signs)?.[c];
    if (sign === "refused") return "refused";
    return sign !== "shown" ? "off" : state === "working" && c === "typing" ? "using" : "used";
  }
  if (state === "working") return t.using === c ? "using" : t.used.includes(c) ? "used" : "off";
  return t.notes[s.id]?.used.includes(c) ? "used" : "off";
}
/** The line's path, and where its button goes: on it, or beside its label. */
function lineOf(p: EdgeProps) {
  const [path, x, y] = getBezierPath(p);
  const upright = Math.abs(p.targetX - p.sourceX) < Math.abs(p.targetY - p.sourceY);
  const beside = typeof p.label === "string" ? p.label.length * 3.5 + 24 : 0;
  return { path, at: `translate(-50%, -50%) translate(${upright ? x + beside : x}px, ${upright || !beside ? y : y - 24}px)` };
}

const label = (s: Step) => {
  const d = describe(s, props);
  const state = stateOf(s);
  const may = capabilitiesOf(s).map((c) => CAPABILITY[c].name.toLowerCase()).join(", ");
  return [KIND[s.kind].label, d.title, d.sub, may && `Can use ${may}`, state && SAID[state], troubled.value.get(s.id)].filter(Boolean).join(". ");
};
/** Sides a connector touches keep their dot when the + is away. */
const joined = computed(() => new Set(edges.value.flatMap((e) => [`${e.source}:${e.sourceHandle}`, `${e.target}:${e.targetHandle}`])));
/** An Agent's capabilities are below it, and its ways out have a row each on its right. */
const handlesOf = (s: Step) => (Object.entries(SIDES) as [Side, (typeof SIDES)[Side]][]).filter(([side]) => s.kind !== "agent" || side === "top" || side === "left");
const canAdd = (s: Step, side: Side) => !props.preview && s.id !== NEW && sidesOf(s).includes(side);
/** Puts the keyboard on a step. Vue Flow hides a card until it has measured it, so this waits, unless the person went elsewhere. */
function focus(id: string, p?: Part | null, tries = 40) {
  const card = spot(id, p) ?? spot(id);
  if (!card || document.activeElement !== document.body) return;
  card.focus({ preventScroll: true });
  if (document.activeElement !== card && tries) setTimeout(() => focus(id, p, tries - 1), 25);
}
defineExpose({ heightOf, add, connect, reveal, focus: (id: string, p?: Part | null) => focus(id, p) });
</script>

<template>
  <div class="flex min-w-0 flex-1">
    <div
      ref="root"
      class="workflow relative min-w-0 flex-1 overflow-hidden"
      :style="{ backgroundSize: `${20 * viewport.zoom}px ${20 * viewport.zoom}px`, backgroundPosition: `${viewport.x}px ${viewport.y}px`, '--card-edge': edgeColor }"
      @keydown="onKey"
    >
      <VueFlow
        :id="flowId"
        :nodes="nodes"
        :edges="edges"
        :default-viewport="start"
        :min-zoom="MIN_ZOOM"
        :max-zoom="1.6"
        :connection-mode="ConnectionMode.Loose"
        :connection-radius="36"
        :connection-line-options="{ style: { stroke: 'var(--color-accent)', strokeWidth: 1.5, strokeDasharray: 5 } }"
        :is-valid-connection="allowed"
        :delete-key-code="null"
        :nodes-focusable="false"
        :edges-focusable="false"
        :elements-selectable="false"
        :nodes-connectable="!preview"
        :nodes-draggable="!preview && !adding"
        :connect-on-click="false"
        :node-drag-threshold="3"
        pan-on-scroll
        :zoom-on-double-click="false"
        @connect="onConnect"
        @node-click="open($event.node.id)"
        @node-drag-stop="place($event.node.id, $event.node.position.x / WIDER, $event.node.position.y)"
        @edge-click="!preview && !$event.edge.data.fixed && ((pickedEdge = $event.edge.id), root?.querySelector<HTMLElement>('.vue-flow')?.focus())"
        @edge-mouse-enter="!preview && !$event.edge.data.fixed && pointAt($event.edge.id)"
        @edge-mouse-leave="pointAt(null)"
        @pane-click="((pickedEdge = null), (selected = null), (adding = null))"
      >
        <template #node-step="{ data: s }: { data: Step }">
          <div v-if="s.id === NEW" :data-step="s.id" class="grid h-[60px] w-[232px] place-items-center rounded-lg border border-dashed border-accent bg-accent-soft text-small font-medium text-accent">New step</div>
          <div v-else class="step relative" :class="{ 'is-off': stateOf(s) === 'off', 'is-open': selected === s.id && !part }">
            <span v-if="stateOf(s) === 'working' || stateOf(s) === 'waiting'" class="run-ring" :class="{ 'is-ai': s.kind === 'agent' || s.kind === 'collect', 'is-waiting': stateOf(s) === 'waiting', 'is-agent': s.kind === 'agent', 'is-start': s.kind === 'trigger' }" aria-hidden="true" />
            <div
              :role="preview ? 'group' : 'button'"
              :tabindex="preview ? undefined : 0"
              :data-step="s.id"
              :aria-label="label(s)"
              :aria-pressed="preview ? undefined : selected === s.id && !part"
              class="card relative w-[232px] border text-left transition-colors duration-150"
              :class="[look(s), s.kind === 'agent' ? 'agent' : 'min-h-[60px] rounded-lg bg-raised py-[11px] pr-3', s.kind === 'trigger' ? 'rounded-l-[30px] pl-[13px]' : s.kind === 'agent' ? '' : 'pl-[11px]']"
              :style="s.kind === 'agent' ? { height: `${tall(s, heightOf)}px` } : undefined"
              :title="troubled.get(s.id)"
              @keydown="onCardKey($event, s)"
            >
              <template v-if="s.kind === 'agent'">
                <span class="flex h-[54px] items-center gap-[10px] pr-3 pl-[5px]">
                  <ModelLogo :provider="makerOf(s.config.model)" :size="44" round />
                  <span class="min-w-0 flex-1">
                    <span class="block truncate text-small font-medium text-fg">{{ describe(s, props).title }}</span>
                    <span class="tnum block truncate text-cap" :class="under(s).tone" :title="under(s).text">{{ under(s).text }}</span>
                  </span>
                  <Icon v-if="troubled.has(s.id)" name="alert" :size="14" class="shrink-0 text-warn" />
                </span>
                <span class="mt-[5px] block pr-[18px]">
                  <span v-for="x in rowsOf(s)" :key="x" class="block h-[28px] text-right text-cap leading-[28px]" :class="tookBy(s) === x ? 'font-medium text-ok' : ['text-fg', isPast(s) && 'opacity-45']">{{ ROW_LABEL[x] }}</span>
                </span>
              </template>
              <span v-else class="flex items-start gap-2.5">
                <span class="mt-0.5 grid size-8 shrink-0 place-items-center bg-hover text-fg" :class="s.kind === 'trigger' ? 'rounded-full' : 'rounded-[8px]'"><Icon :name="KIND[s.kind].icon" :size="18" /></span>
                <span class="flex min-h-9 min-w-0 flex-1 flex-col justify-center">
                  <span class="line-clamp-2 text-small font-medium text-fg wrap-anywhere">{{ describe(s, props).title }}</span>
                  <span v-if="under(s).text" class="tnum mt-0.5 line-clamp-2 text-cap wrap-anywhere" :class="under(s).tone">{{ under(s).text }}</span>
                </span>
                <Icon v-if="troubled.has(s.id)" name="alert" :size="14" class="mt-0.5 shrink-0 text-warn" />
              </span>
            </div>
            <span v-if="isPast(s) && s.kind !== 'agent'" class="mark" :class="{ done: 'bg-ok', held: 'bg-warn', failed: 'bg-bad' }[stateOf(s) as string]" aria-hidden="true"><Icon :name="stateOf(s) === 'done' ? 'check' : 'alert'" :size="12" /></span>
            <span v-if="!preview && !adding && canDelete(s)" class="tools"><button type="button" class="tool nodrag" :aria-label="`Delete “${describe(s, props).title}”`" title="Delete this step" @click.stop="emit('remove', s.id)" @keydown.stop><Icon name="trash" :size="14" /></button></span>
            <AgentCapabilities v-if="s.kind === 'agent'" :step="s" :title="describe(s, props).title" :open="selected === s.id ? part : null" :preview="preview" :calm="calm" :state-of="(c) => useOf(s, c)" @open="(p) => openPart(s.id, p)" @detach="(c) => emit('detach', s.id, c)" />
          </div>
          <Handle
            v-for="[side, d] in handlesOf(s)"
            :id="side"
            :key="side"
            type="source"
            :position="d.position"
            :connectable-start="canAdd(s, side)"
            :class="{ 'is-in': s.kind === 'agent', 'is-lit': s.kind === 'agent' && isPast(s), 'is-now': s.kind === 'agent' && stateOf(s) === 'working', 'is-quiet': (s.kind !== 'agent' || side === 'left') && !joined.has(`${s.id}:${side}`) && !connectionStartHandle, 'has-plus': canAdd(s, side), 'is-open': adding ? adding.id === s.id : selected === s.id && !part, 'is-pressed': adding?.id === s.id && adding.side === side }"
          >
            <button v-if="canAdd(s, side)" type="button" class="plus" :aria-label="`${d.label} “${describe(s, props).title}”`" :title="side === 'top' ? 'Add a step before, or drag to connect' : 'Add a step after, or drag to connect'" :aria-pressed="adding?.id === s.id && adding.side === side" @click.stop="ask(s, side)" @keydown.enter.stop @keydown.space.stop>
              <Icon name="plus" :size="12" />
            </button>
          </Handle>
          <template v-if="s.kind === 'agent'">
            <Handle
              v-for="(x, i) in rowsOf(s)"
              :id="`exit:${x}`"
              :key="x"
              type="source"
              :position="Position.Right"
              :connectable="x !== 'answered'"
              :connectable-start="x !== 'answered' && canAdd(s, 'right')"
              class="is-out"
              :class="{ 'is-lit': tookBy(s) === x, 'is-past': isPast(s) && tookBy(s) !== x, 'has-plus': x !== 'answered' && canAdd(s, 'right'), 'is-open': adding ? adding.id === s.id : selected === s.id && !part, 'is-pressed': adding?.id === s.id && adding.exit === x }"
              :style="{ top: `${rowAt(i)}px` }"
            >
              <button v-if="x !== 'answered' && canAdd(s, 'right')" type="button" class="plus" :aria-label="`Add a step after “${describe(s, props).title}”, ${ROW_LABEL[x]}`" title="Add a step after, or drag to connect" :aria-pressed="adding?.id === s.id && adding.exit === x" @click.stop="ask(s, 'right', x)" @keydown.enter.stop @keydown.space.stop><Icon name="plus" :size="12" /></button>
            </Handle>
          </template>
        </template>
        <template #node-reply="{ data: r }: { data: ReplyCard }">
          <div class="step relative" :class="{ 'is-off': trace && !replyOf(r) }">
            <span v-if="replyOf(r)?.state === 'sending'" class="run-ring" aria-hidden="true" />
            <div role="group" :data-step="r.id" :aria-label="`${REPLY_TITLE}. ${replyOf(r)?.text ?? (trace ? 'Not reached' : 'Within 24 hours')}`" class="card relative flex items-center gap-2.5 rounded-lg border bg-raised pr-3 pl-[11px] text-left" :class="replyOf(r) ? REPLY_LOOK[replyOf(r)!.state].card : 'at-rest'" :style="{ width: `${REPLY_SIZE.w}px`, height: `${REPLY_SIZE.h}px` }">
              <span class="grid size-8 shrink-0 place-items-center rounded-[8px] bg-hover text-fg"><Icon name="send" :size="18" /></span>
              <span class="min-w-0 flex-1">
                <span class="block truncate text-small font-medium text-fg">{{ REPLY_TITLE }}</span>
                <span class="tnum mt-0.5 block truncate text-cap" :class="replyOf(r) ? REPLY_LOOK[replyOf(r)!.state].text : 'text-fg-2'">{{ replyOf(r)?.text ?? "Within 24 hours" }}</span>
              </span>
            </div>
            <span v-if="replyOf(r) && ['sent', 'held', 'failed'].includes(replyOf(r)!.state)" class="mark" :class="{ sent: 'bg-ok', held: 'bg-warn', failed: 'bg-bad' }[replyOf(r)!.state as string]" aria-hidden="true"><Icon :name="replyOf(r)!.state === 'sent' ? 'check' : 'alert'" :size="12" /></span>
          </div>
          <Handle :id="OPPOSITE[r.side]" type="source" :position="SIDES[OPPOSITE[r.side]].position" :connectable="false" />
        </template>
        <template #edge-line="p">
          <BezierEdge v-bind="p" />
          <circle v-if="p.data.moving" r="4.5" class="fill-accent"><animateMotion :path="lineOf(p).path" dur="0.9s" repeatCount="indefinite" calcMode="spline" keyTimes="0;1" keySplines="0.3 0 0.3 1" /></circle>
          <EdgeLabelRenderer v-if="!preview && !adding && (pointed === p.id || pickedEdge === p.id)">
            <button type="button" class="tool nopan pointer-events-auto absolute z-10" :style="{ transform: lineOf(p).at }" aria-label="Remove this line" title="Remove this line" @mouseenter="pointAt(p.id)" @mouseleave="pointAt(null)" @click.stop="removeEdge(p.id)"><Icon name="trash" :size="14" /></button>
          </EdgeLabelRenderer>
        </template>
      </VueFlow>

      <div class="absolute bottom-3 left-4 flex h-8 items-center rounded-md border border-line-strong bg-raised text-cap text-fg-2">
        <button type="button" class="grid h-full w-8 place-items-center hover:text-fg" aria-label="Zoom out" @click="zoomOut()"><Icon name="minus" :size="13" /></button>
        <button type="button" class="tnum w-10 text-center hover:text-fg" aria-label="Reset the zoom" @click="zoomTo(1)">{{ Math.round(viewport.zoom * 100) }}%</button>
        <button type="button" class="grid h-full w-8 place-items-center hover:text-fg" aria-label="Zoom in" @click="zoomIn()"><Icon name="plus" :size="13" /></button>
        <button type="button" class="h-full border-l border-line-strong px-2.5 hover:text-fg" aria-label="Fit the whole workflow" @click="fit">Fit</button>
      </div>
      <p v-if="!preview" class="pointer-events-none absolute right-4 bottom-4 text-cap text-fg-3 max-xl:hidden">Click + to add · Drag it to connect</p>
    </div>
  </div>
</template>

<style>
.workflow {
  background-image: radial-gradient(circle, var(--color-line-strong) 1px, transparent 1.2px);
}
.workflow .vue-flow__handle {
  width: 9px;
  height: 9px;
  border: 1.5px solid var(--color-app);
  border-radius: 50%;
  background: var(--color-fg-3);
  transition: background-color 150ms;
}
/* Side lines meet every card at its title, so steps in a row are joined by a straight one. */
.workflow .vue-flow__handle-left,
.workflow .vue-flow__handle-right {
  top: 30px;
}
/* An Agent's points: a ring to come in by, a larger dot for each way out. Under it, a diamond for what it can use. */
.workflow .vue-flow__handle.is-in:not(.is-quiet) {
  width: 11px;
  height: 11px;
  border: 2px solid var(--color-fg-3);
  background: var(--color-app);
}
.workflow .vue-flow__handle.is-in.is-lit:not(.is-quiet) {
  border-color: var(--color-ok);
}
.workflow .vue-flow__handle.is-in.is-now:not(.is-quiet) {
  border-color: var(--color-accent);
}
.workflow .vue-flow__handle.is-out {
  width: 14px;
  height: 14px;
  border-width: 2px;
}
.workflow .vue-flow__handle.is-out.is-lit {
  background: var(--color-ok);
}
.workflow .vue-flow__handle.is-out.is-past {
  background: var(--color-line-strong);
}
/* The rows are close together, so their targets are too. */
.workflow .vue-flow__handle.is-out::after {
  inset: -7px;
}
/* A larger target than the dot itself. */
.workflow .vue-flow__handle::after {
  content: "";
  position: absolute;
  inset: -8px;
}
.workflow .vue-flow__handle.connecting {
  background: var(--color-accent);
}
.workflow .vue-flow__handle.is-quiet {
  background: transparent;
  border-color: transparent;
}
/* The + covers the dot while its step is pointed at, in focus or open. */
.workflow .plus {
  position: absolute;
  top: 50%;
  left: 50%;
  z-index: 1;
  display: grid;
  width: 20px;
  height: 20px;
  place-items: center;
  border: 1px solid var(--color-accent);
  border-radius: 50%;
  background: var(--color-raised);
  color: var(--color-accent);
  opacity: 0;
  transform: translate(-50%, -50%);
  transition:
    opacity 150ms,
    background-color 150ms;
}
/* Clear of the card's text. */
.workflow .vue-flow__handle-left .plus {
  left: calc(50% - 4px);
}
.workflow .vue-flow__handle-right .plus {
  left: calc(50% + 4px);
}
.workflow .plus svg {
  stroke-width: 2.2;
}
.workflow .vue-flow__node:hover:not(:has(.caps:hover)) .plus,
.workflow .vue-flow__node:focus-within:not(:has(.caps:focus-within)) .plus,
.workflow .is-open .plus {
  opacity: 1;
}
.workflow .plus:hover,
.workflow .is-pressed .plus {
  background: var(--color-accent);
  color: var(--color-accent-on);
}
.workflow .vue-flow__node.draggable {
  cursor: grab;
}
.workflow .vue-flow__node.dragging {
  cursor: grabbing;
}
.workflow .vue-flow__edge.is-faded {
  opacity: 0.45;
}
.workflow .step {
  transition: opacity 200ms;
}
.workflow .step.is-off {
  opacity: 0.45;
}
/* The top-left corner goes around the logo. Painted on the card itself, so its outline stays on top. */
.workflow .card.agent {
  border-radius: 28px 12px 12px;
  background: linear-gradient(var(--color-raised) 54px, var(--color-line) 54px 55px, var(--color-surface) 55px);
}
.workflow .card.at-rest {
  border-color: var(--card-edge);
}
.workflow .vue-flow__node.draggable .card.at-rest:hover {
  border-color: var(--color-fg-3);
}
/* A light runs around the step at work: the gradient stands still and the element turns, which costs the browser far
   less. Blue to violet is for AI only. */
.workflow .run-ring {
  position: absolute;
  inset: -4px;
  overflow: hidden;
  border-radius: 14px;
}
.workflow .run-ring.is-start {
  border-radius: 34px 14px 14px 34px;
}
.workflow .run-ring.is-agent {
  border-radius: 32px 16px 16px;
}
.workflow .run-ring::before {
  content: "";
  position: absolute;
  top: 50%;
  left: 50%;
  width: 360px;
  height: 360px;
  margin: -180px;
  background: conic-gradient(transparent 15%, var(--color-accent));
  animation: ring-turn 1.5s linear infinite;
}
.workflow .run-ring.is-ai::before {
  background: conic-gradient(transparent 15%, var(--color-ai-2) 60%, var(--color-ai-1));
}
.workflow .run-ring.is-waiting::before {
  opacity: 0.6;
  animation-duration: 4.5s;
}
@keyframes ring-turn {
  to {
    transform: rotate(1turn);
  }
}
.workflow .mark {
  position: absolute;
  right: -9px;
  bottom: -7px;
  display: grid;
  width: 20px;
  height: 20px;
  place-items: center;
  border-radius: 50%;
  outline: 2px solid var(--color-app);
  color: var(--color-accent-on);
  animation: mark-in 200ms var(--ease-out-expo);
}
.workflow .mark svg {
  stroke-width: 2.4;
}
@keyframes mark-in {
  from {
    transform: scale(0.4);
    opacity: 0;
  }
}
.workflow .tool {
  display: grid;
  width: 28px;
  height: 26px;
  place-items: center;
  border: 1px solid var(--color-line-strong);
  border-radius: 6px;
  background: var(--color-raised);
  color: var(--color-fg-2);
}
.workflow .tool:hover {
  border-color: var(--color-bad);
  color: var(--color-bad);
}
/* Its padding keeps the step pointed at on the way up to the button. */
.workflow .tools {
  position: absolute;
  right: 0;
  bottom: 100%;
  padding: 0 0 6px 20px;
  opacity: 0;
  pointer-events: none;
  transition: opacity 150ms;
}
.workflow .vue-flow__node:hover:not(:has(.caps:hover)) .tools,
.workflow .vue-flow__node:focus-within:not(:has(.caps:focus-within)) .tools,
.workflow .step.is-open .tools {
  opacity: 1;
  pointer-events: auto;
}
@media (prefers-reduced-motion: reduce) {
  .workflow .run-ring::before {
    background: var(--color-accent) !important;
    animation: none;
  }
  .workflow .mark,
  .workflow .vue-flow__edge.animated path {
    animation: none;
  }
}
</style>

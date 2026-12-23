<script setup lang="ts">
import "@vue-flow/core/dist/style.css";
import { BezierEdge, ConnectionMode, EdgeLabelRenderer, getBezierPath, Handle, MarkerType, Position, useVueFlow, VueFlow, type Connection, type Edge, type EdgeProps, type Node } from "@vue-flow/core";
import { computed, nextTick, ref, watch } from "vue";
import { addStep, CARD, exitFor, facing, MAX_STEPS, sidesOf, type Adding, type NewKind, type Side } from "../../lib/addStep";
import { canDelete, CAPABILITY, CAPABILITY_ICON, describe, EXIT_LABEL, exitsOf, KIND, newStep, sideExit, type Capability, type Exit, type Graph, type Problem, type Step } from "../../lib/automationApi";
import type { Trace } from "../../lib/runPlayer";
import Icon from "../Icon.vue";

/**
 * The workflow canvas (Figma 52), and the only file that knows Vue Flow: it draws the draft and turns clicks, drags
 * and keys back into changes to it. A step's four sides each carry a + (Figma 58): a click asks for a new step there, a
 * drag connects to another step. Cards are an icon and what the step does (Figma 59). Connectors are dashed, curved and moving, as the owner asked; they stand still for
 * people who prefer reduced motion.
 */
const graph = defineModel<Graph>({ required: true });
const selected = defineModel<string | null>("selected", { required: true });
/** The + that was clicked: the new step's place is drawn until one is chosen. */
const adding = defineModel<Adding | null>("adding", { default: null });
const props = defineProps<{ modelOf: (id: string) => string; problems: Problem[]; /** Only to look at: no adding, moving or connecting. */ preview?: boolean; /** With `preview`: a message on its way through (Figma 57). */ trace?: Trace | null }>();
const emit = defineEmits<{ remove: [id: string]; cut: [before: Graph, what: string] }>();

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
const { viewport, zoomIn, zoomOut, zoomTo, setViewport, connectionStartHandle, findNode, fitView } = useVueFlow(flowId);
const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

const troubled = computed(() => new Map(props.problems.filter((p) => p.nodeId).map((p) => [p.nodeId!, p.message])));
const heightOf = (id: string) => findNode(id)?.dimensions.height;
const NEW = "new-step";
/** The workflow as drawn: the draft, with room made for the step being added. */
const shown = computed(() => (adding.value && graph.value.nodes.length < MAX_STEPS ? addStep(graph.value, adding.value, { ...newStep("note", 0, 0), id: NEW }, heightOf) : graph.value));
const byId = computed(() => new Map(shown.value.nodes.map((n) => [n.id, n])));
const edgeId = (e: { from: string; exit: string }) => `${e.from}:${e.exit}`;
const nodes = computed<Node[]>(() => shown.value.nodes.map((s) => ({ id: s.id, type: "step", position: { x: s.x * WIDER, y: s.y }, data: s })));
/** The connectors the message went along, and the one it is coming in on. */
const ways = computed(() => {
  const t = props.trace;
  const between = (from?: string, to?: string | null) => graph.value.edges.filter((e) => e.from === from && e.to === to).slice(0, 1).map(edgeId);
  return { passed: new Set(t?.passed.flatMap((id, i) => between(id, t.passed[i + 1]))), moving: t ? between(t.passed.at(-1), t.current)[0] : undefined };
});
const passed = computed(() => new Set(props.trace?.passed));
/** The sides each connector runs between. Two ways out never share a line. */
const sides = computed(() => {
  const out = new Map<string, [Side, Side]>();
  for (const e of shown.value.edges) {
    const [from, to] = [byId.value.get(e.from), byId.value.get(e.to)];
    if (!from || !to) continue;
    const [a, b] = facing(from, to, heightOf);
    const shares = exitsOf(from).length > 1 && a === "bottom" && sideExit(from) === e.exit && shown.value.edges.some((o) => o.from === e.from && o.exit !== e.exit && facing(from, byId.value.get(o.to) ?? to, heightOf)[0] === "bottom");
    out.set(edgeId(e), shares ? ["right", "right"] : [a, b]);
  }
  return out;
});
const edges = computed<Edge[]>(() =>
  shown.value.edges.flatMap((e) => {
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
        label: EXIT_LABEL[e.exit] || undefined,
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
);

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
  const [from, to, side] = c.sourceHandle === "top" ? [c.target, c.source, "bottom" as const] : [c.source, c.target, c.sourceHandle as Side];
  const step = byId.value.get(from);
  return { from, to, exit: step ? exitFor(graph.value, step, side) : null };
}
const valid = (c: Connection) => {
  const { from, to, exit } = ends(c);
  return !!exit && from !== to && byId.value.get(to)?.kind !== "trigger" && !loops(from, to);
};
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
function ask(s: Step, side: Side) {
  pickedEdge.value = null;
  selected.value = null;
  adding.value = { id: s.id, side, exit: side === "top" ? null : exitFor(graph.value, s, side) };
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
  if (props.preview) return;
  if (id === NEW) return;
  pickedEdge.value = null;
  adding.value = null;
  selected.value = id;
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
  const focused = (document.activeElement as HTMLElement | null)?.dataset.step;
  const edge = graph.value.edges.find((x) => edgeId(x) === pickedEdge.value);
  const id = focused ?? selected.value;
  if (edge) removeEdge(edgeId(edge));
  else if (id && byId.value.has(id) && canDelete(byId.value.get(id)!, graph.value)) emit("remove", id);
  else return;
  e.preventDefault();
}
/** Low enough for Fit to show the longest workflow, MAX_STEPS in one column. */
const MIN_ZOOM = 0.05;
const fit = () => void fitView({ padding: 0.12, maxZoom: 1, duration: calm ? 0 : 200 });
/** Borders gain contrast as the workflow gets smaller. */
const edgeColor = computed(() => `color-mix(in srgb, var(--color-fg-3) ${Math.round(Math.min(1, Math.max(0, (1 - viewport.value.zoom) / 0.6)) * 100)}%, var(--color-line-strong))`);
/** Brings a step into view when the drawer or a message opens it. */
function reveal(id: string) {
  void nextTick(() => {
    const r = root.value?.querySelector(`[data-step="${id}"]`)?.getBoundingClientRect();
    const box = root.value?.getBoundingClientRect();
    if (!r || !box) return;
    // Only as far as it takes: the rest of the workflow stays where the person left it.
    const dx = Math.max(0, box.left + 24 - r.left) || Math.min(0, box.right - 24 - r.right);
    const dy = Math.max(0, box.top + 20 - r.top) || Math.min(0, box.bottom - 56 - r.bottom);
    if (dx || dy) void setViewport({ x: viewport.value.x + dx, y: viewport.value.y + dy, zoom: viewport.value.zoom }, { duration: calm ? 0 : 200 });
  });
}
watch(selected, (id) => id && setTimeout(() => reveal(id), 30)); // after the drawer has taken its room
watch(adding, (a) => a && setTimeout(() => reveal(NEW), 60)); // and once the new place is drawn

watch(graph, () => props.preview && void setViewport(START)); // another template starts from its top
watch(() => props.trace?.current, (id) => id && reveal(id)); // follows the message down a long workflow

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
  if (!state && selected.value === s.id) return "border-accent ring-1 ring-inset ring-accent";
  return !state && troubled.value.has(s.id) ? "border-warn/60" : "at-rest";
}
/** The smaller line: what the step is set to, or what is happening there. */
function under(s: Step) {
  const [t, state] = [props.trace, stateOf(s)];
  if (t && (state === "held" || state === "failed") && t.stopped!.reason) return { text: t.stopped!.reason[0]!.toUpperCase() + t.stopped!.reason.slice(1), tone: state === "held" ? "text-warn" : "text-bad" };
  if (t && state === "working" && t.line) return { text: t.line, tone: "text-accent" };
  if (t && state === "waiting") return { text: t.line || "Waiting for an answer", tone: "text-fg-2" };
  const note = t?.notes[s.id];
  if (state === "done" && s.kind === "agent" && note?.time) {
    const next = t!.passed[t!.passed.indexOf(s.id) + 1] ?? t!.current;
    const way = graph.value.edges.find((e) => e.from === s.id && e.to === next);
    return { text: `${way ? EXIT_LABEL[way.exit] : "Answered"} · ${note.time}`, tone: "text-fg-2" };
  }
  return { text: describe(s, props).sub, tone: "text-fg-2" };
}
/** What an agent may use. Those it did use light up once it has answered: it answers in one go, so not sooner. */
const chipsOf = (s: Step) => {
  if (s.kind !== "agent") return [];
  const used = props.trace?.notes[s.id]?.detail ?? "";
  return (Object.keys(CAPABILITY) as Capability[]).filter((c) => s.config.capabilities[c]).map((c) => ({ id: c, used: used.includes(CAPABILITY[c]) }));
};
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
  const may = chipsOf(s).map((c) => CAPABILITY[c.id]).join(", ");
  return [KIND[s.kind].label, d.title, d.sub, may && `May: ${may}`, state && SAID[state], troubled.value.get(s.id)].filter(Boolean).join(". ");
};
/** Sides a connector touches keep their dot when the + is away. */
const joined = computed(() => new Set(edges.value.flatMap((e) => [`${e.source}:${e.sourceHandle}`, `${e.target}:${e.targetHandle}`])));
const canAdd = (s: Step, side: Side) => !props.preview && s.id !== NEW && sidesOf(s).includes(side);
/** Puts the keyboard on a step. Vue Flow hides a card until it has measured it, so this waits, unless the person went elsewhere. */
function focus(id: string, tries = 40) {
  const card = root.value?.querySelector<HTMLElement>(`[data-step="${id}"]`);
  if (!card || document.activeElement !== document.body) return;
  card.focus({ preventScroll: true });
  if (document.activeElement !== card && tries) setTimeout(() => focus(id, tries - 1), 25);
}
defineExpose({ add, connect, reveal, focus: (id: string) => focus(id) });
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
        :default-viewport="START"
        :min-zoom="MIN_ZOOM"
        :max-zoom="1.6"
        :connection-mode="ConnectionMode.Loose"
        :connection-radius="36"
        :connection-line-options="{ style: { stroke: 'var(--color-accent)', strokeWidth: 1.5, strokeDasharray: 5 } }"
        :is-valid-connection="valid"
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
        @edge-click="!preview && ((pickedEdge = $event.edge.id), root?.querySelector<HTMLElement>('.vue-flow')?.focus())"
        @edge-mouse-enter="!preview && pointAt($event.edge.id)"
        @edge-mouse-leave="pointAt(null)"
        @pane-click="((pickedEdge = null), (selected = null), (adding = null))"
      >
        <template #node-step="{ data: s }: { data: Step }">
          <div v-if="s.id === NEW" :data-step="s.id" class="grid h-[60px] w-[232px] place-items-center rounded-lg border border-dashed border-accent bg-accent-soft text-small font-medium text-accent">New step</div>
          <div v-else class="step relative" :class="{ 'is-off': stateOf(s) === 'off', 'is-open': selected === s.id }">
            <span v-if="stateOf(s) === 'working' || stateOf(s) === 'waiting'" class="run-ring" :class="{ 'is-ai': s.kind === 'agent' || s.kind === 'collect', 'is-waiting': stateOf(s) === 'waiting', 'is-start': s.kind === 'trigger' }" aria-hidden="true" />
            <div
              :role="preview ? 'group' : 'button'"
              :tabindex="preview ? undefined : 0"
              :data-step="s.id"
              :aria-label="label(s)"
              :aria-pressed="preview ? undefined : selected === s.id"
              class="card relative min-h-[60px] w-[232px] rounded-lg border bg-raised py-[11px] pr-3 text-left transition-colors duration-150"
              :class="[look(s), s.kind === 'trigger' ? 'rounded-l-[30px] pl-[13px]' : 'pl-[11px]']"
              :title="troubled.get(s.id)"
              @keydown="onCardKey($event, s)"
            >
              <span class="flex items-start gap-2.5">
                <span class="mt-0.5 grid size-8 shrink-0 place-items-center" :class="[s.kind === 'trigger' ? 'rounded-full' : 'rounded-[8px]', s.kind === 'agent' ? 'bg-accent-soft text-accent' : 'bg-hover text-fg']"><Icon :name="KIND[s.kind].icon" :size="18" /></span>
                <span class="flex min-h-9 min-w-0 flex-1 flex-col justify-center">
                  <span class="line-clamp-2 text-small font-medium text-fg wrap-anywhere">{{ describe(s, props).title }}</span>
                  <span v-if="under(s).text" class="tnum mt-0.5 line-clamp-2 text-cap wrap-anywhere" :class="under(s).tone">{{ under(s).text }}</span>
                </span>
                <Icon v-if="troubled.has(s.id)" name="alert" :size="14" class="mt-0.5 shrink-0 text-warn" />
              </span>
              <span v-if="chipsOf(s).length" class="mt-2.5 flex gap-1">
                <span v-for="c in chipsOf(s)" :key="c.id" class="grid size-[26px] place-items-center rounded-md border" :class="c.used ? 'border-ok text-ok' : 'border-line bg-app text-fg-2'" :title="CAPABILITY[c.id]"><Icon :name="CAPABILITY_ICON[c.id]" :size="14" /></span>
              </span>
            </div>
            <span v-if="stateOf(s) === 'done' || stateOf(s) === 'held' || stateOf(s) === 'failed'" class="mark" :class="{ done: 'bg-ok', held: 'bg-warn', failed: 'bg-bad' }[stateOf(s) as string]" aria-hidden="true"><Icon :name="stateOf(s) === 'done' ? 'check' : 'alert'" :size="12" /></span>
            <span v-if="!preview && !adding && canDelete(s, graph)" class="tools"><button type="button" class="tool nodrag" :aria-label="`Delete “${describe(s, props).title}”`" title="Delete this step" @click.stop="emit('remove', s.id)" @keydown.stop><Icon name="trash" :size="14" /></button></span>
          </div>
          <Handle
            v-for="(d, side) in SIDES"
            :id="side"
            :key="side"
            type="source"
            :position="d.position"
            :connectable-start="canAdd(s, side)"
            :class="{ 'is-quiet': !joined.has(`${s.id}:${side}`) && !connectionStartHandle, 'has-plus': canAdd(s, side), 'is-open': adding ? adding.id === s.id : selected === s.id, 'is-pressed': adding?.id === s.id && adding.side === side }"
          >
            <button v-if="canAdd(s, side)" type="button" class="plus" :aria-label="`${d.label} “${describe(s, props).title}”`" :title="side === 'top' ? 'Add a step before, or drag to connect' : 'Add a step after, or drag to connect'" :aria-pressed="adding?.id === s.id && adding.side === side" @click.stop="ask(s, side)" @keydown.enter.stop @keydown.space.stop>
              <Icon name="plus" :size="12" />
            </button>
          </Handle>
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
.workflow .vue-flow__node:hover .plus,
.workflow .vue-flow__node:focus-within .plus,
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
.workflow .vue-flow__node:hover .tools,
.workflow .vue-flow__node:focus-within .tools,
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

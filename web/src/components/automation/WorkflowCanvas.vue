<script setup lang="ts">
import "@vue-flow/core/dist/style.css";
import { BezierEdge, ConnectionMode, getBezierPath, Handle, MarkerType, Position, useVueFlow, VueFlow, type Connection, type Edge, type EdgeProps, type Node } from "@vue-flow/core";
import { computed, nextTick, ref, watch } from "vue";
import { canDelete, describe, EXIT_LABEL, exitsOf, KIND, newStep, sideExit, type Exit, type Graph, type NodeKind, type Problem, type Step } from "../../lib/automationApi";
import type { Trace } from "../../lib/runPlayer";
import Icon from "../Icon.vue";

/**
 * The workflow canvas (Figma 52), and the only file that knows Vue Flow: it draws the draft and turns drags, drops and
 * keys back into changes to it. Connectors are dashed, curved and moving, as the owner asked; they stand still for
 * people who prefer reduced motion.
 */
const graph = defineModel<Graph>({ required: true });
const selected = defineModel<string | null>("selected", { required: true });
const props = defineProps<{ pageName: string; modelOf: (id: string) => string; problems: Problem[]; /** Only to look at: no adding, moving or connecting. */ preview?: boolean; /** With `preview`: a message on its way through (Figma 57). */ trace?: Trace | null }>();
const emit = defineEmits<{ remove: [id: string]; templates: [] }>();

const STEPS = (Object.keys(KIND) as NodeKind[]).filter((k): k is Exclude<NodeKind, "trigger"> => k !== "trigger");
const WIDTH = 190;
const root = ref<HTMLElement | null>(null);
const pickedEdge = ref<string | null>(null);
const flowId = props.preview ? "workflow-preview" : "workflow";
const START = { x: 28, y: 24, zoom: 1 };
const { viewport, zoomIn, zoomOut, zoomTo, screenToFlowCoordinate, setViewport, connectionStartHandle } = useVueFlow(flowId);
const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

const troubled = computed(() => new Map(props.problems.filter((p) => p.nodeId).map((p) => [p.nodeId!, p.message])));
const byId = computed(() => new Map(graph.value.nodes.map((n) => [n.id, n])));
const edgeId = (e: { from: string; exit: string }) => `${e.from}:${e.exit}`;
const nodes = computed<Node[]>(() => graph.value.nodes.map((s) => ({ id: s.id, type: "step", position: { x: s.x, y: s.y }, data: s })));
/** The connectors the message went along, and the one it is coming in on. */
const ways = computed(() => {
  const t = props.trace;
  const between = (from?: string, to?: string | null) => graph.value.edges.filter((e) => e.from === from && e.to === to).slice(0, 1).map(edgeId);
  return { passed: new Set(t?.passed.flatMap((id, i) => between(id, t.passed[i + 1]))), moving: t ? between(t.passed.at(-1), t.current)[0] : undefined };
});
const passed = computed(() => new Set(props.trace?.passed));
const edges = computed<Edge[]>(() =>
  graph.value.edges.flatMap((e) => {
    const [from, to] = [byId.value.get(e.from), byId.value.get(e.to)];
    if (!from || !to) return [];
    const picked = pickedEdge.value === edgeId(e);
    const way = ways.value.moving === edgeId(e) ? "moving" : ways.value.passed.has(edgeId(e)) ? "passed" : null;
    const lit = picked || way === "moving" ? "var(--color-accent)" : way ? "var(--color-ok)" : null;
    const color = lit ?? "var(--color-fg-3)";
    return [
      {
        id: edgeId(e),
        source: e.from,
        sourceHandle: e.exit,
        target: e.to,
        targetHandle: sideExit(from) === e.exit && to.x > from.x + WIDTH ? "left" : "top",
        type: way === "moving" && !calm ? "moving" : "default",
        class: props.trace && !way ? "is-faded" : "",
        animated: !calm && (!props.trace || way === "moving"),
        label: EXIT_LABEL[e.exit] || undefined,
        labelStyle: { fill: lit ?? "var(--color-fg-2)", fontSize: "12px" },
        labelBgStyle: { fill: "var(--color-app)" },
        labelBgPadding: [5, 2] as [number, number],
        style: { stroke: color, strokeWidth: 1.5, strokeDasharray: 5 },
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
const isSource = (h?: string | null) => !!h && h !== "top" && h !== "left";
const valid = (c: Connection) => isSource(c.sourceHandle) && !isSource(c.targetHandle) && byId.value.get(c.target)?.kind !== "trigger" && !loops(c.source, c.target);
function connect(from: string, exit: Exit, to: string | null) {
  const rest = graph.value.edges.filter((e) => !(e.from === from && e.exit === exit));
  graph.value = { ...graph.value, edges: to && !loops(from, to) ? [...rest, { from, exit, to }] : rest };
}
const onConnect = (c: Connection) => valid(c) && connect(c.source, c.sourceHandle as Exit, c.target);

const place = (id: string, x: number, y: number) => (graph.value = { ...graph.value, nodes: graph.value.nodes.map((n) => (n.id === id ? { ...n, x: Math.round(x), y: Math.round(y) } : n)) });
function add(kind: Exclude<NodeKind, "trigger">, at?: { x: number; y: number }) {
  if (graph.value.nodes.length >= 60) return;
  const last = byId.value.get(selected.value ?? "");
  let p = at;
  if (!p) {
    // A click puts it under the open step, or in the middle of what is in view, clear of other steps.
    const r = root.value!.getBoundingClientRect();
    p = last ? { x: last.x, y: last.y + 140 } : screenToFlowCoordinate({ x: r.left + r.width / 2 - WIDTH / 2, y: r.top + r.height / 3 });
    while (graph.value.nodes.some((n) => Math.abs(n.x - p!.x) < WIDTH && Math.abs(n.y - p!.y) < 90)) p = { x: p.x, y: p.y + 100 };
  }
  const step = newStep(kind, p.x, p.y);
  graph.value = { ...graph.value, nodes: [...graph.value.nodes, step] };
  selected.value = step.id;
  if (!at) reveal(step.id);
}
const DRAG = "application/x-automation-step";
function onDragStart(e: DragEvent, kind: string) {
  e.dataTransfer!.setData(DRAG, kind);
  e.dataTransfer!.effectAllowed = "copy";
}
function onDrop(e: DragEvent) {
  if (props.preview) return;
  const kind = STEPS.find((k) => k === e.dataTransfer?.getData(DRAG));
  if (!kind) return;
  const p = screenToFlowCoordinate({ x: e.clientX, y: e.clientY });
  add(kind, { x: p.x - WIDTH / 2, y: p.y - 28 });
}

function open(id: string) {
  if (props.preview) return;
  pickedEdge.value = null;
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
  }
  if (e.key !== "Delete" && e.key !== "Backspace") return;
  const focused = (document.activeElement as HTMLElement | null)?.dataset.step;
  const edge = graph.value.edges.find((x) => edgeId(x) === pickedEdge.value);
  const id = focused ?? selected.value;
  if (edge) connect(edge.from, edge.exit, null);
  else if (id && byId.value.has(id) && canDelete(byId.value.get(id)!, graph.value)) emit("remove", id);
  else return;
  pickedEdge.value = null;
  e.preventDefault();
}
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

watch(graph, () => props.preview && void setViewport(START)); // another template starts from its top
watch(() => props.trace?.current, (id) => id && reveal(id)); // follows the message down a long workflow

/** A card's look while a message goes through. */
function look(s: Step) {
  const t = props.trace!;
  if (t.stopped?.id === s.id) return t.stopped.tone === "bad" ? "border-bad" : "border-warn";
  if (t.current === s.id) return "is-current border-accent ring-1 ring-accent";
  return passed.value.has(s.id) ? "border-ok" : "border-line-strong opacity-45";
}
const pathOf = (p: EdgeProps) => getBezierPath(p)[0];

const label = (s: Step) => {
  const d = describe(s, props);
  const t = props.trace;
  const where = t && (t.current === s.id ? "The message is here" : passed.value.has(s.id) ? "Passed" : "Not reached");
  return [KIND[s.kind].label, d.title, d.sub, where, troubled.value.get(s.id)].filter(Boolean).join(". ");
};
const entered = (id: string, side: "top" | "left") => edges.value.some((e) => e.target === id && e.targetHandle === side);
/** Puts the keyboard on a step. Vue Flow hides a card until it has measured it, so this waits, unless the person went elsewhere. */
function focus(id: string, tries = 40) {
  const card = root.value?.querySelector<HTMLElement>(`[data-step="${id}"]`);
  if (!card || document.activeElement !== document.body) return;
  card.focus({ preventScroll: true });
  if (document.activeElement !== card && tries) setTimeout(() => focus(id, tries - 1), 25);
}
defineExpose({ connect, reveal, focus: (id: string) => focus(id) });
</script>

<template>
  <div class="flex min-w-0 flex-1">
    <div v-if="!preview" class="w-[158px] shrink-0 border-r border-line px-2 py-3.5">
      <p class="px-2 pb-1.5 text-cap text-fg-3">Drag a step in</p>
      <button
        v-for="k in STEPS"
        :key="k"
        type="button"
        draggable="true"
        class="flex h-[34px] w-full cursor-grab items-center gap-2 rounded-md px-2 text-left text-small text-fg hover:bg-raised active:cursor-grabbing"
        :aria-label="`Add ${KIND[k].label}`"
        @dragstart="onDragStart($event, k)"
        @click="add(k)"
      >
        <Icon :name="KIND[k].icon" :size="14" :class="k === 'agent' ? 'text-accent' : 'text-fg-2'" />{{ KIND[k].label }}
      </button>
      <div class="my-1.5 border-t border-line" />
      <button type="button" class="flex h-[34px] w-full items-center gap-2 rounded-md px-2 text-left text-small text-fg hover:bg-raised" @click="emit('templates')"><Icon name="list" :size="14" class="text-fg-2" />Templates</button>
    </div>

    <div
      ref="root"
      class="workflow relative min-w-0 flex-1 overflow-hidden"
      :style="{ backgroundSize: `${20 * viewport.zoom}px ${20 * viewport.zoom}px`, backgroundPosition: `${viewport.x}px ${viewport.y}px` }"
      @dragover.prevent
      @drop.prevent="onDrop"
      @keydown="onKey"
    >
      <VueFlow
        :id="flowId"
        :nodes="nodes"
        :edges="edges"
        :default-viewport="START"
        :min-zoom="0.4"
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
        :nodes-draggable="!preview"
        :node-drag-threshold="3"
        pan-on-scroll
        :zoom-on-double-click="false"
        @connect="onConnect"
        @node-click="open($event.node.id)"
        @node-drag-stop="place($event.node.id, $event.node.position.x, $event.node.position.y)"
        @edge-click="!preview && ((pickedEdge = $event.edge.id), root?.querySelector<HTMLElement>('.vue-flow')?.focus())"
        @pane-click="((pickedEdge = null), (selected = null))"
      >
        <template #node-step="{ data: s }: { data: Step }">
          <div
            :role="preview ? 'group' : 'button'"
            :tabindex="preview ? undefined : 0"
            :data-step="s.id"
            :aria-label="label(s)"
            :aria-pressed="preview ? undefined : selected === s.id"
            class="w-[190px] rounded-lg border bg-raised px-3 py-2.5 text-left transition-colors duration-150"
            :class="trace ? look(s) : selected === s.id ? 'border-accent ring-1 ring-accent' : troubled.has(s.id) ? 'border-warn/60' : preview ? 'border-line-strong' : 'border-line-strong hover:border-fg-3'"
            :title="troubled.get(s.id)"
            @keydown="onCardKey($event, s)"
          >
            <span class="flex items-center gap-1.5 text-cap" :class="s.kind === 'agent' ? 'text-accent' : 'text-fg-2'">
              <Icon :name="KIND[s.kind].icon" :size="14" />{{ KIND[s.kind].label }}<Icon v-if="troubled.has(s.id)" name="alert" :size="13" class="ml-auto text-warn" />
              <Icon v-if="trace && passed.has(s.id)" :name="trace.stopped?.id === s.id ? 'alert' : 'check'" :size="14" class="ml-auto" :class="trace.stopped?.id !== s.id ? 'text-ok' : trace.stopped.tone === 'bad' ? 'text-bad' : 'text-warn'" />
            </span>
            <span class="mt-1 line-clamp-3 text-small leading-snug font-medium text-fg wrap-anywhere">{{ describe(s, props).title }}</span>
            <span v-if="trace?.current === s.id && trace.line" class="tnum mt-0.5 block text-cap leading-snug text-accent">{{ trace.line }}</span>
            <span v-else-if="describe(s, props).sub" class="mt-0.5 block text-cap leading-snug text-fg-2 wrap-anywhere">{{ describe(s, props).sub }}</span>
          </div>
          <template v-if="s.kind !== 'trigger'">
            <Handle v-for="side in ['top', 'left'] as const" :id="side" :key="side" type="target" :position="side === 'top' ? Position.Top : Position.Left" :class="{ 'is-quiet': !entered(s.id, side) && !connectionStartHandle }" />
          </template>
          <Handle v-for="x in exitsOf(s)" :id="x" :key="x" type="source" :position="sideExit(s) === x ? Position.Right : Position.Bottom" :title="EXIT_LABEL[x] ? `${EXIT_LABEL[x]}: drag to a step` : 'Drag to a step'" />
        </template>
        <template #edge-moving="p">
          <BezierEdge v-bind="p" />
          <circle r="4.5" class="fill-accent"><animateMotion :path="pathOf(p)" dur="0.9s" repeatCount="indefinite" calcMode="spline" keyTimes="0;1" keySplines="0.3 0 0.3 1" /></circle>
        </template>
      </VueFlow>

      <div class="absolute bottom-3 left-4 flex h-8 items-center rounded-md border border-line-strong bg-raised text-cap text-fg-2">
        <button type="button" class="grid h-full w-8 place-items-center hover:text-fg" aria-label="Zoom out" @click="zoomOut()"><Icon name="minus" :size="13" /></button>
        <button type="button" class="tnum w-10 text-center hover:text-fg" aria-label="Reset the zoom" @click="zoomTo(1)">{{ Math.round(viewport.zoom * 100) }}%</button>
        <button type="button" class="grid h-full w-8 place-items-center hover:text-fg" aria-label="Zoom in" @click="zoomIn()"><Icon name="plus" :size="13" /></button>
      </div>
      <p v-if="!preview" class="pointer-events-none absolute right-4 bottom-4 text-cap text-fg-3 max-xl:hidden">Drag from a dot to connect · Delete removes a step</p>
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
/* A larger target than the dot itself. */
.workflow .vue-flow__handle::after {
  content: "";
  position: absolute;
  inset: -8px;
}
.workflow .vue-flow__handle:hover,
.workflow .vue-flow__handle.connecting {
  background: var(--color-accent);
}
.workflow .vue-flow__handle.is-quiet {
  opacity: 0;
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
/* The step the message is on breathes for as long as it is there. */
.workflow .is-current {
  box-shadow: 0 0 14px 1px color-mix(in srgb, var(--color-accent) 45%, transparent);
  animation: step-pulse 1.4s ease-in-out infinite alternate;
}
@keyframes step-pulse {
  from {
    box-shadow: 0 0 6px 0 color-mix(in srgb, var(--color-accent) 25%, transparent);
  }
}
@media (prefers-reduced-motion: reduce) {
  .workflow .is-current {
    animation: none;
  }
  .workflow .vue-flow__edge.animated path {
    animation: none;
  }
}
</style>

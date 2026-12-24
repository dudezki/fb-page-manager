<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from "vue";
import { onBeforeRouteLeave, onBeforeRouteUpdate, useRoute, useRouter, type RouteLocationNormalized } from "vue-router";
import Avatar from "../components/Avatar.vue";
import Dropdown from "../components/Dropdown.vue";
import Icon from "../components/Icon.vue";
import Modal from "../components/Modal.vue";
import SkeletonRegion from "../components/SkeletonRegion.vue";
import WorkflowCanvas from "../components/automation/asyncCanvas";
import AddStepDrawer from "../components/automation/AddStepDrawer.vue";
import ActivityTable from "../components/automation/ActivityTable.vue";
import ConfirmDialog from "../components/automation/ConfirmDialog.vue";
import LimitsDrawer from "../components/automation/LimitsDrawer.vue";
import PastRun from "../components/automation/PastRun.vue";
import PlaygroundDialog from "../components/automation/PlaygroundDialog.vue";
import CapabilityDrawer from "../components/automation/CapabilityDrawer.vue";
import StateNote from "../components/automation/StateNote.vue";
import StepDrawer from "../components/automation/StepDrawer.vue";
import TemplatePicker from "../components/automation/TemplatePicker.vue";
import WatchLive from "../components/automation/WatchLive.vue";
import { useSkeleton } from "../composables/useSkeleton";
import { automationApi, CAPABILITIES, CAPABILITY, canDelete, clockOrDay, describe, makerOf, modelName, shortDay, type AutomationDetail, type Capability, type Graph, type Mode, type Part } from "../lib/automationApi";
import { makeRoom, removeStep, type Adding, type NewKind } from "../lib/addStep";
import { useAppStore } from "../stores/app";
import EmptyState from "../components/EmptyState.vue";

/**
 * One Page's automation (Figma 52 and 53): its workflow on a canvas and its activity log. Edits go to the draft, which
 * saves itself; customers keep the deployed version until Deploy. The canvas needs 1024px; below it, Activity and Pause.
 */
const props = defineProps<{ pageId: string; /** One message's run, opened from Activity. */ runId?: string }>();
const store = useAppStore();
const route = useRoute();
const router = useRouter();
const tab = computed(() => (route.name === "automation-page" ? "workflow" : "activity"));

const wideQuery = window.matchMedia("(min-width: 1024px)");
const wide = ref(wideQuery.matches);
const onWide = (e: MediaQueryListEvent) => (wide.value = e.matches);
wideQuery.addEventListener("change", onWide);

const detail = ref<AutomationDetail | null>(null);
const failed = ref<string | null>(null);
const problem = ref<string | null>(null);
const busy = ref(false);
const skeleton = useSkeleton(() => store.isOwner && !detail.value && !failed.value);

// ---- The draft -------------------------------------------------------------------------------
const graph = ref<Graph | null>(null);
const selected = ref<string | null>(null);
/** The capability open for the selected Agent, or the list to add one from. */
const part = ref<Part | null>(null);
/** The + that was clicked, while its step is being chosen. */
const adding = ref<Adding | null>(null);
const canvas = ref<{ heightOf: (id: string) => number | undefined; add: (kind: NewKind) => void; connect: (from: string, exit: never, to: string | null) => void; reveal: (id: string) => void; focus: (id: string, part?: Part | null) => void } | null>(null);
const undo = ref<{ graph: string; what: string } | null>(null);
const saveFailed = ref<string | null>(null);
let saved = ""; // what the server has
let timer: ReturnType<typeof setTimeout> | undefined;
let saving: Promise<void> | null = null;
const pending = () => !!graph.value && JSON.stringify(graph.value) !== saved;

function take(d: AutomationDetail) {
  detail.value = d;
  graph.value = d.draft && makeRoom(d.draft);
  saved = JSON.stringify(graph.value);
  saveFailed.value = undo.value = null;
  if (!d.draft?.nodes.some((n) => n.id === selected.value)) selected.value = null;
  if (!d.draft?.nodes.some((n) => n.id === adding.value?.id)) adding.value = null;
}
async function load() {
  if (!store.isOwner) return;
  failed.value = null;
  const id = props.pageId;
  try {
    const d = await automationApi.get(id);
    if (id === props.pageId) take(d);
  } catch (e) {
    if (id === props.pageId) failed.value = e instanceof Error ? e.message : String(e);
  }
}
/** Sends the draft as it is now, one request at a time. Rejects when it can't. */
function save(): Promise<void> {
  clearTimeout(timer);
  if (saving) return saving.then(save);
  if (!pending()) return Promise.resolve();
  const id = detail.value!.page.id;
  const sent = JSON.stringify(graph.value);
  saving = automationApi
    .saveDraft(id, JSON.parse(sent) as Graph)
    .then((r) => {
      if (detail.value?.page.id !== id) return;
      saved = sent;
      saveFailed.value = null;
      Object.assign(detail.value, r);
    })
    .catch((e: unknown) => {
      saveFailed.value = e instanceof Error ? e.message : String(e);
      throw e;
    })
    .finally(() => (saving = null));
  return saving;
}
/** Saves until the server has the latest, edits made during a save included. Rejects when it can't. */
async function flush() {
  do await save();
  while (pending());
}
const saveSoon = () => void save().catch(() => {}); // shown in the status bar
watch(
  graph,
  () => {
    if (!pending()) return;
    clearTimeout(timer);
    timer = setTimeout(saveSoon, 700);
  },
  { deep: true },
);
watch(
  () => props.pageId,
  () => {
    clearTimeout(timer); // the route guard saved what there was
    detail.value = graph.value = null;
    selected.value = adding.value = undo.value = template.value = null;
    picking.value = watching.value = false;
    void load();
  },
);
void load();
/** Saves before the person goes elsewhere, and asks when that fails. The two tabs share this screen, so nothing is lost between them. */
async function settle(to: RouteLocationNormalized) {
  if (to.params.pageId === props.pageId && ["automation-page", "automation-activity", "automation-run"].includes(String(to.name))) return true;
  try {
    await flush();
    return true;
  } catch {
    return window.confirm(`Your last changes to ${detail.value?.page.name ?? "this Page"}’s workflow couldn’t be saved. Leave without them?`);
  }
}
onBeforeRouteLeave(settle);
onBeforeRouteUpdate(settle);
// The Page picked in the sidebar and the one shown here are always the same.
watch(() => props.pageId, (id) => store.selectPage(id), { immediate: true });
watch(
  () => store.selectedPage?.id,
  async (id) => {
    if (!id || id === props.pageId) return;
    // Not left after all: its last changes couldn't be saved.
    if (await router.push({ name: tab.value === "workflow" ? "automation-page" : "automation-activity", params: { pageId: id } })) store.selectPage(props.pageId);
  },
);
const leaving = (e: BeforeUnloadEvent) => pending() && e.preventDefault();
window.addEventListener("beforeunload", leaving);
onBeforeUnmount(() => {
  clearTimeout(timer);
  if (pending() && !saveFailed.value) saveSoon(); // edited while the next screen was loading
  window.removeEventListener("beforeunload", leaving);
  wideQuery.removeEventListener("change", onWide);
});

// ---- Watching (Figma 57) ---------------------------------------------------------------------
const watching = ref(false);
const onLive = computed(() => watching.value && tab.value === "workflow" && wide.value && !!live.value);
function toggleWatch() {
  saveSoon();
  selected.value = adding.value = null;
  watching.value = !watching.value;
}
const past = ref<InstanceType<typeof PastRun> | null>(null);
const onRun = computed(() => !!props.runId);

// ---- Templates (Figma 56) --------------------------------------------------------------------
const picking = ref(false); // asked for from the builder; a Page with no workflow starts here
const template = ref<string | null>(null);
const choosing = computed(() => tab.value === "workflow" && wide.value && (picking.value || (!graph.value && !!detail.value?.receives)));
function openTemplates() {
  saveSoon(); // so the count of changes is right, and Cancel loses nothing
  selected.value = adding.value = template.value = null;
  picking.value = true;
}
const useTemplate = async () => {
  const replace = !!graph.value;
  const ok = await act(async () => {
    clearTimeout(timer);
    await saving?.catch(() => {}); // a save on its way would land on top of the template
    return automationApi.start(props.pageId, template.value!, replace);
  });
  if (ok) picking.value = false;
};

const step = computed(() => graph.value?.nodes.find((n) => n.id === selected.value) ?? null);
const modelOf = (id: string) => (id ? modelName(id) : (detail.value?.ai.name ?? ""));
const makerFor = (id: string) => makerOf(id || (detail.value?.ai.model ?? ""));
function remove(id: string) {
  const g = graph.value!;
  const s = g.nodes.find((n) => n.id === id)!;
  const before = g.edges.find((e) => e.to === id)?.from ?? g.nodes.find((n) => n.kind === "trigger")!.id;
  const after = removeStep(g, id, canvas.value?.heightOf);
  undo.value = { graph: JSON.stringify(g), what: `“${describe(s, { modelOf }).title}”${after.nodes.length < g.nodes.length - 1 ? " and its Hand over" : ""}` };
  graph.value = after;
  if (selected.value === id) selected.value = null;
  adding.value = null;
  void nextTick(() => canvas.value?.focus(before));
}
/** A line was removed on the canvas; the draft from before it can come back. */
const cut = (before: Graph, what: string) => (undo.value = { graph: JSON.stringify(before), what });
/** Closes the drawer and puts the keyboard back on its step. */
function closeStep() {
  const [id, at] = [selected.value!, part.value];
  selected.value = null;
  void nextTick(() => canvas.value?.focus(id, at));
}
const setCapability = (g: Graph, id: string, c: Capability, on: boolean): Graph => ({
  // A way out it no longer has can't lead anywhere.
  edges: on || c !== "quote" ? g.edges : g.edges.filter((e) => !(e.from === id && e.exit === "quote_ready")),
  nodes: g.nodes.map((n) => (n.id === id && n.kind === "agent" ? { ...n, config: { ...n.config, capabilities: { ...n.config.capabilities, [c]: on } } } : n)),
});
/** Attached as soon as it is clicked. The list stays while there is more to add; quote details open, to be filled in. */
function attach(c: Capability) {
  const id = selected.value!;
  graph.value = makeRoom(setCapability(graph.value!, id, c, true)); // quote details add a row to its card
  const s = step.value;
  if (c === "quote") part.value = c;
  else if (s?.kind === "agent" && CAPABILITIES.every((x) => s.config.capabilities[x])) {
    part.value = c;
    closeStep();
  }
}
function detach(id: string, c: Capability) {
  undo.value = { graph: JSON.stringify(graph.value), what: `“${CAPABILITY[c].name}”` };
  graph.value = setCapability(graph.value!, id, c, false);
  if (part.value) selected.value = null;
  adding.value = null;
  void nextTick(() => canvas.value?.focus(id, "add"));
}
/** Nothing was added: the keyboard goes back to the step whose + was clicked. */
function closeAdding() {
  const id = adding.value!.id;
  adding.value = null;
  void nextTick(() => canvas.value?.focus(id));
}
function restore() {
  adding.value = null;
  graph.value = JSON.parse(undo.value!.graph) as Graph;
  undo.value = null;
}
watch(selected, (id) => (id ? (undo.value = adding.value = null) : (part.value = null)));
/** The offer gives the status bar back after a while. */
watch(undo, (u, _, done) => {
  const t = u && setTimeout(() => (undo.value = null), 10_000);
  done(() => t && clearTimeout(t));
});

// ---- Actions ---------------------------------------------------------------------------------
async function act(work: () => Promise<AutomationDetail | void>) {
  if (busy.value) return false;
  busy.value = true;
  problem.value = null;
  try {
    const d = await work();
    if (d) take(d);
    return true;
  } catch (e) {
    problem.value = e instanceof Error ? e.message : String(e);
    return false;
  } finally {
    busy.value = false;
  }
}
const MODES: { value: Mode; label: string }[] = [
  { value: "off", label: "Off" },
  { value: "test", label: "Test" },
  { value: "on", label: "On" },
];
const NO_SENDING = "On is locked until a message from someone with no role on the Meta app has been tested. In Test the assistant writes its replies as drafts.";
const blocked = (m: Mode) => m === "on" && !detail.value!.canSend;
/** Changes only the mode: edits not saved yet stay on the canvas. */
function setMode(m: Mode) {
  if (blocked(m)) return void (problem.value = NO_SENDING);
  if (m === detail.value!.mode) return;
  if (m === "on") return void ((problem.value = null), (dialog.value = "on"));
  void act(() => switchTo(m));
}
async function switchTo(m: Mode) {
  const d = await automationApi.setMode(props.pageId, m);
  Object.assign(detail.value!, { mode: d.mode, paused: d.paused });
}
const turnOn = async () => (await act(() => switchTo("on"))) && close();
const setPaused = (on: boolean) =>
  act(async () => {
    Object.assign(detail.value!, await (on ? automationApi.pause(props.pageId) : automationApi.resume(props.pageId)));
  });

const dialog = ref<"deploy" | "discard" | "rollback" | "limits" | "playground" | "on" | null>(null);
const close = () => {
  dialog.value = null;
  problem.value = null;
};
const live = computed(() => detail.value?.versions.find((v) => v.live) ?? null);
const older = computed(() => (detail.value?.versions ?? []).filter((v) => !v.live));
const version = ref("");
const versionOptions = computed(() => older.value.map((v) => ({ value: v.id, label: clockOrDay(v.deployedAt) })));
const problems = computed(() => detail.value?.problems ?? []);
const canDeploy = computed(() => !!graph.value && (!live.value || !!detail.value?.changes));

async function askDeploy() {
  problem.value = null;
  try {
    await flush();
  } catch {
    return; // the status bar says the draft isn't saved
  }
  const p = problems.value[0];
  if (!p) dialog.value = "deploy";
  else if (p.nodeId) show(p.nodeId);
}
function show(id: string) {
  const s = graph.value?.nodes.find((n) => n.id === id);
  selected.value = id;
  part.value = s?.kind === "agent" && s.config.capabilities.quote && !s.config.details.length ? "quote" : null; // what its problem is about
  canvas.value?.reveal(id);
}
function openRollback() {
  version.value = older.value[0]!.id;
  dialog.value = "rollback";
}
const discard = async () => {
  clearTimeout(timer); // a save still waiting, or on its way, would bring the draft back
  await saving?.catch(() => {});
  return automationApi.discardDraft(props.pageId);
};
const confirm = async (work: () => Promise<AutomationDetail>) => (await act(work)) && close();
const deployText = computed(() => {
  const d = detail.value!;
  const first = live.value ? `It replaces the version ${d.page.name}’s customers get now (deployed ${shortDay(live.value.deployedAt)}).` : "";
  const then = d.paused
    ? "The assistant is paused, so nothing runs until someone resumes it."
    : { on: "The Page is On, so it starts replying with the next new message.", test: "The Page is in Test, so nothing is sent: its replies land as drafts in the Inbox.", off: "The Page is Off, so nothing runs until you switch it to Test." }[d.mode];
  return [first, then].filter(Boolean).join(" ");
});
const pausedText = computed(() => {
  const p = detail.value?.paused;
  if (!p) return "";
  return `${p.by ? `Paused by ${p.by.split(/\s+/)[0]} at ${clockOrDay(p.at)}` : `Paused itself at ${clockOrDay(p.at)}: ${p.reason ?? "a limit was reached"}`}. New messages wait for a person.`;
});
</script>

<template>
  <div class="-mx-4 -mt-4 flex min-w-0 flex-col md:-mx-6 md:-my-6 md:h-dvh lg:-mx-8">
    <StateNote v-if="!store.isOwner" text="Only the owner sets up automation."><RouterLink to="/inbox" class="btn btn-secondary">Back to Inbox</RouterLink></StateNote>
    <StateNote v-else-if="failed" :text="`Couldn’t load automation. ${failed}`" bad><button type="button" class="btn btn-secondary" @click="load">Try again</button></StateNote>
    <SkeletonRegion v-else-if="skeleton" label="Loading the workflow…">
      <div class="flex h-[76px] items-center gap-3 px-4 md:px-6"><span class="bone size-8 rounded-full" /><span class="bone h-6 w-48" /></div>
      <div class="h-[25px] border-b border-line" />
      <div class="space-y-4 px-4 py-6 md:px-6"><span class="bone block h-[60px] w-[232px] rounded-lg" /><span class="bone block h-[60px] w-[232px] rounded-lg" /><span class="bone block h-[60px] w-[232px] rounded-lg" /></div>
    </SkeletonRegion>

    <template v-else-if="detail">
      <header class="fade-in border-b border-line px-4 pt-4 md:px-6 md:pt-5">
        <div class="flex flex-wrap items-center gap-3">
          <Avatar :name="detail.page.name" :src="detail.page.pictureUrl" :size="32" />
          <h1 class="min-w-0 flex-1 truncate text-page font-semibold">{{ detail.page.name }}</h1>
          <div v-if="live && detail.receives && !choosing && !onRun" role="radiogroup" aria-label="Assistant" class="flex rounded-md border border-line-strong max-lg:hidden">
            <button
              v-for="m in MODES"
              :key="m.value"
              type="button"
              role="radio"
              :aria-checked="detail.mode === m.value"
              :disabled="busy"
              :aria-disabled="blocked(m.value) || undefined"
              :title="blocked(m.value) ? NO_SENDING : undefined"
              class="h-8 border-line-strong px-3.5 text-small font-medium outline-offset-[-2px] first:rounded-l-[5px] last:rounded-r-[5px] not-first:border-l"
              :class="detail.mode === m.value ? 'bg-accent-soft text-accent' : blocked(m.value) ? 'cursor-not-allowed text-fg-3' : 'text-fg-2 hover:bg-hover hover:text-fg'"
              @click="setMode(m.value)"
            >
              {{ m.label }}
            </button>
          </div>
          <button v-if="detail.mode !== 'off' && !detail.paused && !onRun" type="button" class="btn btn-secondary lg:hidden" :disabled="busy" @click="setPaused(true)"><Icon name="pause" /> Pause</button>
          <button v-if="tab === 'workflow' && graph && !choosing && !onLive" type="button" class="btn btn-secondary max-lg:hidden" @click="openTemplates">Templates</button>
          <button v-if="tab === 'workflow' && graph && !choosing && !onLive" type="button" class="btn btn-secondary max-lg:hidden" @click="dialog = 'limits'">Limits</button>
          <button v-if="graph && !choosing && !onLive && !onRun" type="button" class="btn btn-secondary max-md:hidden" @click="dialog = 'playground'"><Icon name="play" :size="14" /> Playground</button>
          <button v-if="tab === 'workflow' && live && detail.receives && !choosing" type="button" class="btn btn-secondary max-lg:hidden" :class="{ '!border-accent !bg-accent-soft !text-accent': watching }" :aria-pressed="watching" @click="toggleWatch">
            <span class="size-2 rounded-full" :class="watching ? 'bg-accent' : 'bg-fg-3'" /> Watch live
          </button>
          <template v-if="onRun && past?.ready">
            <button type="button" class="btn btn-secondary max-lg:hidden" @click="past.replay()"><Icon name="play" :size="14" /> Replay</button>
            <button type="button" class="btn btn-secondary max-lg:hidden" @click="past.copy()">{{ past.copied }}</button>
          </template>
          <button v-if="tab === 'workflow' && canDeploy && !choosing && !onLive" type="button" class="btn btn-primary max-lg:hidden" :disabled="busy" @click="askDeploy">Deploy</button>
          <template v-if="choosing">
            <button v-if="graph" type="button" class="btn btn-secondary" :disabled="busy" @click="picking = false">Cancel</button>
            <button v-if="template" type="button" class="btn btn-primary" :disabled="busy" @click="useTemplate">{{ graph ? "Replace the draft" : "Use this workflow" }}</button>
          </template>
        </div>
        <nav aria-label="Automation" class="mt-3 flex gap-6">
          <RouterLink
            v-for="t in [
              { name: 'automation-page', key: 'workflow', label: 'Workflow' },
              { name: 'automation-activity', key: 'activity', label: 'Activity' },
            ]"
            :key="t.key"
            :to="{ name: t.name, params: { pageId } }"
            class="-mb-px border-b-2 pt-1 pb-2.5 text-small font-medium max-md:py-3"
            :class="tab === t.key ? 'border-accent text-accent' : 'border-transparent text-fg-2 hover:text-fg'"
            :aria-current="tab === t.key ? 'page' : undefined"
            >{{ t.label }}</RouterLink
          >
        </nav>
      </header>

      <div v-if="detail.paused && !onLive && !onRun" class="flex items-center gap-3 border-b border-line bg-warn-soft px-4 py-2 text-small text-warn md:px-6">
        <Icon name="alert" :size="15" /><span class="min-w-0 flex-1">{{ pausedText }}</span>
        <button type="button" class="btn btn-secondary" :disabled="busy" @click="setPaused(false)">Resume</button>
      </div>
      <p v-if="problem && !dialog" role="alert" class="flex items-center gap-3 border-b border-line bg-bad-soft px-4 py-2 text-small text-bad md:px-6">
        <span class="min-w-0 flex-1">{{ problem }}</span><button type="button" class="btn btn-ghost size-7 p-0" aria-label="Dismiss" @click="problem = null"><Icon name="x" :size="14" /></button>
      </p>

      <!-- The builder's status bar says this too, but it is not on every tab. -->
      <p v-if="saveFailed && (tab === 'activity' || !wide || choosing || onLive)" role="alert" class="flex items-center gap-3 border-b border-line bg-bad-soft px-4 py-2 text-small text-bad md:px-6">
        <span class="min-w-0 flex-1">Couldn’t save the draft: {{ saveFailed }}</span><button type="button" class="btn btn-secondary" @click="saveSoon">Try again</button>
      </p>

      <template v-if="onRun">
        <PastRun v-if="wide" ref="past" :page-id="pageId" :run-id="runId!" />
        <StateNote v-else text="The canvas needs a wider screen. Activity still lists every run.">
          <RouterLink :to="{ name: 'automation-activity', params: { pageId } }" class="btn btn-secondary">Open Activity</RouterLink>
        </StateNote>
      </template>
      <ActivityTable v-else-if="tab === 'activity'" :page-id="pageId" :can-try="!!graph" @playground="dialog = 'playground'" />

      <StateNote v-else-if="!wide" text="The builder needs a wider screen. Activity and Pause work here.">
        <RouterLink :to="{ name: 'automation-activity', params: { pageId } }" class="btn btn-secondary">Open Activity</RouterLink>
      </StateNote>
      <div v-else-if="!detail.receives && !graph" class="flex flex-1 flex-col justify-center">
        <EmptyState graphic="automation" title="This Page isn’t receiving messages yet" text="Automation can start once its messages reach this app.">
          <RouterLink :to="{ name: 'settings-page', params: { pageId } }" class="btn btn-secondary">Set up the Inbox webhook</RouterLink>
        </EmptyState>
      </div>
      <WatchLive v-else-if="onLive" :key="pageId" :detail="detail" :model-of="modelOf" :maker-of="makerFor" :busy="busy" @state="(s) => Object.assign(detail!, s)" @test="setMode('test')" @resume="setPaused(false)" />
      <template v-else-if="choosing">
        <p v-if="graph && canDeploy" class="flex items-center gap-2.5 border-b border-line bg-warn-soft px-6 py-2 text-small text-warn">
          <Icon name="alert" :size="15" />{{ live ? `Your draft’s ${detail.changes} ${detail.changes === 1 ? "change" : "changes"} will be lost. Customers keep the deployed version until you deploy.` : "Your draft will be lost. It was never deployed." }}
        </p>
        <TemplatePicker :key="pageId" v-model="template" :page-id="pageId" :model-of="modelOf" :maker-of="makerFor" />
      </template>

      <template v-else-if="graph">
        <button
          v-if="canDeploy && problems.length"
          type="button"
          class="flex items-center gap-2.5 border-b border-line bg-warn-soft px-6 py-2 text-left text-small text-warn"
          :class="{ 'cursor-default': !problems[0]!.nodeId }"
          @click="problems[0]!.nodeId && show(problems[0]!.nodeId)"
        >
          <Icon name="alert" :size="15" /><span class="min-w-0 flex-1">Can’t deploy: {{ problems[0]!.message }}</span><span v-if="problems.length > 1" class="tnum text-cap">and {{ problems.length - 1 }} more</span>
        </button>
        <div class="flex min-h-0 flex-1">
          <WorkflowCanvas ref="canvas" v-model="graph" v-model:selected="selected" v-model:part="part" v-model:adding="adding" :model-of="modelOf" :maker-of="makerFor" :problems="problems" @remove="remove" @detach="detach" @cut="cut" />
          <AddStepDrawer v-if="adding" :key="`${adding.id}:${adding.side}`" v-model="adding" :graph="graph" :model-of="modelOf" @close="closeAdding" @pick="(kind) => canvas?.add(kind)" />
          <CapabilityDrawer v-else-if="step?.kind === 'agent' && part" :key="`${step.id}:${part}`" :step="step" :part="part" @close="closeStep" @attach="attach" @detach="(c) => detach(step!.id, c)" />
          <StepDrawer
            v-else-if="step"
            :key="step.id"
            :step="step"
            :graph="graph"
            :detail="detail"
            :problems="problems.filter((p) => p.nodeId === step!.id)"
            :deletable="canDelete(step)"
            @close="closeStep"
            @connect="(exit, to) => canvas?.connect(step!.id, exit as never, to)"
            @remove="remove(step!.id)"
          />
        </div>
        <footer class="flex min-h-[34px] items-center gap-3 border-t border-line px-6 text-cap text-fg-3" role="status">
          <template v-if="saveFailed"><span class="min-w-0 truncate text-bad">Couldn’t save the draft: {{ saveFailed }}</span><button type="button" class="font-medium text-fg hover:underline" @click="saveSoon">Try again</button></template>
          <template v-else-if="undo"><span class="truncate">Removed {{ undo.what }}</span><button type="button" class="font-medium text-accent hover:underline" @click="restore">Undo</button></template>
          <template v-else-if="canDeploy">
            <span class="flex items-center gap-2 text-warn"><Icon name="alert" :size="14" />{{ live ? `Draft · ${detail.changes} ${detail.changes === 1 ? "change" : "changes"} not deployed yet` : "Draft · not deployed yet" }}</span>
            <span v-if="live">Customers still get the version deployed {{ shortDay(live.deployedAt) }}</span>
            <span v-else-if="!detail.receives">This Page isn’t receiving messages yet. <RouterLink :to="{ name: 'settings-page', params: { pageId } }" class="text-accent hover:underline">Set up the Inbox webhook</RouterLink></span>
          </template>
          <template v-else>
            <span class="font-medium text-fg-2">Versions</span><span class="text-fg">{{ shortDay(live!.deployedAt) }} · live</span>
            <span v-for="v in older.slice(0, 3)" :key="v.id">{{ shortDay(v.deployedAt) }}</span>
          </template>
          <button v-if="older.length && !canDeploy" type="button" class="font-medium text-accent hover:underline" @click="openRollback">Roll back</button>
          <button v-if="live && canDeploy" type="button" class="ml-auto h-full font-medium text-fg-2 hover:text-fg" @click="dialog = 'discard'">Discard draft</button>
        </footer>
      </template>

      <LimitsDrawer :open="dialog === 'limits'" :detail="detail" @close="close" @saved="(d) => (detail!.settings = d.settings)" />
      <PlaygroundDialog :open="dialog === 'playground'" :page-id="pageId" :graph="graph" :prepare="flush" @close="close" />
      <ConfirmDialog
        :open="dialog === 'deploy'"
        title="Deploy this workflow?"
        :text="dialog === 'deploy' ? deployText : ''"
        :action="`Deploy to ${detail.page.name}`"
        :busy="busy"
        :error="problem"
        @close="close"
        @confirm="confirm(() => automationApi.deploy(pageId))"
      />
      <ConfirmDialog
        :open="dialog === 'on'"
        :title="`Turn on for ${detail.page.name}?`"
        text="It answers the next new messages by itself, without anyone checking them first. Messages already there wait for a person."
        :action="`Turn on for ${detail.page.name}`"
        :busy="busy"
        :error="problem"
        @close="close"
        @confirm="turnOn"
      />
      <ConfirmDialog
        :open="dialog === 'discard'"
        title="Discard the draft?"
        :text="live ? `Your ${detail.changes} ${detail.changes === 1 ? 'change' : 'changes'} will be lost. The canvas goes back to the version deployed ${shortDay(live.deployedAt)}.` : ''"
        action="Discard draft"
        danger
        :busy="busy"
        :error="problem"
        @close="close"
        @confirm="confirm(discard)"
      />
      <Modal v-slot="{ titleId }" :open="dialog === 'rollback'" title="Roll back" width="440px" :locked="busy" @close="close">
        <div class="p-5">
          <h2 :id="titleId" class="text-section font-semibold">Roll back to an older version?</h2>
          <p class="mt-3 mb-3 text-small text-fg-2">Customers get it with the next new message, and it replaces what is on the canvas.</p>
          <Dropdown v-model="version" label="Version" :options="versionOptions" class="w-full justify-between" />
          <p v-if="problem" role="alert" class="result-bad mt-3 text-small">{{ problem }}</p>
          <div class="mt-4 flex justify-end gap-2">
            <button type="button" class="btn btn-ghost" :disabled="busy" @click="close">Cancel</button>
            <button type="button" class="btn btn-primary" :disabled="busy" @click="confirm(() => automationApi.rollBack(pageId, version))">Roll back</button>
          </div>
        </div>
      </Modal>
    </template>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef } from "vue";
import { automationApi, clockOrDay, describe, shortDay, type AssistantState, type AutomationDetail, type LiveWorkflow, type RunView } from "../../lib/automationApi";
import { useRunPlayer } from "../../lib/runPlayer";
import StateNote from "./StateNote.vue";
import RunStage from "./RunStage.vue";
import { isAway } from "../../lib/attention";

/**
 * Watch live (Figma 57): the deployed workflow, moving as a customer's message goes through it. One message at a time:
 * it follows one to its end, then shows the newest. It only looks; the draft waits untouched.
 */
const props = defineProps<{ detail: AutomationDetail; modelOf: (id: string) => string; makerOf: (id: string) => string; busy: boolean }>();
const emit = defineEmits<{ state: [s: AssistantState]; test: []; resume: [] }>();

const pageId = props.detail.page.id;
const workflow = shallowRef<LiveWorkflow | null>(null);
const run = shallowRef<RunView | null>(null);
const lost = ref(false);
const player = useRunPlayer(run, (id) => {
  const s = workflow.value?.graph.nodes.find((n) => n.id === id);
  return s ? { kind: s.kind, title: describe(s, props).title } : null;
}, true);

/** The reply stays long enough to be read before the next message takes the canvas. */
const READ_MS = 4000;
let doneAt = 0;
let over = false; // ready for the next one; what is shown stays until it is here
let seen: string | null | undefined; // the newest run when watching began: it is over, so it isn't played
let next: ReturnType<typeof setTimeout> | undefined;
let gone = false;

async function ask() {
  if (!isAway()) {
    try {
      const r = await automationApi.watch(pageId, { run: over ? undefined : run.value?.id, workflow: workflow.value?.id });
      if (gone) return;
      lost.value = false;
      if (r.workflow) workflow.value = r.workflow;
      emit("state", { mode: r.mode, paused: r.paused });
      if (seen === undefined) seen = r.run?.finished ? r.run.id : null;
      follow(r.run, r.newestId);
    } catch {
      if (gone) return;
      lost.value = true;
    }
  }
  next = setTimeout(ask, 1000);
}
function follow(r: RunView | null, newestId: string | null) {
  if (!run.value || over || !r || r.id !== run.value.id) {
    // Nothing followed yet, or on to the next (also when the followed one is gone).
    if (!r || r.id === seen || r.id === run.value?.id) return;
    run.value = r;
    over = false;
    doneAt = 0;
    return;
  }
  if (!run.value.finished) run.value = r;
  // A newer message answers for this one.
  if (r.finished && !r.outcome) return void (over = true);
  if (!player.done.value) return;
  doneAt ||= Date.now();
  over = newestId !== r.id && Date.now() - doneAt > READ_MS;
}
void ask();
onBeforeUnmount(() => {
  gone = true;
  clearTimeout(next);
});

const paused = computed(() => props.detail.paused);
const pausedText = computed(() => {
  const p = paused.value!;
  return p.by ? `Paused by ${p.by.split(/\s+/)[0]} since ${clockOrDay(p.at)}. Messages wait for a person.` : `Paused itself: ${p.reason ?? "a limit was reached"}. Messages wait for a person.`;
});
</script>

<template>
  <RunStage :page-id="pageId" :model-of="modelOf" :maker-of="makerOf" :graph="workflow?.graph ?? null" :run="run" :trace="player.trace.value" :panel="player.panel.value" :done="player.done.value">
    <template #no-graph><StateNote v-if="lost" text="Couldn’t load the deployed workflow. Trying again…" bad /></template>
    <template #aside>
      <div role="status" class="text-small" :class="{ 'mt-4 border-t border-line pt-4': run && (lost || paused || detail.mode === 'off') }">
        <p v-if="lost" class="text-warn">Reconnecting… The run catches up when it is back.</p>
        <template v-else-if="paused">
          <p class="text-warn">{{ pausedText }}</p>
          <button type="button" class="mt-2.5 font-medium text-accent hover:underline" :disabled="busy" @click="emit('resume')">Resume</button>
        </template>
        <template v-else-if="detail.mode === 'off'">
          <p class="text-fg">The assistant is Off, so messages don’t run the workflow.</p>
          <button type="button" class="mt-2.5 font-medium text-accent hover:underline" :disabled="busy" @click="emit('test')">Switch to Test</button>
        </template>
        <p v-else-if="!run" class="text-accent">Watching. Message this Page from another Facebook account to see it run.</p>
      </div>
    </template>
  </RunStage>
  <footer class="flex min-h-[34px] items-center gap-3 border-t border-line px-6 text-cap text-fg-2">
    <span v-if="workflow" class="text-fg">Watching the version deployed {{ shortDay(workflow.deployedAt) }}</span>
    <span v-if="detail.mode === 'test'">Test: replies are saved as drafts, nothing is sent</span>
  </footer>
</template>

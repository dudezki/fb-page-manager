<script setup lang="ts">
import { computed, nextTick, ref, shallowRef, watch } from "vue";
import { useSkeleton } from "../../composables/useSkeleton";
import { automationApi, clockOrDay, makerOf, modelName, shortDay, type PastRun } from "../../lib/automationApi";
import { useRunPlayer } from "../../lib/runPlayer";
import SkeletonRegion from "../SkeletonRegion.vue";
import RunStage from "./RunStage.vue";
import StateNote from "./StateNote.vue";

/** One message's run on the workflow as it was then (Figma 57 C). Replay only plays it again: nothing runs. */
const props = defineProps<{ pageId: string; runId: string }>();

const run = shallowRef<PastRun | null>(null);
const failed = ref<string | null>(null);
const skeleton = useSkeleton(() => !run.value && !failed.value);
const player = useRunPlayer(run, () => null);
async function load() {
  const id = props.runId;
  run.value = failed.value = null;
  try {
    const r = await automationApi.run(props.pageId, id);
    if (id !== props.runId) return;
    run.value = r;
    await nextTick();
    player.showAll();
  } catch (e) {
    if (id === props.runId) failed.value = e instanceof Error ? e.message : String(e);
  }
}
watch(() => [props.pageId, props.runId], load, { immediate: true });

const snapshot = computed(() => run.value?.snapshot ?? null);
const modelOf = (id: string) => (id ? modelName(id) : (snapshot.value?.model ?? ""));
/** The copy keeps only the default model's name; the run's own record says whose it is, when it is the same one. */
const makerFor = (id: string) => makerOf(id || (run.value?.provider && modelName(run.value.provider) === snapshot.value?.model ? run.value.provider : ""));

const copied = ref("Copy JSON");
async function copy() {
  try {
    await navigator.clipboard.writeText(JSON.stringify(snapshot.value, null, 2));
    copied.value = "Copied";
  } catch {
    copied.value = "Couldn’t copy";
  }
  setTimeout(() => (copied.value = "Copy JSON"), 2000);
}
defineExpose({ ready: computed(() => !!snapshot.value), copied, copy, replay: player.replay });
</script>

<template>
  <StateNote v-if="failed" :text="`Couldn’t load this run. ${failed}`" bad><button type="button" class="btn btn-secondary" @click="load">Try again</button></StateNote>
  <SkeletonRegion v-else-if="skeleton" label="Loading the run…">
    <div class="flex h-full">
      <div class="flex-1 space-y-8 px-7 py-6"><span v-for="i in 4" :key="i" class="bone block h-[60px] w-[232px] rounded-lg" /></div>
      <div class="w-[336px] space-y-4 border-l border-line-strong px-[18px] py-4"><span class="bone block h-5 w-32" /><span class="bone block h-14 w-full rounded-lg" /><span v-for="i in 4" :key="i" class="bone block h-9 w-full" /></div>
    </div>
  </SkeletonRegion>
  <template v-else-if="run">
    <RunStage :page-id="pageId" :model-of="modelOf" :maker-of="makerFor" :graph="snapshot?.graph ?? null" :run="run" :trace="player.trace.value" :panel="player.panel.value" :done="player.done.value">
      <template #no-graph><StateNote text="This run is from before workflow copies were kept. Its path and reply are still here." /></template>
    </RunStage>
    <footer class="flex min-h-[34px] items-center gap-3 border-t border-line px-6 text-cap text-fg-2">
      <span class="text-fg">{{ snapshot ? "The workflow as it ran, " : "" }}{{ clockOrDay(run.at) }}</span><span v-if="snapshot">Deployed {{ shortDay(snapshot.deployedAt) }}</span>
    </footer>
  </template>
</template>

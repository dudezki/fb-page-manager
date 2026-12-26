<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from "vue";
import { when } from "../format";
import { isAway, onBack } from "../lib/attention";
import { visibilityName, youtubeApi, type YouTubeCopy } from "../lib/youtubeApi";
import Icon from "./Icon.vue";

/** On a posted movie: how its YouTube copy is getting on. Shows nothing when the movie has none. */
const props = defineProps<{ batchId: string; batchStatus: string; pageId: string | null }>();
const copy = ref<YouTubeCopy | null>(null);
const busy = ref(false);
const error = ref<string | null>(null);
let timer: ReturnType<typeof setTimeout> | undefined;

const moving = computed(() => !!copy.value && ["waiting", "queued", "uploading", "processing"].includes(copy.value.status));
const line = computed(() => {
  const c = copy.value!;
  switch (c.status) {
    case "waiting":
      return "Starts within a few minutes of Facebook accepting the video.";
    case "queued":
      return "Waiting for its turn.";
    case "uploading":
      return `${Math.floor((c.progress ?? 0) * 100)}% sent. You can close this tab.`;
    case "processing":
      return "YouTube has the video and is processing it.";
    case "cancelled":
      return "Stopped. Nothing was posted to YouTube.";
    case "done":
      return c.publishAt && Date.parse(c.publishAt) > Date.now() ? `Uploaded as private. Goes public ${when(c.publishAt)}.` : `Uploaded as ${visibilityName(c.publishAt ? "public" : c.visibility).toLowerCase()}.`;
    default:
      return "";
  }
});
const canRetry = computed(() => copy.value?.status === "failed" && Date.parse(copy.value.keepUntil) > Date.now());

async function load() {
  clearTimeout(timer);
  const id = props.batchId;
  try {
    const r = await youtubeApi.copy(id);
    if (id !== props.batchId) return;
    copy.value = r.copy;
    error.value = null;
  } catch (e) {
    if (id === props.batchId) error.value = e instanceof Error ? e.message : String(e);
  }
  if (moving.value) timer = setTimeout(() => !isAway() && void load(), 30_000);
}
watch(
  () => props.batchId,
  () => (copy.value = null),
);
watch(() => [props.batchId, props.batchStatus], load, { immediate: true });
const stopOnBack = onBack(() => moving.value && void load());
onUnmounted(() => {
  clearTimeout(timer);
  stopOnBack();
});

async function act(work: () => Promise<{ copy: YouTubeCopy }>) {
  busy.value = true;
  error.value = null;
  try {
    copy.value = (await work()).copy;
    clearTimeout(timer);
    if (moving.value) timer = setTimeout(() => !isAway() && void load(), 30_000);
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    busy.value = false;
  }
}
const stop = () => confirm("Stop posting this video to YouTube? The Facebook post stays as it is.") && void act(() => youtubeApi.cancel(props.batchId));
const retry = () => {
  if (copy.value?.error?.includes("YouTube Studio") && !confirm("Have you checked in YouTube Studio that the video isn't there? Sending it again could post it twice.")) return;
  void act(() => youtubeApi.retry(props.batchId));
};
</script>

<template>
  <section v-if="copy" aria-labelledby="pm-yt" class="flex flex-col gap-2 py-4">
    <h2 id="pm-yt" class="text-body font-semibold">YouTube <span class="ml-1 text-cap font-normal text-fg-3">{{ copy.channel }}</span></h2>
    <div aria-live="polite" class="max-w-[75ch] space-y-1 text-small">
      <p v-if="copy.error" class="text-bad">{{ copy.error }}</p>
      <p v-else-if="copy.hold === 'off'" class="text-warn">On hold: YouTube is switched off for this workspace.</p>
      <p v-else-if="copy.hold" class="text-warn">
        On hold: YouTube needs to be connected again before {{ when(copy.keepUntil) }}.
        <RouterLink v-if="pageId" :to="{ name: 'settings-page', params: { pageId }, hash: '#youtube' }" class="font-medium underline">Open settings</RouterLink>
      </p>
      <p v-else class="text-fg-2">{{ copy.note && moving ? copy.note : line }}</p>
      <p v-if="copy.note && !moving" class="text-warn">{{ copy.note }}</p>
      <p v-if="copy.publishAt && !['failed', 'refused', 'cancelled'].includes(copy.status) && Date.parse(copy.publishAt) > Date.now()" class="text-cap text-fg-3">
        If you change or cancel the Facebook post, do the same in YouTube Studio.
      </p>
      <p v-if="error" role="alert" class="text-bad">{{ error }}</p>
    </div>
    <span v-if="copy.status === 'uploading'" class="block h-1.5 overflow-hidden rounded-full bg-hover" role="progressbar" aria-label="Upload to YouTube" :aria-valuenow="Math.round((copy.progress ?? 0) * 100)" aria-valuemin="0" aria-valuemax="100">
      <span class="block h-full rounded-full bg-accent transition-[width] duration-500 motion-reduce:transition-none" :style="{ width: `${(copy.progress ?? 0) * 100}%` }" />
    </span>
    <div v-if="copy.url || copy.canStop || canRetry" class="flex flex-wrap gap-2">
      <a v-if="copy.url" :href="copy.url" target="_blank" rel="noopener noreferrer" class="btn btn-secondary">View on YouTube <Icon name="arrow-up-right" /></a>
      <button v-if="canRetry" type="button" class="btn btn-secondary" :disabled="busy" @click="retry"><Icon name="refresh" /> Try again</button>
      <button v-if="copy.canStop" type="button" class="btn btn-ghost -ml-3 text-bad" :disabled="busy" @click="stop">Stop YouTube upload</button>
    </div>
  </section>
  <p v-else-if="error" role="alert" class="py-4 text-small text-bad">
    Couldn't check for a YouTube copy. <button type="button" class="font-medium text-accent hover:underline max-md:min-h-11" @click="load">Try again</button>
  </p>
</template>

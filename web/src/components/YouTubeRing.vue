<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import type { YouTubeUpload } from "../lib/youtubeApi";
import { isMoving, useYouTubeStore } from "../stores/youtube";
import Icon from "./Icon.vue";
import ProgressRing from "./ProgressRing.vue";
import YouTubeIcon from "./YouTubeIcon.vue";

/**
 * Like UploadRing, for videos the server is sending to YouTube: overall %, a count, and the list when pressed.
 * `bar`: inside the phone's top bar, where the list hangs from the bar.
 */
defineProps<{ bar?: boolean }>();
const youtube = useYouTubeStore();
const open = ref(false);
const root = ref<HTMLElement | null>(null);

const n = computed(() => youtube.moving.length);
const pct = computed(() => Math.floor(youtube.overallPct));
const failed = computed(() => !n.value && youtube.uploads.some((u) => u.status !== "done"));
/** Waiting for its turn, or YouTube is working on it: no number moves, so the ring does. */
const turning = computed(() => n.value > 0 && !youtube.moving.some((u) => u.status === "uploading"));
const stage = (u: YouTubeUpload) =>
  ({ waiting: "Waiting to start", queued: "Waiting to start", uploading: "Uploading to YouTube", processing: "YouTube is processing it", done: "On YouTube", failed: "Failed", refused: "Refused", cancelled: "Stopped" })[u.status];
const label = computed(() => {
  if (!n.value) return failed.value ? "A YouTube upload failed" : "YouTube uploads finished";
  if (!turning.value) return `YouTube: ${n.value} uploading, ${pct.value}% done`;
  const videos = n.value === 1 ? "a video" : `${n.value} videos`;
  return youtube.moving.some((u) => u.status === "processing") ? `YouTube is processing ${videos}` : `YouTube: ${videos} waiting to start`;
});

const onOutside = (e: MouseEvent) => {
  if (open.value && root.value && !root.value.contains(e.target as Node)) open.value = false;
};
onMounted(() => document.addEventListener("mousedown", onOutside));
onBeforeUnmount(() => document.removeEventListener("mousedown", onOutside));
</script>

<template>
  <Transition
    enter-from-class="opacity-0 scale-90"
    leave-to-class="opacity-0 scale-90"
    enter-active-class="transition duration-200 ease-out motion-reduce:transition-none"
    leave-active-class="transition duration-150 ease-in motion-reduce:transition-none"
  >
    <div v-if="youtube.uploads.length" ref="root" :class="!bar && 'fixed top-3 z-40'" @keydown.esc="open = false">
      <button
        type="button"
        class="relative grid shrink-0 place-items-center rounded-full border border-line-strong bg-raised hover:bg-hover"
        :class="bar ? 'size-[44px]' : 'size-12 shadow-[0_8px_24px_-8px_rgb(0_0_0/0.6)]'"
        :aria-label="label"
        :title="bar ? undefined : label"
        :aria-expanded="open"
        aria-haspopup="dialog"
        @click="open = !open"
      >
        <ProgressRing :pct="n ? pct : 100" :turning="turning" :tone="n ? 'accent' : failed ? 'bad' : 'ok'" />
        <span class="relative grid justify-items-center gap-0.5">
          <YouTubeIcon class="h-[10px] w-[14px]" />
          <span v-if="n" class="tnum text-[10px] leading-none font-semibold text-fg">{{ pct }}%</span>
          <Icon v-else :name="failed ? 'alert' : 'check'" :size="12" :class="failed ? 'text-bad' : 'text-ok'" />
        </span>
        <span v-if="n > 1" class="count count-quiet absolute -top-1 -right-1" aria-hidden="true">{{ n }}</span>
      </button>

      <div
        v-if="open"
        role="dialog"
        aria-label="YouTube uploads"
        class="absolute top-full mt-2 rounded-lg border border-line-strong bg-raised p-1 shadow-[0_12px_32px_-8px_rgb(0_0_0/0.6)]"
        :class="bar ? 'inset-x-3' : 'right-0 w-80'"
      >
        <p v-if="n" class="px-3 pt-2 pb-1 text-cap text-fg-3">These keep going when you close this tab.</p>
        <ul>
          <li v-for="u in youtube.uploads" :key="u.id" class="rounded-md px-3 py-2">
            <div class="flex items-center gap-2">
              <RouterLink v-if="u.batchId" :to="{ name: 'batch', params: { id: u.batchId } }" class="min-w-0 flex-1 truncate text-small text-fg hover:underline" @click="open = false">{{ u.title }}</RouterLink>
              <span v-else class="min-w-0 flex-1 truncate text-small text-fg">{{ u.title }}</span>
              <span v-if="u.status === 'uploading'" class="tnum text-cap text-fg-3">{{ Math.floor(youtube.pctOf(u)) }}%</span>
              <a v-else-if="u.status === 'done' && u.url" :href="u.url" target="_blank" rel="noopener noreferrer" class="text-cap font-medium text-accent hover:underline">Watch</a>
              <button v-if="!isMoving(u)" type="button" class="relative grid size-5 place-items-center rounded text-fg-3 hover:bg-hover hover:text-fg max-md:after:absolute max-md:after:-inset-3 max-md:after:content-['']" :aria-label="`Dismiss ${u.title}`" @click="youtube.dismiss(u.id)">
                <Icon name="x" :size="12" />
              </button>
            </div>
            <p class="mt-0.5 text-cap" :class="u.error ? 'text-bad' : 'text-fg-3'">{{ u.error ?? stage(u) }}</p>
            <div v-if="u.status === 'uploading'" class="mt-1.5 h-1 overflow-hidden rounded-full bg-hover">
              <div class="h-full rounded-full bg-accent transition-[width] duration-500 motion-reduce:transition-none" :style="{ width: `${youtube.pctOf(u)}%` }" />
            </div>
          </li>
        </ul>
      </div>
    </div>
  </Transition>
</template>

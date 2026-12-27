<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { tryingAgain } from "../format";
import { useInstagramStore } from "../stores/instagram";
import { isMoving, type Sending } from "../stores/sending";
import { useYouTubeStore } from "../stores/youtube";
import Icon from "./Icon.vue";
import InstagramIcon from "./InstagramIcon.vue";
import ProgressRing from "./ProgressRing.vue";
import YouTubeIcon from "./YouTubeIcon.vue";

/**
 * Like UploadRing, for videos the server is sending to YouTube or Instagram: overall %, a count, and the list when pressed.
 * Instagram takes a file in one request, so there is no % and the ring only turns.
 * `bar`: inside the phone's top bar, where the list hangs from the bar.
 */
const props = defineProps<{ to: "youtube" | "instagram"; bar?: boolean }>();
const sending = props.to === "youtube" ? useYouTubeStore() : useInstagramStore();
const place = props.to === "youtube" ? "YouTube" : "Instagram";
const measured = props.to === "youtube";
const open = ref(false);
const root = ref<HTMLElement | null>(null);

const n = computed(() => sending.moving.length);
const pct = computed(() => Math.floor(sending.overallPct));
const failed = computed(() => !n.value && sending.uploads.some((u) => u.status !== "done"));
/** Nothing moves: each one failed and waits for its next try. */
const held = computed(() => n.value > 0 && sending.moving.every((u) => u.retryAt));
/** Waiting for its turn, or YouTube is working on it: no number moves, so the ring does. */
const turning = computed(() => n.value > 0 && !held.value && !(measured && sending.moving.some((u) => u.status === "uploading")));
const stage = (u: Sending) =>
  ({ waiting: "Waiting to start", queued: "Waiting to start", uploading: `Uploading to ${place}`, processing: `${place} is processing it`, done: `On ${place}`, failed: "Failed", refused: "Refused", cancelled: "Stopped" })[u.status];
const label = computed(() => {
  if (!n.value) return failed.value ? `${measured ? "A YouTube" : "An Instagram"} upload failed` : `${place} uploads finished`;
  if (held.value) return `${place}: ${n.value === 1 ? "a video" : `${n.value} videos`} couldn't be sent, trying again later`;
  if (!turning.value) return `${place}: ${n.value} uploading, ${pct.value}% done`;
  const videos = n.value === 1 ? "a video" : `${n.value} videos`;
  if (sending.moving.some((u) => u.status === "uploading")) return `Uploading ${videos} to ${place}`;
  return sending.moving.some((u) => u.status === "processing") ? `${place} is processing ${videos}` : `${place}: ${videos} waiting to start`;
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
    <div v-if="sending.uploads.length" ref="root" :class="!bar && 'fixed top-3 z-40'" @keydown.esc="open = false">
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
        <ProgressRing :pct="n && !held ? pct : 100" :turning="turning" :tone="held || failed ? 'bad' : n ? 'accent' : 'ok'" />
        <span class="relative grid justify-items-center gap-0.5">
          <YouTubeIcon v-if="measured" class="h-[10px] w-[14px]" /><InstagramIcon v-else :size="n ? 18 : 14" />
          <span v-if="n && measured" class="tnum text-[10px] leading-none font-semibold text-fg">{{ pct }}%</span>
          <Icon v-else-if="!n" :name="failed ? 'alert' : 'check'" :size="12" :class="failed ? 'text-bad' : 'text-ok'" />
        </span>
        <span v-if="n > 1" class="count count-quiet absolute -top-1 -right-1" aria-hidden="true">{{ n }}</span>
      </button>

      <div
        v-if="open"
        role="dialog"
        :aria-label="`${place} uploads`"
        class="absolute top-full mt-2 rounded-lg border border-line-strong bg-raised p-1 shadow-[0_12px_32px_-8px_rgb(0_0_0/0.6)]"
        :class="bar ? 'inset-x-3' : 'right-0 w-80'"
      >
        <p v-if="n" class="px-3 pt-2 pb-1 text-cap text-fg-3">These keep going when you close this tab.</p>
        <ul>
          <li v-for="u in sending.uploads" :key="u.id" class="rounded-md px-3 py-2">
            <div class="flex items-center gap-2">
              <RouterLink v-if="u.batchId" :to="{ name: 'batch', params: { id: u.batchId } }" class="min-w-0 flex-1 truncate text-small text-fg hover:underline" @click="open = false">{{ u.title }}</RouterLink>
              <span v-else class="min-w-0 flex-1 truncate text-small text-fg">{{ u.title }}</span>
              <span v-if="measured && u.status === 'uploading'" class="tnum text-cap text-fg-3">{{ Math.floor(sending.pctOf(u)) }}%</span>
              <a v-else-if="u.status === 'done' && u.url" :href="u.url" target="_blank" rel="noopener noreferrer" class="text-cap font-medium text-accent hover:underline">{{ measured ? "Watch" : "View" }}</a>
              <button v-if="!isMoving(u)" type="button" class="relative grid size-5 place-items-center rounded text-fg-3 hover:bg-hover hover:text-fg max-md:after:absolute max-md:after:-inset-3 max-md:after:content-['']" :aria-label="`Dismiss ${u.title}`" @click="sending.dismiss(u.id)">
                <Icon name="x" :size="12" />
              </button>
            </div>
            <p class="mt-0.5 text-cap wrap-anywhere" :class="u.error ? 'text-bad' : 'text-fg-3'">{{ u.error ?? stage(u) }}</p>
            <p v-if="u.retryAt" class="mt-0.5 text-cap text-fg-3">{{ tryingAgain(u.retryAt) }}</p>
            <div v-if="measured && u.status === 'uploading'" class="mt-1.5 h-1 overflow-hidden rounded-full bg-hover">
              <div class="h-full rounded-full bg-accent transition-[width] duration-500 motion-reduce:transition-none" :style="{ width: `${sending.pctOf(u)}%` }" />
            </div>
          </li>
        </ul>
      </div>
    </div>
  </Transition>
</template>

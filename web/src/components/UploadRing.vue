<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useUploadsStore, type UploadJob } from "../stores/uploads";
import Icon from "./Icon.vue";

/** Top-right ring: overall % of running uploads plus a count badge, refreshed every 2 seconds. Click for the list. */
const uploads = useUploadsStore();
const open = ref(false);
const root = ref<HTMLElement | null>(null);

// Snapshot refreshed every 2 s so the numbers change at a calm, readable pace.
const shownPct = ref(0);
const shownCount = ref(0);
const take = () => {
  shownPct.value = Math.floor(uploads.overallPct);
  shownCount.value = uploads.running.length;
};
let timer: number | undefined;
onMounted(() => {
  take();
  timer = window.setInterval(take, 2000);
});
onBeforeUnmount(() => window.clearInterval(timer));
// Appear and settle at once rather than waiting for the next tick.
watch(
  () => uploads.running.length,
  (n, was) => {
    if (n === 0 || (was ?? 0) === 0) take();
  },
);

const visible = computed(() => uploads.jobs.length > 0);
const failed = computed(() => uploads.jobs.some((j) => j.status === "failed"));
const allDone = computed(() => uploads.running.length === 0 && !failed.value);

const R = 15;
const C = 2 * Math.PI * R;
const dash = computed(() => `${(allDone.value ? 1 : shownPct.value / 100) * C} ${C}`);

const stageLabel = (j: UploadJob) =>
  j.status === "failed"
    ? "Failed"
    : j.status === "done"
      ? j.stage === "storage"
        ? "Uploaded"
        : "Sent to Facebook"
      : j.stage === "storage"
        ? "Uploading file"
        : "Sending to Facebook";

const label = computed(() =>
  allDone.value ? "Uploads finished" : failed.value && !uploads.running.length ? "An upload failed" : `${shownCount.value} uploading, ${shownPct.value}% done`,
);

const onOutside = (e: MouseEvent) => {
  if (open.value && root.value && !root.value.contains(e.target as Node)) open.value = false;
};
onMounted(() => document.addEventListener("mousedown", onOutside));
onBeforeUnmount(() => document.removeEventListener("mousedown", onOutside));

// Closing or reloading the tab would stop browser-to-storage uploads; ask first.
const beforeUnload = (e: BeforeUnloadEvent) => {
  if (uploads.hasStorageUploads) e.preventDefault();
};
onMounted(() => window.addEventListener("beforeunload", beforeUnload));
onBeforeUnmount(() => window.removeEventListener("beforeunload", beforeUnload));
</script>

<template>
  <Transition
    enter-from-class="opacity-0 scale-90"
    leave-to-class="opacity-0 scale-90"
    enter-active-class="transition duration-200 ease-out motion-reduce:transition-none"
    leave-active-class="transition duration-150 ease-in motion-reduce:transition-none"
  >
    <div v-if="visible" ref="root" class="fixed top-[calc(env(safe-area-inset-top)+0.5rem)] right-3 z-40 md:top-3 md:right-4">
      <button
        type="button"
        data-upload-ring
        class="relative grid size-12 place-items-center rounded-full border border-line-strong bg-raised shadow-[0_8px_24px_-8px_rgb(0_0_0/0.6)] hover:bg-hover"
        :aria-label="label"
        :aria-expanded="open"
        aria-haspopup="dialog"
        @click="open = !open"
      >
        <svg viewBox="0 0 36 36" class="absolute inset-0 size-full -rotate-90" aria-hidden="true">
          <circle cx="18" cy="18" :r="R" fill="none" stroke="var(--color-line-strong)" stroke-width="3" />
          <circle
            cx="18"
            cy="18"
            :r="R"
            fill="none"
            :stroke="failed && !uploads.running.length ? 'var(--color-bad)' : allDone ? 'var(--color-ok)' : 'var(--color-accent)'"
            stroke-width="3"
            stroke-linecap="round"
            :stroke-dasharray="dash"
            class="transition-[stroke-dasharray] duration-700 ease-out motion-reduce:transition-none"
          />
        </svg>
        <Icon v-if="allDone" name="check" class="text-ok" />
        <Icon v-else-if="failed && !uploads.running.length" name="alert" class="text-bad" />
        <span v-else class="tnum relative text-[11px] font-semibold text-fg">{{ shownPct }}%</span>
        <span
          v-if="shownCount > 0"
          class="tnum absolute -top-1 -right-1 grid h-5 min-w-5 place-items-center rounded-full bg-accent px-1 text-[11px] font-semibold text-accent-on"
          aria-hidden="true"
          >{{ shownCount }}</span
        >
      </button>
      <span class="sr-only" aria-live="polite">{{ label }}</span>

      <div
        v-if="open"
        role="dialog"
        aria-label="Uploads"
        class="absolute top-full right-0 mt-2 w-80 rounded-lg border border-line-strong bg-raised p-1 shadow-[0_12px_32px_-8px_rgb(0_0_0/0.6)]"
      >
        <p class="px-3 pt-2 pb-1 text-cap text-fg-3">Keep this tab open until file uploads finish. You can switch pages.</p>
        <ul>
          <li v-for="j in uploads.jobs" :key="j.id" class="rounded-md px-3 py-2">
            <div class="flex items-center gap-2">
              <RouterLink
                :to="{ name: 'batch', params: { id: j.batchId } }"
                class="min-w-0 flex-1 truncate text-small text-fg hover:underline"
                @click="open = false"
              >
                {{ j.title }}
              </RouterLink>
              <span class="tnum text-cap" :class="j.status === 'failed' ? 'text-bad' : 'text-fg-3'">
                {{ j.status === "running" && j.pct !== null ? `${Math.floor(j.pct)}%` : stageLabel(j) }}
              </span>
              <button
                v-if="j.status !== 'running'"
                type="button"
                class="grid size-5 place-items-center rounded text-fg-3 hover:bg-hover hover:text-fg"
                :aria-label="`Dismiss ${j.title}`"
                @click="uploads.dismiss(j.id)"
              >
                <Icon name="x" :size="12" />
              </button>
            </div>
            <p class="mt-0.5 text-cap text-fg-3">{{ j.status === "running" ? stageLabel(j) : (j.error ?? "") }}</p>
            <div v-if="j.status === 'running'" class="mt-1.5 h-1 overflow-hidden rounded-full bg-hover">
              <div
                v-if="j.pct !== null"
                class="h-full rounded-full bg-accent transition-[width] duration-500 motion-reduce:transition-none"
                :style="{ width: `${j.pct}%` }"
              />
              <div v-else class="h-full w-1/3 animate-pulse rounded-full bg-accent/60" />
            </div>
          </li>
        </ul>
      </div>
    </div>
  </Transition>
</template>

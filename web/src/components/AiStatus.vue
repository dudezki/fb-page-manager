<script setup lang="ts">
import { computed, onUnmounted, ref, useId, watch } from "vue";
import type { AiJobState } from "../composables/useAiJob";
import Icon from "./Icon.vue";

/**
 * The AI activity line: one plain row, like an agent at work. While working, an animated sparkle and the
 * current step, which moves on every STEP_MS through `steps` and holds on the last one until the answer
 * arrives (the AI answers in one go, so the steps follow the real order of the work but not its live
 * progress), plus a timer. When done or failed, the same row says so.
 */
const props = defineProps<{ state: AiJobState; steps?: string[]; label?: string; startedAt?: number }>();
defineEmits<{ retry: [] }>();

const STEP_MS = 2800;
const gradientId = `ai-sparkle-${useId()}`;
const now = ref(Date.now());
let tick: ReturnType<typeof setInterval> | undefined;
watch(
  () => props.state,
  (s) => {
    clearInterval(tick);
    if (s === "working") {
      now.value = Date.now();
      tick = setInterval(() => (now.value = Date.now()), 250);
    }
  },
  { immediate: true },
);
onUnmounted(() => clearInterval(tick));

const elapsedMs = computed(() => Math.max(0, now.value - (props.startedAt ?? now.value)));
const elapsed = computed(() => {
  const s = Math.floor(elapsedMs.value / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
});
const step = computed(() => {
  const list = props.steps?.length ? props.steps : ["Thinking…"];
  return list[Math.min(Math.floor(elapsedMs.value / STEP_MS), list.length - 1)]!;
});
const text = computed(() => (props.state === "working" ? step.value : (props.label ?? "")));
</script>

<template>
  <span class="flex h-6 min-w-0 items-center gap-2 text-small font-medium whitespace-nowrap">
    <span v-if="state === 'working'" class="relative grid size-5 shrink-0 place-items-center" aria-hidden="true">
      <svg viewBox="0 0 24 24" class="ai-twinkle size-4">
        <defs>
          <linearGradient :id="gradientId" x1="0" y1="0" x2="24" y2="24" gradientUnits="userSpaceOnUse">
            <stop stop-color="var(--color-ai-1)" />
            <stop offset="1" stop-color="var(--color-ai-2)" />
          </linearGradient>
        </defs>
        <path
          :fill="`url(#${gradientId})`"
          d="M12 3l1.8 4.7L18.5 9.5l-4.7 1.8L12 16l-1.8-4.7L5.5 9.5l4.7-1.8zM19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z"
        />
      </svg>
      <span class="ai-orbit absolute inset-0"><span class="absolute top-0 left-1/2 size-1 -translate-x-1/2 rounded-full bg-[var(--color-ai-2)]" /></span>
    </span>
    <Icon v-else :name="state === 'done' ? 'check' : 'alert'" class="shrink-0" :class="state === 'done' ? 'text-ok' : 'text-bad'" />

    <!-- Read once per step by screen readers; the visible text swaps with a short rise. -->
    <span class="sr-only" :role="state === 'failed' ? 'alert' : 'status'">{{ text }}</span>
    <span class="relative min-w-0 overflow-hidden" aria-hidden="true">
      <Transition name="ai-step" mode="out-in">
        <span :key="text" class="block truncate" :title="text" :class="state === 'done' ? 'text-ok' : state === 'failed' ? 'text-bad' : 'text-fg-2'">{{ text }}</span>
      </Transition>
    </span>
    <span v-if="state === 'working'" class="tnum shrink-0 font-mono text-cap font-normal text-fg-3" aria-hidden="true">{{ elapsed }}</span>
    <button v-if="state === 'failed'" type="button" class="shrink-0 text-bad underline underline-offset-2 hover:text-fg" @click="$emit('retry')">
      Try again
    </button>
  </span>
</template>

<style scoped>
.ai-step-enter-active,
.ai-step-leave-active {
  transition:
    opacity 120ms ease-out,
    transform 120ms ease-out;
}
.ai-step-enter-from {
  opacity: 0;
  transform: translateY(4px);
}
.ai-step-leave-to {
  opacity: 0;
  transform: translateY(-4px);
}
</style>

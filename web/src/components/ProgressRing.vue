<script setup lang="ts">
import { computed } from "vue";

/** The circle around a round upload button. `turning`: nothing to measure yet, so a short arc goes round. */
const props = defineProps<{ pct: number; tone?: "accent" | "ok" | "bad"; turning?: boolean }>();
const R = 15;
const C = 2 * Math.PI * R;
const dash = computed(() => `${(props.turning ? 0.2 : props.pct / 100) * C} ${C}`);
</script>

<template>
  <svg viewBox="0 0 36 36" class="absolute inset-0 size-full -rotate-90" aria-hidden="true">
    <circle cx="18" cy="18" :r="R" fill="none" stroke="var(--color-line-strong)" stroke-width="3" />
    <g class="origin-center" :class="turning && 'motion-safe:animate-[spin_1.6s_linear_infinite]'">
      <circle
        cx="18"
        cy="18"
        :r="R"
        fill="none"
        :stroke="`var(--color-${tone ?? 'accent'})`"
        stroke-width="3"
        stroke-linecap="round"
        :stroke-dasharray="dash"
        class="transition-[stroke-dasharray] duration-700 ease-out motion-reduce:transition-none"
      />
    </g>
  </svg>
</template>

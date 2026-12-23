<script setup lang="ts">
import Icon from "../Icon.vue";

/** One line with a switch at its end. `lock`: always on, and says so. */
const on = defineModel<boolean>({ required: true });
defineProps<{ label: string; lock?: boolean }>();
</script>

<template>
  <button
    type="button"
    role="switch"
    :aria-checked="on"
    :aria-disabled="lock || undefined"
    :aria-label="lock ? `${label}, always on` : undefined"
    class="flex min-h-[33px] w-full items-center gap-2 border-b border-line text-left text-small text-fg"
    :class="{ 'cursor-default': lock }"
    @click="lock || (on = !on)"
  >
    <span class="min-w-0 flex-1">{{ label }}</span>
    <Icon v-if="lock" name="lock" :size="13" class="text-fg-3" />
    <span class="relative h-4 w-7 shrink-0 rounded-full transition-colors duration-150 motion-reduce:transition-none" :class="[on ? 'bg-accent' : 'bg-line-strong', { 'opacity-60': lock }]" aria-hidden="true">
      <span class="absolute top-0.5 left-0.5 size-3 rounded-full transition-transform duration-150 motion-reduce:transition-none" :class="on ? 'translate-x-3 bg-accent-on' : 'bg-fg-2'" />
    </span>
  </button>
</template>

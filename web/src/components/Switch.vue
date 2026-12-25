<script setup lang="ts">
/** A bare on/off switch for the end of a row that already says what it is; `label` tells screen readers. */
defineProps<{ on: boolean; label: string; disabled?: boolean }>();
defineEmits<{ change: [on: boolean] }>();
</script>

<template>
  <button
    type="button"
    role="switch"
    :aria-checked="on"
    :aria-label="label"
    :disabled="disabled"
    class="relative h-5 w-[34px] shrink-0 rounded-full transition-colors duration-150 before:absolute before:-inset-2 disabled:opacity-50 motion-reduce:transition-none"
    :class="on ? 'bg-accent' : 'bg-line-strong'"
    @click="$emit('change', !on)"
  >
    <span class="absolute top-0.5 left-0.5 size-4 rounded-full transition-transform duration-150 motion-reduce:transition-none" :class="on ? 'translate-x-3.5 bg-accent-on' : 'bg-fg'" aria-hidden="true" />
  </button>
</template>

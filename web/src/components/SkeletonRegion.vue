<script setup lang="ts">
/** Wraps a loading skeleton: announces one polite "Loading…" message and hides the bones from screen readers. */
defineProps<{ label: string }>();
</script>

<template>
  <div role="status" aria-busy="true" class="fade-in">
    <span class="sr-only">{{ label }}</span>
    <div aria-hidden="true"><slot /></div>
  </div>
</template>

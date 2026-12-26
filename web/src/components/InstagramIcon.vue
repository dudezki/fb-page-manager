<script setup lang="ts">
/** `off`: grey, for a Page without an account or one that must be reconnected (Figma 95 A). */
withDefaults(defineProps<{ size?: number; off?: boolean }>(), { size: 14 });
</script>

<template>
  <!-- An outline in Instagram's pink that stands for the account. Not Meta's logo file. -->
  <svg :width="size" :height="size" viewBox="0 0 24 24" fill="none" aria-hidden="true" class="shrink-0" :class="off ? 'text-fg-3' : 'text-[#E1306C]'">
    <rect x="3" y="3" width="18" height="18" rx="5" stroke="currentColor" stroke-width="2" />
    <circle cx="12" cy="12" r="4" stroke="currentColor" stroke-width="2" />
    <circle cx="17.2" cy="6.8" r="1.2" fill="currentColor" />
  </svg>
</template>

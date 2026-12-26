<script setup lang="ts">
/** `off`: grey, for a Page without a channel or one that must be reconnected (Figma 91). */
withDefaults(defineProps<{ width?: number; off?: boolean }>(), { width: 18 });
</script>

<template>
  <!-- YouTube's own mark. -->
  <svg :width="width" :height="(width * 13) / 18" viewBox="0 0 18 13" aria-hidden="true" class="shrink-0" :class="{ 'text-fg-3': off }">
    <!-- Grey: one shape with the triangle cut out, so it sits on any row colour. -->
    <path v-if="off" fill="currentColor" fill-rule="evenodd" d="M3.5 0h11A3.5 3.5 0 0 1 18 3.5v6a3.5 3.5 0 0 1-3.5 3.5h-11A3.5 3.5 0 0 1 0 9.5v-6A3.5 3.5 0 0 1 3.5 0Zm3.7 3.7v5.6L12 6.5Z" />
    <template v-else>
      <rect width="18" height="13" rx="3.5" fill="#f00" />
      <path d="M7.2 3.7v5.6L12 6.5z" fill="#fff" />
    </template>
  </svg>
</template>

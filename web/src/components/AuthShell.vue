<script setup lang="ts">
import Icon from "./Icon.vue";
defineProps<{ title: string; lead?: string }>();
</script>

<template>
  <main class="grid min-h-dvh place-items-center px-5 py-10">
    <div class="w-full max-w-[380px]">
      <div class="mb-8 flex items-center gap-2.5">
        <span class="grid size-8 place-items-center rounded-md bg-accent-soft text-accent"><Icon name="play" :size="16" /></span>
        <span class="text-small font-semibold">Page Manager</span>
      </div>
      <h1 class="text-page font-semibold text-balance">{{ title }}</h1>
      <p v-if="lead" class="mt-1.5 text-small text-fg-2">{{ lead }}</p>
      <div class="mt-6"><slot /></div>
    </div>
  </main>
</template>

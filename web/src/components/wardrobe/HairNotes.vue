<script setup lang="ts">
/** Picks that clash with the hairstyle: one line each, with one action when there is something to do (Figma 44 B). */
export interface HairNote {
  text: string;
  action?: { label: string; run: () => void };
}
defineProps<{ notes: HairNote[] }>();
</script>

<template>
  <div role="status" class="space-y-2">
    <p v-for="n in notes" :key="n.text" class="flex items-center justify-between gap-x-4 rounded-md border border-line-strong px-3.5 py-2.5 text-small">
      <span class="min-w-0">{{ n.text }}</span>
      <button v-if="n.action" type="button" class="shrink-0 font-medium text-accent hover:underline max-md:-my-2.5 max-md:min-h-[44px]" @click="n.action.run">{{ n.action.label }}</button>
    </p>
  </div>
</template>

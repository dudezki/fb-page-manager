<script setup lang="ts">
import EmptyGraphic, { type EmptyGraphicName } from "./EmptyGraphic.vue";

/**
 * A page, tab or list with nothing in it (Figma 76): a graphic, a title, at most one sentence and one action (the
 * slot). Show it only once loading has finished. `small` is for panels and narrow columns; menus and pickers keep
 * one line of text. At most one graphic per screen.
 */
defineProps<{ graphic: EmptyGraphicName; title: string; text?: string; small?: boolean }>();
</script>

<template>
  <div class="fade-in flex flex-col items-center justify-center gap-3.5 px-4 text-center" :class="small ? 'py-6' : 'min-h-[min(60dvh,440px)] py-8'">
    <EmptyGraphic :name="graphic" class="shrink-0" :class="small ? 'h-[72px] w-[120px]' : 'h-[120px] w-[200px]'" />
    <div class="max-w-full">
      <p class="font-semibold text-balance wrap-anywhere" :class="small ? 'text-body' : 'text-section'">{{ title }}</p>
      <p v-if="text" class="mx-auto mt-1 max-w-[420px] text-small text-balance text-fg-2">{{ text }}</p>
    </div>
    <slot />
  </div>
</template>

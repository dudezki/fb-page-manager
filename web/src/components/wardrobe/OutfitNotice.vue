<script setup lang="ts">
import type { OutfitDraft } from "../../composables/useOutfitDraft";

/** What the last pick replaced, with a way back (Figma 43 B). */
defineProps<{ draft: OutfitDraft }>();
const link = "shrink-0 font-medium text-accent hover:underline max-md:min-h-[44px] max-md:min-w-[44px]";
</script>

<template>
  <div role="status">
    <div v-if="draft.notice.value" class="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-md border border-line-strong px-3.5 py-2.5 text-small max-md:py-0.5">
      <span class="min-w-0 flex-1 basis-40 max-md:py-2">{{ draft.notice.value.text }}</span>
      <button type="button" :class="link" @click="draft.undo(draft.notice.value!.undo)">Undo</button>
      <button v-if="draft.notice.value.layer" type="button" :class="link" @click="draft.undo(draft.notice.value!.layer!)">Layer them</button>
    </div>
  </div>
</template>

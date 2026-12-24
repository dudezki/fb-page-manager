<script setup lang="ts">
import { computed } from "vue";
import type { Page } from "../api";

/** A post as people see it on Facebook: the Page, the first lines of the text, the picture or video (slot) and its counts. */
const props = defineProps<{ page: Page | null; time: string; text: string; counts: string[] }>();
const preview = computed(() => {
  const t = props.text;
  const more = t.length > 140;
  return { text: more ? `${t.slice(0, 140).replace(/\s+\S*$/, "")}…` : t, more };
});
</script>

<template>
  <div class="overflow-hidden rounded-lg border border-line bg-surface">
    <div class="flex items-center gap-2.5 px-3.5 py-3">
      <img v-if="page?.pictureUrl" :src="page.pictureUrl" alt="" class="size-9 rounded-full object-cover" />
      <span v-else class="size-9 rounded-full bg-raised" />
      <span class="min-w-0">
        <span class="block truncate text-small font-medium">{{ page?.name ?? "Page no longer connected" }}</span>
        <span class="block text-cap text-fg-3">{{ time }} · Public</span>
      </span>
    </div>
    <p v-if="preview.text" class="px-3.5 pb-3 text-small break-words whitespace-pre-line">
      {{ preview.text }}<span v-if="preview.more" class="text-fg-3"> See more</span>
    </p>
    <slot />
    <p v-if="counts.length" class="tnum border-b border-line px-3.5 py-2 text-cap text-fg-2">{{ counts.join(" · ") }}</p>
    <div class="flex justify-between px-3.5 py-2.5 text-cap font-medium text-fg-3" aria-hidden="true"><span>Like</span><span>Comment</span><span>Share</span></div>
  </div>
</template>

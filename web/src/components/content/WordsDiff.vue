<script setup lang="ts">
import { computed } from "vue";

/**
 * One field of AI's rewrite against what it replaces (Figma 96 A): the old words struck through, the new ones under
 * them, and Keep or Undo. A list (hashtags, tags) shows as chips: gone, new, and the ones both have.
 */
const props = defineProps<{ label: string; count?: string; before: string | string[]; after: string | string[]; disabled?: boolean }>();
defineEmits<{ keep: []; undo: [] }>();

const chips = computed(() => {
  if (!Array.isArray(props.before) || !Array.isArray(props.after)) return null;
  const has = (list: string[], x: string) => list.some((y) => y.toLowerCase() === x.toLowerCase());
  const [before, after] = [props.before, props.after];
  return [...before.filter((x) => !has(after, x)).map((text) => ({ text, was: "gone" as const })), ...after.map((text) => ({ text, was: has(before, text) ? ("same" as const) : ("new" as const) }))];
});
</script>

<template>
  <div class="min-w-0" role="group" :aria-label="`${label}: AI’s rewrite`">
    <div class="mb-1.5 flex items-baseline justify-between gap-3">
      <span class="label mb-0">{{ label }}</span>
      <span v-if="count" class="tnum text-cap text-fg-3">{{ count }}</span>
    </div>
    <div v-if="chips" class="flex min-w-0 flex-wrap items-center gap-1.5 rounded-md border border-line-strong bg-app p-1.5">
      <template v-for="c in chips" :key="`${c.was}-${c.text}`">
        <del v-if="c.was === 'gone'" class="flex h-[22px] max-w-full items-center rounded-sm bg-bad/10 px-2 text-cap font-medium text-bad"><span class="sr-only">Removed: </span><span class="truncate">{{ c.text }}</span></del>
        <ins v-else-if="c.was === 'new'" class="flex h-[22px] max-w-full items-center rounded-sm bg-ok/10 px-2 text-cap font-medium text-ok no-underline"><span class="sr-only">Added: </span><span class="truncate">{{ c.text }}</span></ins>
        <span v-else class="flex h-[22px] max-w-full items-center rounded-sm border border-line-strong bg-raised px-2 text-cap font-medium"><span class="truncate">{{ c.text }}</span></span>
      </template>
    </div>
    <div v-else class="min-w-0 rounded-md border border-line-strong bg-app px-3 py-2 text-small wrap-anywhere whitespace-pre-line max-md:text-body">
      <del v-if="before" class="block text-bad"><span class="sr-only">Was: </span>{{ before }}</del>
      <ins class="block text-ok no-underline"><span class="sr-only">Now: </span>{{ after }}</ins>
    </div>
    <p class="mt-1 flex gap-1 text-cap font-medium">
      <button type="button" class="-ml-1.5 min-h-7 rounded px-1.5 text-accent hover:underline max-md:min-h-[44px] max-md:min-w-[44px]" :disabled="disabled" :aria-label="`Keep the new ${label.toLowerCase()}`" @click="$emit('keep')">Keep</button>
      <button type="button" class="min-h-7 rounded px-1.5 text-fg-2 hover:text-fg hover:underline max-md:min-h-[44px] max-md:min-w-[44px]" :disabled="disabled" :aria-label="`Undo the new ${label.toLowerCase()}`" @click="$emit('undo')">Undo</button>
    </p>
  </div>
</template>

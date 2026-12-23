<script setup lang="ts">
/**
 * Placeholder cards for Home's strategy, line for line the size of a written recommendation (a title, two lines of
 * detail, the evidence and the confidence), so the panel keeps its size when the text arrives. `ai` draws them in the
 * AI colours, for while the strategy is being written; `minHeight` holds the size of the strategy being replaced.
 */
defineProps<{ count: number; ai?: boolean; minHeight?: number }>();
</script>

<template>
  <ol class="grid gap-3 md:grid-cols-2" :style="minHeight ? { minHeight: `${minHeight}px` } : undefined" aria-hidden="true">
    <li v-for="i in count" :key="i" class="rounded-md border border-line p-4">
      <span class="flex h-[20px] items-center"><span :class="ai ? 'ai-ghost' : 'bone'" class="h-3 w-1/2" /></span>
      <span class="mt-1 flex h-[18px] items-center"><span :class="ai ? 'ai-ghost' : 'bone'" class="h-2.5 w-full" /></span>
      <span class="flex h-[18px] items-center"><span :class="ai ? 'ai-ghost' : 'bone'" class="h-2.5 w-3/4" /></span>
      <span class="mt-3 flex h-[16px] items-center"><span :class="ai ? 'ai-ghost' : 'bone'" class="h-2.5 w-2/3" /></span>
      <span class="mt-2 flex h-[16px] items-center"><span :class="ai ? 'ai-ghost' : 'bone'" class="h-2.5 w-28" /></span>
    </li>
  </ol>
</template>

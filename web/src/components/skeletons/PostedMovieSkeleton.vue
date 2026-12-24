<script setup lang="ts">
/** A posted or scheduled movie while it loads, sized like PostedMovie. */
import Icon from "../Icon.vue";
import SkeletonRegion from "../SkeletonRegion.vue";
import BoneLine from "./BoneLine.vue";
defineProps<{ title: string; reel: boolean }>();
</script>

<template>
  <SkeletonRegion label="Loading the movie…">
    <div class="mb-3.5 border-b border-line pb-3">
      <span class="-ml-1 mb-1 inline-flex h-8 items-center gap-1 text-small text-fg-2 max-md:h-11"><Icon name="chevron-left" :size="16" /> Content</span>
      <p class="line-clamp-2 text-page font-semibold break-words">{{ title }}</p>
      <BoneLine :line="19.5" class="mt-1 w-72 max-w-full" />
    </div>
    <div class="grid grid-cols-[minmax(0,1fr)] gap-x-8 lg:grid-cols-[minmax(0,1fr)_320px]">
      <div class="min-w-0">
        <div class="flex gap-6 border-b border-line pb-3.5"><BoneLine v-for="w in ['w-24', 'w-20', 'w-28']" :key="w" :line="19.5" :class="w" /></div>
        <div class="space-y-2 py-4 max-lg:hidden">
          <h2 class="text-body font-semibold">Caption</h2>
          <BoneLine v-for="w in ['w-[90%]', 'w-[70%]', 'w-[40%]']" :key="w" :line="21" :class="w" />
        </div>
      </div>
      <aside class="min-w-0 max-lg:py-4">
        <h2 class="mb-2 text-body font-semibold">On Facebook</h2>
        <div class="overflow-hidden rounded-lg border border-line bg-surface">
          <div class="flex items-center gap-2.5 px-3.5 py-3">
            <span class="bone size-9 shrink-0 rounded-full" />
            <div><BoneLine :line="18" class="w-32" /><BoneLine :line="16" class="w-24" /></div>
          </div>
          <span class="bone mx-auto w-full rounded-none" :class="reel ? 'aspect-[9/16] max-w-[321px]' : 'aspect-video'" />
          <div class="flex justify-between px-3.5 py-2.5"><BoneLine v-for="w in ['w-6', 'w-14', 'w-8']" :key="w" :line="16" :class="w" /></div>
        </div>
      </aside>
    </div>
  </SkeletonRegion>
</template>

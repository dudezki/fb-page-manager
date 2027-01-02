<script setup lang="ts">
import SkeletonRegion from "../SkeletonRegion.vue";
import BoneLine from "./BoneLine.vue";

/** `post`: To do with its Post buttons, which has other columns (components/content/ContentList.vue). */
const props = defineProps<{ post?: boolean }>();
const cols = `grid items-center gap-x-4 ${props.post ? "grid-cols-[minmax(0,1fr)_96px_192px_96px_164px]" : "grid-cols-[minmax(0,1fr)_104px_184px_156px_104px_32px]"}`;

// Varied like real titles and thumbnails (16:9 videos, 9:16 Reels).
const rows = [
  { w: "w-[78%]", reel: false },
  { w: "w-[56%]", reel: true },
  { w: "w-[70%]", reel: false },
  { w: "w-[48%]", reel: false },
  { w: "w-[64%]", reel: true },
  { w: "w-[74%]", reel: false },
];
</script>

<template>
  <SkeletonRegion label="Loading content…">
    <!-- Desktop: the loaded list's own columns, heading line and row heights (components/content/ContentList.vue). -->
    <div class="overflow-x-auto max-md:hidden">
      <div :class="post ? 'min-w-[760px]' : 'min-w-[820px]'">
        <div :class="cols" class="border-b border-line py-2.5">
          <BoneLine v-for="w in ['w-10', 'w-8', 'w-12', 'w-14', 'w-10']" :key="w" :line="16" :class="w" /><span v-if="!post" />
        </div>
        <ul class="divide-y divide-line border-b border-line">
          <li v-for="(r, i) in rows" :key="i" :class="cols" class="py-3">
            <div class="flex min-w-0 items-center gap-3">
              <span class="bone h-12 shrink-0" :class="r.reel ? 'w-[27px]' : 'w-[85px]'" />
              <div class="min-w-0 flex-1">
                <BoneLine :line="20" :class="r.w" />
                <BoneLine :line="16" class="w-24" />
              </div>
            </div>
            <BoneLine :line="18" class="w-16 max-w-full" />
            <BoneLine :line="18" class="w-28 max-w-full" />
            <BoneLine :line="18" class="w-20 max-w-full" />
            <span v-if="post" class="flex justify-end"><span class="bone h-8 w-36 rounded-md" /></span>
            <template v-else><span class="flex"><span class="bone h-[22px] w-16 rounded-full" /></span><span /></template>
          </li>
        </ul>
      </div>
    </div>
    <!-- Phones: stacked cards, like the loaded list. -->
    <div class="space-y-3 md:hidden">
      <div v-for="(r, i) in rows.slice(0, 5)" :key="i" class="panel flex items-center gap-3 p-3">
        <span class="bone shrink-0 rounded-lg" :class="r.reel ? 'h-24 w-[54px]' : 'h-[54px] w-24'" />
        <div class="min-w-0 flex-1 space-y-1">
          <span class="flex h-[22.5px] items-center"><span class="bone h-[22px] w-16 rounded-full" /></span>
          <BoneLine :line="20" :class="r.w" />
          <BoneLine :line="16" class="w-36 max-w-full" />
          <BoneLine :line="16" class="w-24 max-w-full" />
        </div>
        <span class="size-[18px] shrink-0" />
      </div>
    </div>
  </SkeletonRegion>
</template>

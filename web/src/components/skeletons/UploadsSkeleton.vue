<script setup lang="ts">
import SkeletonRegion from "../SkeletonRegion.vue";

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
  <SkeletonRegion label="Loading uploads…">
    <div class="panel overflow-hidden">
      <div class="h-9 border-b border-line" />
      <div class="divide-y divide-line">
        <div v-for="(r, i) in rows" :key="i" class="flex items-center gap-4 px-4 py-3">
          <span class="bone h-12 shrink-0" :class="r.reel ? 'w-[27px]' : 'w-[85px]'" />
          <div class="min-w-0 flex-1">
            <span class="bone h-3.5" :class="r.w" />
            <span class="bone mt-2 h-2.5 w-28" />
          </div>
          <span class="bone h-3 w-40 max-sm:hidden" />
          <span class="bone h-3 w-24 max-md:hidden" />
          <span class="bone h-3 w-16 max-md:hidden" />
          <span class="bone h-[22px] w-20 rounded-full" />
        </div>
      </div>
    </div>
  </SkeletonRegion>
</template>

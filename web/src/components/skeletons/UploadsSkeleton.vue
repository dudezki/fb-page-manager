<script setup lang="ts">
import SkeletonRegion from "../SkeletonRegion.vue";
import BoneLine from "./BoneLine.vue";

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
    <!-- Desktop: the loaded table's own columns, header and row boxes. -->
    <div class="panel overflow-x-auto max-md:hidden">
      <table class="w-full min-w-[680px] table-fixed text-left">
        <colgroup>
          <col />
          <col class="w-48" />
          <col class="w-36" />
          <col class="w-24" />
          <col class="w-28" />
          <col class="w-10" />
        </colgroup>
        <thead class="border-b border-line text-cap text-fg-3">
          <tr>
            <th class="px-4 py-2.5 font-medium">Movie</th>
            <th class="px-3 py-2.5 font-medium">Files</th>
            <th class="px-3 py-2.5 font-medium">Page</th>
            <th class="px-3 py-2.5"><BoneLine :line="16" class="w-12" /></th>
            <th class="px-3 py-2.5 font-medium">Status</th>
            <th class="px-4 py-2.5" />
          </tr>
        </thead>
        <tbody class="divide-y divide-line">
          <tr v-for="(r, i) in rows" :key="i">
            <td class="px-4 py-3">
              <div class="flex items-center gap-3">
                <span class="bone h-12 shrink-0" :class="r.reel ? 'w-[27px]' : 'w-[85px]'" />
                <div class="min-w-0 flex-1">
                  <BoneLine :line="20" :class="r.w" />
                  <BoneLine :line="16" class="w-24" />
                </div>
              </div>
            </td>
            <td class="px-3 py-3">
              <BoneLine :line="18" class="w-32 max-w-full" />
              <BoneLine :line="16" class="w-24 max-w-full" />
            </td>
            <td class="px-3 py-3"><BoneLine :line="18" class="w-24 max-w-full" /></td>
            <td class="px-3 py-3"><BoneLine :line="18" class="w-14 max-w-full" /></td>
            <td class="px-3 py-3"><span class="bone h-[22px] w-16 rounded-full" /></td>
            <td class="px-4 py-3" />
          </tr>
        </tbody>
      </table>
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

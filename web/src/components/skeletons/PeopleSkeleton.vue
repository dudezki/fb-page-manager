<script setup lang="ts">
import SkeletonRegion from "../SkeletonRegion.vue";
import BoneLine from "./BoneLine.vue";

// The super admin's row first (two lines), then contributors: a third line for Pages and limits, and their buttons.
const rows = [
  { name: "w-28", third: false },
  { name: "w-24", third: true },
  { name: "w-32", third: true },
  { name: "w-20", third: true },
];
</script>

<template>
  <SkeletonRegion label="Loading people…">
    <div class="panel divide-y divide-line">
      <div v-for="(r, i) in rows" :key="i" class="flex flex-wrap items-start gap-x-4 gap-y-2 px-5 py-4">
        <div class="min-w-0 flex-1">
          <div class="flex items-center gap-2">
            <BoneLine :line="20" :class="r.name" />
            <span class="bone h-[19.5px] w-20 rounded-full" />
          </div>
          <BoneLine :line="18" class="w-64 max-w-full" />
          <BoneLine v-if="r.third" :line="18" class="mt-1 w-80 max-w-full" />
        </div>
        <div v-if="r.third" class="flex gap-1.5">
          <span class="bone h-8 w-[148px] rounded-md" />
          <span v-for="b in 2" :key="b" class="bone h-8 w-[116px] rounded-md" />
        </div>
      </div>
    </div>
  </SkeletonRegion>
</template>

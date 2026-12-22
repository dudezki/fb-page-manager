<script setup lang="ts">
import SkeletonRegion from "../SkeletonRegion.vue";
</script>

<template>
  <SkeletonRegion label="Loading AI spend…">
    <div class="grid border-y border-line md:grid-cols-3">
      <div v-for="i in 3" :key="i" class="p-4"><span class="bone h-7 w-24" /><span class="bone mt-2 h-3 w-36" /></div>
    </div>
    <span class="bone mt-8 h-4 w-16" />
    <span class="bone mt-4 h-[180px] w-full rounded-md max-md:hidden" />
    <div class="mt-8 divide-y divide-line border-y border-line">
      <div v-for="i in 4" :key="i" class="flex justify-between px-4 py-3.5"><span class="bone h-3.5 w-36" /><span class="bone h-3.5 w-14" /></div>
    </div>
  </SkeletonRegion>
</template>

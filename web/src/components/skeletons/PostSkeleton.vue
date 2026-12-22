<script setup lang="ts">
/** The post editor's shape while the post loads: image controls and caption on the left, the preview on the right. */
import SkeletonRegion from "../SkeletonRegion.vue";
</script>

<template>
  <SkeletonRegion label="Loading the post…">
    <div class="grid gap-x-8 gap-y-6 lg:grid-cols-[minmax(0,1fr)_320px]">
      <div class="flex min-w-0 flex-col gap-4">
        <span class="bone h-5 w-24" />
        <span class="bone h-12 w-full rounded-md" />
        <span class="bone h-20 w-full rounded-md" />
        <div class="flex gap-2"><span v-for="i in 4" :key="i" class="bone aspect-[4/5] w-[72px] rounded-md" /></div>
        <span class="bone mt-2 h-5 w-24" />
        <span class="bone h-36 w-full rounded-md" />
      </div>
      <div class="flex min-w-0 flex-col gap-3">
        <div class="flex items-center gap-2"><span class="bone size-9 rounded-full" /><span class="bone h-3.5 w-32" /></div>
        <span class="bone h-3 w-4/5" />
        <span class="bone aspect-[4/5] w-full rounded-md" />
      </div>
    </div>
  </SkeletonRegion>
</template>

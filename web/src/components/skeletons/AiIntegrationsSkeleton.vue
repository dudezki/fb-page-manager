<script setup lang="ts">
import SkeletonRegion from "../SkeletonRegion.vue";
import BoneLine from "./BoneLine.vue";

// The server address, one connected app and the first lines of the activity.
const inset = "border-b border-line px-4 lg:px-6";
</script>

<template>
  <SkeletonRegion label="Loading AI integrations…">
    <div class="border-t border-line">
      <div class="flex items-center gap-4 py-3" :class="inset"><BoneLine :line="32" class="w-72 max-w-full" /></div>
      <div class="py-3.5" :class="inset"><BoneLine :line="20" class="w-32" /></div>
      <div class="flex items-center gap-4 py-3" :class="inset">
        <span class="bone size-8 rounded-md" />
        <div class="flex-1"><BoneLine :line="20" class="w-24" /><BoneLine :line="18" class="mt-0.5 w-56 max-w-full" /></div>
      </div>
      <div class="py-3.5" :class="inset"><BoneLine :line="20" class="w-20" /></div>
      <div v-for="i in 5" :key="i" class="py-2.5" :class="inset"><BoneLine :line="20" class="w-3/5" /></div>
    </div>
  </SkeletonRegion>
</template>

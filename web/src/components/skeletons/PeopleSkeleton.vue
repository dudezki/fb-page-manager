<script setup lang="ts">
import SkeletonRegion from "../SkeletonRegion.vue";
</script>

<template>
  <SkeletonRegion label="Loading people…">
    <div class="panel divide-y divide-line">
      <div v-for="w in ['w-44', 'w-36', 'w-52', 'w-40']" :key="w" class="flex items-center gap-3.5 px-5 py-4">
        <div class="min-w-0 flex-1">
          <span class="bone h-3.5" :class="w" />
          <span class="bone mt-2 h-2.5 w-56" />
        </div>
        <span class="bone h-[22px] w-20 rounded-full" />
      </div>
    </div>
  </SkeletonRegion>
</template>

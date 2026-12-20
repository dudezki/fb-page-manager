<script setup lang="ts">
import SkeletonRegion from "../SkeletonRegion.vue";

const stats = ["Followers", "Reach, 28 days", "Views, 28 days", "Engagements, 28 days"];
const bars = [40, 62, 35, 80, 55, 90, 70, 48, 66, 100, 58, 74, 44, 85, 52, 68, 38, 76, 60, 92, 50, 72, 46, 82, 64, 56, 88, 70];
</script>

<template>
  <SkeletonRegion label="Loading the dashboard…">
    <header class="mb-6">
      <span class="bone h-6 w-64" />
      <span class="bone mt-2 h-3 w-80" />
    </header>

    <section class="panel mb-6 grid grid-cols-2 divide-line lg:grid-cols-4 lg:divide-x max-lg:gap-y-4">
      <div v-for="s in stats" :key="s" class="px-5 py-4">
        <p class="text-small text-fg-2">{{ s }}</p>
        <span class="bone mt-2 h-6 w-24" />
        <span class="bone mt-2 h-2.5 w-20" />
      </div>
    </section>

    <section class="panel mb-6 p-5">
      <h2 class="mb-4 text-section font-semibold">Strategy for this week</h2>
      <div class="grid gap-3 md:grid-cols-2">
        <div v-for="i in 2" :key="i" class="rounded-md border border-line p-4">
          <span class="bone h-3.5 w-48" />
          <span class="bone mt-3 h-2.5 w-full" />
          <span class="bone mt-2 h-2.5 w-3/4" />
        </div>
      </div>
    </section>

    <div class="grid gap-6 lg:grid-cols-[1.4fr_1fr]">
      <section class="panel p-5">
        <span class="bone mb-4 h-4 w-28" />
        <div class="flex h-[160px] items-end gap-[3px]">
          <span v-for="(h, i) in bars" :key="i" class="bone flex-1 rounded-b-none" :style="{ height: `${h}%` }" />
        </div>
      </section>
      <section class="panel p-5">
        <h2 class="mb-4 text-section font-semibold">Best times to post</h2>
        <div class="grid grid-cols-6 gap-1">
          <span v-for="i in 42" :key="i" class="bone h-6" />
        </div>
      </section>
    </div>

    <div class="mt-6 grid gap-6 lg:grid-cols-2">
      <section v-for="t in ['Top videos', 'Latest videos']" :key="t" class="panel p-5">
        <h2 class="mb-4 text-section font-semibold">{{ t }}</h2>
        <div class="space-y-3.5">
          <div v-for="i in 4" :key="i" class="flex items-center gap-3">
            <span class="bone size-10 shrink-0" />
            <div class="min-w-0 flex-1">
              <span class="bone h-3 w-full" />
              <span class="bone mt-2 h-2.5 w-28" />
            </div>
          </div>
        </div>
      </section>
    </div>
  </SkeletonRegion>
</template>

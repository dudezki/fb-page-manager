<script setup lang="ts">
import Icon from "../Icon.vue";
import SkeletonRegion from "../SkeletonRegion.vue";
</script>

<template>
  <SkeletonRegion label="Loading the movie…">
    <p class="mb-3 inline-flex items-center gap-1 text-small text-fg-3"><Icon name="chevron-left" /> Uploads</p>
    <header class="mb-6 flex items-center gap-3">
      <span class="bone h-6 w-[min(520px,60%)]" />
      <span class="bone h-[22px] w-20 rounded-full" />
    </header>
    <div class="grid gap-6 lg:grid-cols-[minmax(0,1fr)_320px]">
      <div class="space-y-6">
        <section class="panel space-y-4 p-5">
          <div>
            <p class="label">Title</p>
            <span class="bone h-9 w-full rounded-md" />
          </div>
          <div>
            <p class="label">Description</p>
            <span class="bone h-24 w-full rounded-md" />
          </div>
        </section>
        <section class="panel p-5">
          <h2 class="mb-3 text-section font-semibold">Caption</h2>
          <span class="bone h-44 w-full rounded-md" />
          <div class="mt-3 flex gap-2">
            <span v-for="w in ['w-20', 'w-24', 'w-16', 'w-28']" :key="w" class="bone h-6 rounded-full" :class="w" />
          </div>
        </section>
      </div>
      <aside class="space-y-5">
        <section class="panel p-4">
          <span class="bone aspect-video w-full rounded-md" />
          <span class="bone mt-3 h-3 w-40" />
          <div class="mt-3 grid grid-cols-3 gap-1.5">
            <span v-for="i in 3" :key="i" class="bone h-8 rounded-md" />
          </div>
        </section>
        <section class="panel space-y-2 p-4">
          <h2 class="mb-1 text-section font-semibold">When to post</h2>
          <span class="bone h-9 w-full rounded-md" />
          <span v-for="i in 3" :key="i" class="bone h-12 w-full rounded-md" />
        </section>
      </aside>
    </div>
  </SkeletonRegion>
</template>

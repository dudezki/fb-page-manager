<script setup lang="ts">
import SkeletonRegion from "../SkeletonRegion.vue";

/** Settings forms: real section titles at once, fields as bones. `tall` marks a section with a big text box. */
defineProps<{ label: string; sections: { title: string; fields?: number; tall?: boolean }[] }>();
</script>

<template>
  <SkeletonRegion :label="label">
    <div class="space-y-8">
      <section v-for="s in sections" :key="s.title" class="border-t border-line pt-8">
        <h2 class="text-section font-semibold">{{ s.title }}</h2>
        <span class="bone mt-2 h-2.5 w-72" />
        <div class="mt-4 grid max-w-[640px] gap-3 sm:grid-cols-2">
          <span v-for="i in s.fields ?? 2" :key="i" class="bone h-9 rounded-md" />
        </div>
        <span v-if="s.tall" class="bone mt-3 h-40 max-w-[640px] rounded-md" />
      </section>
    </div>
  </SkeletonRegion>
</template>

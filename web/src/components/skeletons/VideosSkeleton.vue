<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from "vue";
import SkeletonRegion from "../SkeletonRegion.vue";

/** Mirrors the Videos page: the masonry grid (same column count rule) or the list. */
const props = defineProps<{ layout: "cards" | "list"; reels?: boolean }>();
const el = ref<HTMLElement | null>(null);
const cols = ref(3);
let ro: ResizeObserver | undefined;
onMounted(() => {
  if (!el.value) return;
  const fit = (w: number) => (cols.value = Math.max(1, Math.min(5, Math.floor(w / 240))));
  fit(el.value.clientWidth);
  ro = new ResizeObserver((e) => e[0] && fit(e[0].contentRect.width));
  ro.observe(el.value);
});
onBeforeUnmount(() => ro?.disconnect());

// Videos are mostly 16:9 with the odd tall one; Reels are all tall.
const shapes = (c: number) => (props.reels ? ["aspect-[9/16]", "aspect-[9/16]"] : [["aspect-video", "aspect-[4/5]", "aspect-video"], ["aspect-[4/5]", "aspect-video", "aspect-video"], ["aspect-video", "aspect-video", "aspect-[4/5]"]][c % 3]!);
</script>

<template>
  <SkeletonRegion :label="reels ? 'Loading Reels from Facebook…' : 'Loading videos from Facebook…'">
    <div v-if="layout === 'list'" class="panel divide-y divide-line overflow-hidden">
      <div v-for="i in 6" :key="i" class="flex items-center gap-4 px-4 py-3">
        <span class="bone h-[81px] w-36 shrink-0 rounded-md" />
        <div class="min-w-0 flex-1">
          <span class="bone h-3.5" :class="['w-[70%]', 'w-[52%]', 'w-[64%]'][i % 3]" />
          <span class="bone mt-2 h-2.5 w-32" />
        </div>
        <span class="bone h-3 w-24 max-sm:hidden" />
      </div>
    </div>
    <div v-else ref="el" class="flex items-start gap-4">
      <div v-for="c in cols" :key="c" class="flex min-w-0 flex-1 flex-col gap-4">
        <div v-for="(s, i) in shapes(c - 1)" :key="i" class="panel overflow-hidden">
          <span class="bone w-full rounded-none" :class="s" />
          <div class="p-3.5">
            <span class="bone h-3 w-full" />
            <span class="bone mt-2 h-2.5 w-24" />
          </div>
        </div>
      </div>
    </div>
  </SkeletonRegion>
</template>

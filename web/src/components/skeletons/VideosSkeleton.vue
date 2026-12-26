<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from "vue";
import SkeletonRegion from "../SkeletonRegion.vue";
import BoneLine from "./BoneLine.vue";

/** Mirrors the Published pane of Content: the masonry grid (same column count rule) or the list. */
const props = defineProps<{ layout: "cards" | "list"; reels?: boolean; label?: string }>();
const el = ref<HTMLElement | null>(null);
const cols = ref(3);
let ro: ResizeObserver | undefined;
onMounted(() => {
  if (!el.value) return;
  // The same rule as fitCols in PublishedPane: phones always get two columns.
  const fit = (w: number) => (cols.value = Math.max(w >= 300 ? 2 : 1, Math.min(5, Math.floor(w / 240))));
  fit(el.value.clientWidth);
  ro = new ResizeObserver((e) => e[0] && fit(e[0].contentRect.width));
  ro.observe(el.value);
});
onBeforeUnmount(() => ro?.disconnect());

// Videos are mostly 16:9 with the odd tall one; Reels are all tall.
const shapes = (c: number) => (props.reels ? ["aspect-[9/16]", "aspect-[9/16]"] : [["aspect-video", "aspect-[4/5]", "aspect-video"], ["aspect-[4/5]", "aspect-video", "aspect-video"], ["aspect-video", "aspect-video", "aspect-[4/5]"]][c % 3]!);
</script>

<template>
  <SkeletonRegion :label="label ?? (reels ? 'Loading Reels from Facebook…' : 'Loading videos from Facebook…')">
    <div v-if="layout === 'list'" class="divide-y divide-line border-y border-line">
      <div v-for="i in 6" :key="i" class="flex items-center gap-4 px-4 py-3 max-md:items-start max-md:gap-3 max-md:px-0">
        <span class="bone h-[81px] w-36 shrink-0 max-md:h-[72px] max-md:w-32 rounded-md" />
        <div class="min-w-0 flex-1">
          <BoneLine :line="20" :class="['w-[70%]', 'w-[52%]', 'w-[64%]'][i % 3]" />
          <BoneLine :line="16" class="mt-0.5 w-48 max-w-full" />
          <BoneLine :line="16" class="w-20 md:hidden" />
          <BoneLine :line="16" class="mt-1.5 w-24" />
        </div>
        <!-- The options button's room. -->
        <span class="-mr-3 size-[44px] shrink-0 md:hidden" />
      </div>
    </div>
    <div v-else ref="el" class="flex items-start gap-4 max-md:gap-2.5">
      <div v-for="c in cols" :key="c" class="flex min-w-0 flex-1 flex-col gap-4 max-md:gap-2.5">
        <div v-for="(s, i) in shapes(c - 1)" :key="i" class="panel overflow-hidden">
          <!-- The picture is the whole card; its details lie over it. -->
          <span class="bone block min-h-[168px] w-full rounded-none" :class="s" />
        </div>
      </div>
    </div>
  </SkeletonRegion>
</template>

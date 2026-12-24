<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from "vue";
import SkeletonRegion from "../SkeletonRegion.vue";
import BoneLine from "./BoneLine.vue";

/** Mirrors the Published pane of Content: the masonry grid (same column count rule) or the list. */
const props = defineProps<{ layout: "cards" | "list"; reels?: boolean }>();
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
// The row's three actions. On phones they wrap under the row, so their words size the placeholders.
const actions = ["Upload", "Take a frame", "Generate artwork"];
</script>

<template>
  <SkeletonRegion :label="reels ? 'Loading Reels from Facebook…' : 'Loading videos from Facebook…'">
    <div v-if="layout === 'list'" class="divide-y divide-line border-y border-line">
      <div v-for="i in 6" :key="i" class="flex items-center gap-4 px-4 py-3 max-sm:flex-wrap">
        <span class="bone h-[81px] w-36 shrink-0 rounded-md" />
        <div class="min-w-0 flex-1">
          <BoneLine :line="20" :class="['w-[70%]', 'w-[52%]', 'w-[64%]'][i % 3]" />
          <BoneLine :line="16" class="mt-0.5 w-48 max-w-full" />
          <BoneLine :line="16" class="mt-1.5 w-24" />
        </div>
        <div class="flex w-full flex-wrap gap-1.5 sm:hidden">
          <span v-for="a in actions" :key="a" class="btn h-8 bg-raised text-small text-transparent"><span class="size-4 shrink-0" />{{ a }}</span>
        </div>
      </div>
    </div>
    <div v-else ref="el" class="flex items-start gap-4 max-md:gap-2.5">
      <div v-for="c in cols" :key="c" class="flex min-w-0 flex-1 flex-col gap-4 max-md:gap-2.5">
        <div v-for="(s, i) in shapes(c - 1)" :key="i" class="panel overflow-hidden">
          <span class="bone w-full rounded-none" :class="s" />
          <!-- A title of one or two lines (it clamps at three), then the type, date and length, which wrap on phones. -->
          <div class="px-3 pt-2.5 pb-3">
            <BoneLine :line="20" />
            <BoneLine v-if="(c + i) % 2" :line="20" class="w-2/3" />
            <BoneLine :line="16" class="mt-1 w-32 max-w-full" />
            <BoneLine :line="16" class="w-20 md:hidden" />
          </div>
        </div>
      </div>
    </div>
  </SkeletonRegion>
</template>

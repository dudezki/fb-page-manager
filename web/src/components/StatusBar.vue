<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from "vue";

/**
 * The docked bar of a scrolling page: status, counts, or the action that goes with them. It is pinned to the bottom of
 * the content column at full width, however short the page is, and keeps the end of the page clear of itself.
 * `above` is what it sits on top of on phones.
 */
withDefaults(defineProps<{ above?: "tabs" | "tabs-and-actions" | "nothing" }>(), { above: "tabs" });
const BOTTOM = {
  tabs: "max-md:bottom-[calc(61px+env(safe-area-inset-bottom))]",
  "tabs-and-actions": "max-md:bottom-[calc(129px+env(safe-area-inset-bottom))]",
  nothing: "max-md:bottom-0 max-md:pb-[env(safe-area-inset-bottom)]",
};

const bar = ref<HTMLElement | null>(null);
const height = ref(41); // one line of text, until measured
let sizes: ResizeObserver | undefined;
onMounted(() => {
  sizes = new ResizeObserver(() => bar.value && (height.value = bar.value.offsetHeight));
  sizes.observe(bar.value!);
});
onBeforeUnmount(() => sizes?.disconnect());
</script>

<template>
  <div :style="{ height: `${height}px` }" aria-hidden="true" />
  <footer ref="bar" class="fixed inset-x-0 z-20 border-t border-line bg-sidebar md:bottom-0 md:left-16 wide:left-[240px]" :class="BOTTOM[above]">
    <div class="mx-auto flex max-w-[1240px] flex-wrap items-center gap-x-4 gap-y-2 px-4 py-2.5 text-cap text-fg-3 md:px-6 lg:px-8"><slot /></div>
  </footer>
</template>

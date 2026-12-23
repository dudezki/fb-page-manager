<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { drawCover, readyFonts, type Design, type Picture } from "../../lib/coverText";

/** A small thumbnail drawn with some words and settings. With `view`, only the part around the words shows. */
const props = defineProps<{ picture: Picture; words: [string, string]; design: Design; reel: boolean; width: number; height: number; view?: { width: number; height: number } }>();

const el = ref<HTMLCanvasElement | null>(null);
const ready = computed(() => readyFonts.has(props.design.font));
let raf = 0;
function draw() {
  cancelAnimationFrame(raf);
  // One drawing per screen frame, however fast someone types.
  raf = requestAnimationFrame(() => {
    if (el.value && ready.value) drawCover(el.value, props.width, props.height, props.picture, props.words, props.design, props.reel, props.view);
  });
}
onMounted(draw);
watch(() => [props.picture, props.words, props.design, props.reel, props.width, props.height, ready.value], draw, { deep: 1 });
onBeforeUnmount(() => cancelAnimationFrame(raf));
</script>

<template>
  <span class="relative block size-full">
    <canvas ref="el" class="block size-full" aria-hidden="true" />
    <span v-if="!ready" class="bone absolute inset-0" />
  </span>
</template>

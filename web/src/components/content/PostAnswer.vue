<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref } from "vue";
import type { Batch } from "../../api";
import type { MovieState, Place } from "../../lib/todoApi";
import Drawer from "../Drawer.vue";
import PostAnswerBody from "./PostAnswerBody.vue";

/**
 * Where a Post button's answer shows (Figma 110 C and D): a small panel beside the button that opens where there is
 * room, or a bottom sheet on phones. Esc, a press outside, scrolling or resizing closes the panel, and focus returns
 * to the button.
 */
const props = defineProps<{ movie: Batch; state: MovieState; target: Place | "all"; anchor: HTMLElement }>();
const emit = defineEmits<{ close: []; changed: [] }>();

const sheet = window.matchMedia("(max-width: 767px)").matches;
const panel = ref<HTMLElement | null>(null);
const place = ref<Record<string, string>>({});
const WIDTH = 340;

function put() {
  const r = props.anchor.getBoundingClientRect();
  const below = window.innerHeight - r.bottom - 12;
  const up = below < 280 && r.top > below;
  place.value = {
    width: `${WIDTH}px`,
    maxHeight: `${Math.max(200, up ? r.top - 12 : below)}px`,
    ...(up ? { bottom: `${window.innerHeight - r.top + 6}px` } : { top: `${r.bottom + 6}px` }),
    right: `${Math.min(Math.max(8, document.documentElement.clientWidth - r.right), document.documentElement.clientWidth - WIDTH - 8)}px`,
  };
}
const close = () => emit("close");
const outside = (e: Event) => !panel.value?.contains(e.target as Node) && !props.anchor.contains(e.target as Node) && close();
const onScroll = (e: Event) => !panel.value?.contains(e.target as Node) && close();
const onKey = (e: KeyboardEvent) => {
  if (e.key !== "Escape") return;
  e.stopPropagation();
  close();
};
onMounted(async () => {
  if (sheet) return;
  put();
  window.addEventListener("pointerdown", outside, true);
  window.addEventListener("scroll", onScroll, true);
  window.addEventListener("resize", close);
  window.addEventListener("keydown", onKey, true); // also when focus left the panel, as after a press that disabled its button
  await nextTick();
  panel.value?.focus();
});
onBeforeUnmount(() => {
  window.removeEventListener("pointerdown", outside, true);
  window.removeEventListener("scroll", onScroll, true);
  window.removeEventListener("resize", close);
  window.removeEventListener("keydown", onKey, true);
  if (!sheet && props.anchor.isConnected && (!document.activeElement || document.activeElement === document.body || panel.value?.contains(document.activeElement))) props.anchor.focus();
});
</script>

<template>
  <Drawer v-if="sheet" open title="Post" :subtitle="movie.title" @close="close">
    <PostAnswerBody :movie="movie" :state="state" :target="target" sheet @close="close" @changed="emit('changed')" />
  </Drawer>
  <Teleport v-else to="body">
    <div
      ref="panel"
      role="dialog"
      :aria-label="`Post “${movie.title}”`"
      tabindex="-1"
      class="fade-in fixed z-[60] flex flex-col overflow-y-auto rounded-lg border border-line-strong bg-raised shadow-[0_12px_32px_-8px_rgb(0_0_0/0.6)] outline-none"
      :style="place"
    >
      <PostAnswerBody :movie="movie" :state="state" :target="target" @close="close" @changed="emit('changed')" />
    </div>
  </Teleport>
</template>

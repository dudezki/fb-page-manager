<script setup lang="ts">
import { nextTick, ref, watch } from "vue";
import type { ThumbnailChange } from "../../api";
import { boxOf } from "../../lib/thumbnailShape";
import Icon from "../Icon.vue";
import ThumbnailPicture from "./ThumbnailPicture.vue";

/** Both thumbnails of a change in full, while its row's pair is hovered or its row has keyboard focus. */
const props = defineProps<{ change: ThumbnailChange | null; anchor: HTMLElement | null; open: boolean }>();

const box = (c: ThumbnailChange, side: "before" | "after") => boxOf(c, side, "min(360px, 40vw)", "min(320px, 42vh)");

const card = ref<HTMLElement | null>(null);
const pos = ref({ left: 0, top: 0 });
watch(
  // The shapes too: a picture that loads while the card is open can change its size.
  () => [props.open, props.anchor, card.value, props.change && box(props.change, "before").width, props.change && box(props.change, "after").width] as const,
  async () => {
    if (!props.open || !props.anchor) return;
    await nextTick();
    if (!card.value) return;
    const r = props.anchor.getBoundingClientRect();
    const [w, h] = [card.value.offsetWidth, card.value.offsetHeight];
    const below = r.bottom + 8 + h <= window.innerHeight - 8;
    pos.value = { left: Math.max(8, Math.min(r.left, window.innerWidth - w - 8)), top: Math.max(8, below ? r.bottom + 8 : r.top - 8 - h) };
  },
  { flush: "post" },
);
</script>

<template>
  <Teleport to="body">
    <Transition enter-from-class="opacity-0" leave-to-class="opacity-0" enter-active-class="transition-opacity duration-[120ms] motion-reduce:transition-none" leave-active-class="transition-opacity duration-100 motion-reduce:transition-none">
      <div
        v-if="open && change"
        ref="card"
        aria-hidden="true"
        class="pointer-events-none fixed z-40 flex w-max items-center gap-2 rounded-md border border-line-strong bg-raised p-2 shadow-[0_16px_36px_-8px_rgb(0_0_0/0.55)]"
        :style="{ left: `${pos.left}px`, top: `${pos.top}px` }"
      >
        <template v-if="change.hasBefore">
          <ThumbnailPicture :key="`${change.id}-before`" :change="change" side="before" whole class="rounded-sm" :style="box(change, 'before')" />
          <Icon v-if="change.hasAfter" name="arrow-right" :size="14" class="shrink-0 text-fg-3" />
        </template>
        <ThumbnailPicture v-if="change.hasAfter" :key="`${change.id}-after`" :change="change" side="after" whole class="rounded-sm" :style="box(change, 'after')" />
      </div>
    </Transition>
  </Teleport>
</template>

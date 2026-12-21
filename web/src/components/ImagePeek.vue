<script setup lang="ts">
import { nextTick, onBeforeUnmount, ref } from "vue";

/**
 * A larger look at a small image, on mouse hover or keyboard focus. Wrap any region in <ImagePeek>; inside it, an
 * element carrying `data-peek="<image url>"` (and optionally `data-peek-label`) gets the card. One card serves the
 * whole region. It is a picture of what is already there, so it is hidden from assistive tech and takes no clicks;
 * touch screens, which have no hover, don't get it.
 */
// The card takes the image's own shape, capped so a large image is shown scaled down, never at full size.
const MAX_W = 360;
const MAX_H = 340;
const GAP = 10;
const card = ref<HTMLElement | null>(null);
const shown = ref<{ src: string; label: string } | null>(null);
const pos = ref({ left: 0, top: 0, caret: 0, below: false });
let anchor: HTMLElement | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;

const canHover = () => window.matchMedia("(hover: hover)").matches;
const target = (e: Event) => (e.target as HTMLElement | null)?.closest<HTMLElement>("[data-peek]") ?? null;

async function place() {
  if (!anchor) return;
  await nextTick();
  const r = anchor.getBoundingClientRect();
  const w = card.value?.offsetWidth ?? MAX_W;
  const h = card.value?.offsetHeight ?? MAX_H + 40;
  const left = Math.min(Math.max(8, r.left + r.width / 2 - w / 2), window.innerWidth - w - 8);
  const below = r.top - h - GAP < 8;
  pos.value = { left, top: below ? r.bottom + GAP : r.top - h - GAP, caret: Math.min(Math.max(16, r.left + r.width / 2 - left), w - 16), below };
}

function open(el: HTMLElement, wait: number) {
  if (el === anchor) return;
  clearTimeout(timer);
  anchor = el;
  timer = setTimeout(() => {
    if (anchor !== el || !el.isConnected) return;
    shown.value = { src: el.dataset.peek!, label: el.dataset.peekLabel ?? "" };
    place();
  }, wait);
}
function close() {
  clearTimeout(timer);
  anchor = null;
  shown.value = null;
}
function over(e: MouseEvent) {
  if (!canHover()) return;
  const el = target(e);
  if (el) open(el, shown.value ? 0 : 150);
  else if (anchor) close();
}
function out(e: MouseEvent) {
  // The wrapper has no box of its own (display: contents), so leaving is read from where the pointer went.
  const to = e.relatedTarget as Node | null;
  if (!to || !(e.currentTarget as HTMLElement).contains(to)) close();
}
function focusIn(e: FocusEvent) {
  const el = target(e);
  // Only for keyboard focus: a click also focuses, and the mouse already has hover.
  if (el && (e.target as HTMLElement).matches(":focus-visible")) open(el, 0);
}
onBeforeUnmount(close);
</script>

<template>
  <div class="contents" @mouseover="over" @mouseout="out" @focusin="focusIn" @focusout="close" @keydown.esc="close">
    <slot />
  </div>
  <Teleport to="body">
    <Transition
      enter-from-class="opacity-0 translate-y-1"
      leave-to-class="opacity-0"
      enter-active-class="transition duration-[120ms] ease-out motion-reduce:transition-none"
      leave-active-class="transition-opacity duration-100 motion-reduce:transition-none"
    >
      <div
        v-if="shown"
        ref="card"
        aria-hidden="true"
        class="pointer-events-none fixed z-[70] rounded-[10px] border border-line-strong bg-raised p-2 shadow-[0_16px_36px_-8px_rgb(0_0_0/0.55)]"
        :style="{ left: `${pos.left}px`, top: `${pos.top}px`, maxWidth: `min(${MAX_W + 16}px, calc(100vw - 16px))` }"
      >
        <span
          class="absolute size-2.5 rotate-45 border-line-strong bg-raised"
          :class="pos.below ? '-top-[6px] border-t border-l' : '-bottom-[6px] border-r border-b'"
          :style="{ left: `${pos.caret - 5}px` }"
        />
        <img
          :src="shown.src"
          alt=""
          class="block h-auto w-auto max-w-full rounded-md"
          :style="{ maxHeight: `${MAX_H}px`, minWidth: '120px' }"
          @load="place"
        />
        <p v-if="shown.label" class="w-0 min-w-full truncate px-1 pt-2 pb-0.5 text-cap text-fg-2">{{ shown.label }}</p>
      </div>
    </Transition>
  </Teleport>
</template>

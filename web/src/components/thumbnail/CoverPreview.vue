<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { drawCover, layoutText, readyFonts, safeArea, type Design, type Layout, type Picture } from "../../lib/coverText";

/**
 * The thumbnail as it will be saved. Drag the words to move them, or focus them and use the arrow keys (Shift: bigger steps).
 * For a Reel, the parts Facebook covers are shaded while the words move.
 */
const props = defineProps<{ picture: Picture | null; words: [string, string]; ratio: number; reel: boolean; dim?: boolean }>();
const design = defineModel<Design>({ required: true });
const emit = defineEmits<{ small: [v: boolean] }>();

const LONG = 1100; // sharp enough for the largest preview on a dense screen
const size = computed(() => (props.ratio >= 1 ? { w: LONG, h: Math.round(LONG / props.ratio) } : { w: Math.round(LONG * props.ratio), h: LONG }));
const canvas = ref<HTMLCanvasElement | null>(null);
const frame = ref<HTMLElement | null>(null);
const layout = ref<Layout | null>(null);
let raf = 0;
function draw() {
  cancelAnimationFrame(raf);
  raf = requestAnimationFrame(() => {
    if (!canvas.value || !props.picture) return;
    layout.value = drawCover(canvas.value, size.value.w, size.value.h, props.picture, props.words, design.value, props.reel);
    emit("small", !!layout.value?.small);
  });
}
onMounted(draw);
watch(() => [props.picture, props.words, props.reel, props.ratio, design.value, readyFonts.has(design.value.font)], draw, { deep: 1 });
onBeforeUnmount(() => cancelAnimationFrame(raf));

const pct = (v: number, of: number) => `${(v / of) * 100}%`;
const boxStyle = computed(() => {
  const b = layout.value?.box;
  return b && { left: pct(b.left, size.value.w), top: pct(b.top, size.value.h), width: pct(b.width, size.value.w), height: pct(b.height, size.value.h) };
});
const safe = computed(() => safeArea(props.reel));

// ---- Moving the words
const moving = ref(false);
const keyed = ref(false);
let last: { x: number; y: number } | null = null;
/** Moves by a share of the picture, stopping where the words meet its edge (so dragging back answers at once). */
function nudge(dx: number, dy: number) {
  // Measured now rather than read from the last drawing, which may be a frame behind.
  const now = readyFonts.has(design.value.font) ? layoutText(size.value.w, size.value.h, props.words, design.value, props.reel) : null;
  if (!now) return;
  const { box: b, home } = now;
  const { w, h } = size.value;
  const edge = w * 0.02;
  const lim = (v: number, lo: number, hi: number) => Math.min(Math.max(v, Math.min(lo, 0)), Math.max(hi, 0));
  design.value = {
    ...design.value,
    dx: (b.left - home.left) / w + lim(dx, (edge - b.left) / w, (w - edge - b.width - b.left) / w),
    dy: (b.top - home.top) / h + lim(dy, (edge - b.top) / h, (h - edge - b.height - b.top) / h),
  };
}
function down(e: PointerEvent) {
  if (e.button !== 0) return;
  (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  last = { x: e.clientX, y: e.clientY };
  moving.value = true;
}
// Pointer moves come faster than the screen draws, so they are added up and applied once per frame.
let pending = { x: 0, y: 0 };
let moveRaf = 0;
function move(e: PointerEvent) {
  if (!e.buttons) up();
  if (!last || !frame.value) return;
  const r = frame.value.getBoundingClientRect();
  pending = { x: pending.x + (e.clientX - last.x) / r.width, y: pending.y + (e.clientY - last.y) / r.height };
  last = { x: e.clientX, y: e.clientY };
  if (moveRaf) return;
  moveRaf = requestAnimationFrame(() => {
    moveRaf = 0;
    const p = pending;
    pending = { x: 0, y: 0 };
    nudge(p.x, p.y);
  });
}
function up() {
  last = null;
  moving.value = false;
}
onBeforeUnmount(() => cancelAnimationFrame(moveRaf));
let keyTimer: ReturnType<typeof setTimeout> | undefined;
onBeforeUnmount(() => clearTimeout(keyTimer));
function key(e: KeyboardEvent) {
  const step = e.shiftKey ? 0.05 : 0.01;
  const by: Record<string, [number, number]> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
  const d = by[e.key];
  if (!d) return;
  e.preventDefault();
  keyed.value = true;
  clearTimeout(keyTimer);
  keyTimer = setTimeout(() => (keyed.value = false), 1500);
  nudge(...d);
}
const alt = computed(() => {
  const w = props.words.map((s) => s.trim()).filter(Boolean).join(" ");
  return w ? `Thumbnail that says ${w}` : "Thumbnail without words";
});
</script>

<template>
  <div ref="frame" class="relative mx-auto overflow-hidden rounded-md bg-app" :style="{ aspectRatio: String(ratio), width: `min(100%, calc(var(--preview-h) * ${ratio}))` }">
    <canvas v-if="picture" ref="canvas" role="img" :aria-label="alt" class="block size-full transition-opacity duration-150 motion-reduce:transition-none" :class="dim && 'opacity-60'" />
    <span v-else class="bone absolute inset-0" />
    <template v-if="reel && (moving || keyed)">
      <span class="pointer-events-none absolute inset-x-0 top-0 bg-app/60" :style="{ height: `${safe.top * 100}%` }" />
      <span class="pointer-events-none absolute inset-x-0 bottom-0 grid place-items-end bg-app/75 p-2 text-center text-cap text-fg max-lg:p-1 max-lg:text-[11px] max-lg:leading-[13px]" :style="{ height: `${safe.bottom * 100}%` }">
        Keep words out of the shaded parts: Facebook puts its buttons and caption there.
      </span>
    </template>
    <button
      v-if="picture && boxStyle"
      type="button"
      class="absolute cursor-grab touch-none rounded-sm after:absolute after:-inset-2.5 active:cursor-grabbing"
      :class="moving && 'outline-1 outline-offset-4 outline-white/70'"
      :style="boxStyle"
      aria-label="Move the words"
      aria-description="Use the arrow keys. Hold Shift for bigger steps."
      @pointerdown="down"
      @pointermove="move"
      @pointerup="up"
      @pointercancel="up"
      @keydown="key"
      @blur="keyed = false"
    />
  </div>
</template>

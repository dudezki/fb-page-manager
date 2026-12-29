<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from "vue";
import type { CalendarItem } from "../lib/calendarApi";
import { muted } from "../lib/sound";
import { usePlayerStore } from "../stores/player";

/**
 * A calendar entry up close: its whole picture (or its photos as a gallery, the way Facebook lays them out) and the
 * start of the caption. Staying on a video plays it over its picture, with sound where the browser allows it. Informational only (no controls) and hidden from assistive tech: the entry itself carries the
 * same facts.
 */
const props = defineProps<{ item: CalendarItem | null; anchor: HTMLElement | null; open: boolean; meta: string; /** Asks where a video plays from; null when it can't. */ play?: (item: CalendarItem, signal: AbortSignal) => Promise<string | null> }>();

/** The widest it gets. One picture sets its own width, and the caption wraps to it; without one, the text does. */
const W = 320;
const GAP = 10;
const card = ref<HTMLElement | null>(null);
const pos = ref<{ left?: string; right?: string; top: string }>({ left: "0px", top: "0px" });

async function place() {
  if (!props.open || !props.anchor) return;
  await nextTick();
  const r = props.anchor.getBoundingClientRect();
  const h = card.value?.offsetHeight ?? 420;
  // Beside the entry where there's room, else on its other side; never off screen.
  // Pinned by the edge next to the entry, so it stays put when the picture arrives and changes the width.
  const top = `${Math.max(8, Math.min(r.top, window.innerHeight - h - 8))}px`;
  if (r.right + GAP + W <= window.innerWidth - 8) pos.value = { left: `${r.right + GAP}px`, top };
  else if (r.left - GAP - W >= 8) pos.value = { right: `${document.documentElement.clientWidth - r.left + GAP}px`, top };
  else pos.value = { left: "8px", top };
}
watch(() => [props.open, props.anchor, props.item], place, { flush: "post" });

/** The picture's own shape, once it is known: the box takes it, as large as fits, so small previews don't leave bars. */
const shape = ref<{ width: string; aspectRatio: string } | null>(null);
const broken = ref(false);
const picture = computed(() => (props.item?.images.length === 1 && !broken.value ? props.item.images[0] : null));
watch(() => props.item, () => {
  shape.value = null;
  broken.value = false;
});
const shapeOf = (w: number, h: number) =>
  w && h ? { width: `${Math.round(Math.min(W - 2, (Math.min(400, window.innerHeight * 0.6) * w) / h))}px`, aspectRatio: `${w} / ${h}` } : null;
function fit(e: Event) {
  const { naturalWidth: w, naturalHeight: h } = e.target as HTMLImageElement;
  shape.value = shapeOf(w, h);
  void place();
}
function drop() {
  broken.value = true;
  void place();
}

// ---- Staying longer plays the video ----
const PLAY_AFTER_MS = 700; // on top of the wait before the card opens
const src = ref<string | null>(null);
const playing = ref(false);
const video = ref<HTMLVideoElement | null>(null);
const player = usePlayerStore();
let timer: ReturnType<typeof setTimeout> | undefined;
let asking: AbortController | null = null;
function stop() {
  clearTimeout(timer);
  asking?.abort();
  video.value?.pause(); // at once: the card itself takes a moment to fade
  src.value = null;
  playing.value = false;
}
watch(
  () => [props.open, props.item] as const,
  ([open, item]) => {
    stop();
    const saving = (navigator as { connection?: { saveData?: boolean } }).connection?.saveData;
    if (!open || !item || item.kind === "photo" || !props.play || saving || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    timer = setTimeout(async () => {
      const mine = (asking = new AbortController());
      const url = await props.play!(item, mine.signal).catch(() => null); // no video to play: the picture stays
      if (mine.signal.aborted) return;
      src.value = url;
      await nextTick();
      const v = video.value;
      if (!v) return;
      // The sound choice of the other players; silent beside the floating player, so two never talk at once.
      v.muted = muted.value || !!player.floating;
      try {
        await v.play();
      } catch (e) {
        // Browsers refuse sound until the person has clicked something on the page.
        if (mine.signal.aborted || (e as Error).name !== "NotAllowedError") return;
        v.muted = true;
        await v.play().catch(() => undefined);
      }
    }, PLAY_AFTER_MS);
  },
);
onBeforeUnmount(stop);
/** The box takes the video's shape: its picture can have another one, or be missing. */
function started(e: Event) {
  const v = e.target as HTMLVideoElement;
  shape.value = shapeOf(v.videoWidth, v.videoHeight) ?? shape.value;
  playing.value = true;
  void place();
}

const gallery = computed(() => (props.item && props.item.images.length > 1 ? props.item.images : []));
/** Six columns: one row of two, one wide over two, two by two, or two over three. */
const tile = (n: number, of: number) => (of === 3 && n === 0 ? "col-span-6 aspect-[3/2]" : of === 5 && n > 1 ? "col-span-2 aspect-square" : of === 2 ? "col-span-3 aspect-[4/5]" : "col-span-3 aspect-square");
const caption = computed(() => {
  const i = props.item;
  if (!i) return "";
  const text = i.caption.replace(/\s+/g, " ").trim();
  return i.kind === "photo" ? text || i.title : text;
});
</script>

<template>
  <Teleport to="body">
    <Transition
      enter-from-class="opacity-0 translate-y-1"
      leave-to-class="opacity-0"
      enter-active-class="transition duration-[120ms] ease-out motion-reduce:transition-none"
      leave-active-class="transition-opacity duration-100 motion-reduce:transition-none"
    >
      <div
        v-if="open && item"
        ref="card"
        aria-hidden="true"
        class="pointer-events-none fixed z-[60] w-fit min-w-[200px] overflow-hidden rounded-[10px] border border-line-strong bg-raised shadow-[0_16px_36px_-8px_rgb(0_0_0/0.55)]"
        :style="{ ...pos, maxWidth: `${W}px`, width: gallery.length ? `${W}px` : undefined }"
      >
        <div v-if="gallery.length" :key="item.id" class="grid grid-cols-6 gap-0.5 bg-black">
          <div v-for="(src, n) in gallery" :key="src" class="relative overflow-hidden" :class="tile(n, gallery.length)">
            <img :src="src" alt="" class="size-full object-cover object-top" />
            <span v-if="n === gallery.length - 1 && item.photos > gallery.length" class="tnum absolute inset-0 grid place-items-center bg-black/55 text-section font-semibold text-white">+{{ item.photos - gallery.length }}</span>
          </div>
        </div>
        <div v-else-if="picture || src" class="relative grid place-items-center bg-black" :class="{ 'min-h-24': picture && !shape }">
          <img v-if="picture" :key="item.id" :src="picture" alt="" class="max-h-[min(400px,60vh)] max-w-[318px] object-cover" :style="shape ?? undefined" @load="fit" @error="drop" />
          <div v-else-if="shape" :style="shape" />
          <video v-if="src" ref="video" :key="src" :src="src" loop playsinline class="absolute inset-0 size-full object-contain transition-opacity duration-200 motion-reduce:transition-none" :class="{ 'opacity-0': !playing }" @playing="started" @error="stop" />
        </div>
        <div class="p-3" :class="{ 'w-0 min-w-full': gallery.length || picture || (src && shape) }">
          <p v-if="item.kind !== 'photo'" class="truncate text-small font-semibold text-fg">{{ item.title }}</p>
          <p v-if="caption" class="line-clamp-3 text-small wrap-anywhere text-fg">{{ caption }}</p>
          <p class="tnum mt-1.5 text-cap" :class="item.state === 'failed' ? 'text-bad' : 'text-fg-3'">{{ meta }}{{ item.photos > 1 ? ` · ${item.photos} photos` : "" }}</p>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>

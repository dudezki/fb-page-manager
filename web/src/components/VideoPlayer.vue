<script lang="ts">
import { ref } from "vue";

/** The sound choice, kept for the session across every player. */
const muted = ref(false);
</script>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, watch } from "vue";
import { useRoute } from "vue-router";
import { api } from "../api";
import { usePlayerStore } from "../stores/player";
import { duration } from "../format";
import Icon from "./Icon.vue";

/**
 * Plays one of the Page's videos over its thumbnail (Figma 55). It fills its parent, which must be positioned and
 * holds the thumbnail. Before play only the strip along the bottom shows: a play button and the length. Pressing it
 * asks for Facebook's link (it expires, so it is never kept), then the same strip holds pause, the time, a scrubber,
 * sound and full screen. `current` says whether this is the page's one playing video: when it turns false the video
 * stops and the thumbnail is back. `compact` leaves only the play button, for small thumbnails.
 *
 * `cover` is the edge-to-edge card (Figma 74): the video fills its box instead of fitting inside it, and the strip
 * carries the card's own details (slot `details`) and button (slot `action`) over a taller gradient. There the strip
 * also fades while the pointer rests on the video, and `quiet` tells the card, so its labels can go with it.
 * `about` replaces the length beside the play button; `playable` false leaves the details without a play button.
 *
 * The floating player (Figma 82): `float` lets this player hand its video to the floating player, which keeps it
 * playing over every page. It happens by itself when the person leaves the page while the video plays, or with the
 * Pop out button. `startAt` starts at that second; `floating` is the floating player's own copy; `bare` shows no
 * controls at all (the phone's docked bar draws its own and drives this one through what it exposes).
 */
const props = withDefaults(
  defineProps<{
    pageId: string;
    videoId: string;
    label: string;
    lengthSec: number | null;
    current: boolean;
    compact?: boolean;
    autoplay?: boolean;
    cover?: boolean;
    about?: string;
    playable?: boolean;
    float?: { tall: boolean; thumbnail: string | null };
    floating?: boolean;
    startAt?: number;
    bare?: boolean;
    /** Asks another place than the Page for the link to play (Instagram). */
    load?: (signal: AbortSignal) => Promise<{ url: string }>;
  }>(),
  { playable: true, about: undefined, float: undefined, startAt: 0, load: undefined },
);
const emit = defineEmits<{ start: []; size: [width: number, height: number]; quiet: [on: boolean]; floated: [] }>();
const player = usePlayerStore();
const route = useRoute();

type State = "idle" | "loading" | "playing" | "paused" | "failed";
const state = ref<State>("idle");
const src = ref<string | null>(null);
const video = ref<HTMLVideoElement | null>(null);
const root = ref<HTMLElement | null>(null);
const time = ref(0);
const total = ref(props.lengthSec ?? 0);
const active = computed(() => state.value === "playing" || state.value === "paused");
let ctl: AbortController | null = null;
/** The second to start from, and the page the video started on (leaving it floats the video). */
let from = props.startAt;
let origin = route.fullPath;

async function start() {
  if (state.value === "loading") return;
  // One video at a time: playing one here stops the floating player.
  if (!props.floating) player.close();
  origin = route.fullPath;
  emit("start");
  state.value = "loading";
  ctl?.abort();
  const mine = (ctl = new AbortController());
  try {
    const r = await (props.load ? props.load(mine.signal) : api.videoPlay(props.pageId, props.videoId, mine.signal));
    if (mine.signal.aborted) return;
    src.value = r.url;
    await nextTick();
    if (from > 0 && video.value) video.value.currentTime = from;
    from = 0;
    await video.value?.play();
  } catch {
    if (!mine.signal.aborted) fail();
  }
}
function fail() {
  src.value = null;
  state.value = "failed";
}
function reset() {
  ctl?.abort();
  video.value?.pause();
  src.value = null;
  time.value = 0;
  state.value = "idle";
}
watch(
  () => props.current,
  (on) => {
    if (!on && state.value !== "idle") reset();
  },
);
watch(
  () => [props.pageId, props.videoId],
  () => reset(),
);
/** Hands the video to the floating player at the second it reached. */
function popOut() {
  if (!props.float) return;
  player.float({
    pageId: props.pageId,
    videoId: props.videoId,
    label: props.label,
    lengthSec: props.lengthSec,
    tall: props.float.tall,
    thumbnail: props.float.thumbnail,
    back: origin,
    startAt: video.value?.currentTime ?? time.value,
  });
  reset();
  emit("floated");
}
onBeforeUnmount(() => {
  // Leaving the page while it plays: it carries on in the floating player. A dialog closing, or the list
  // reloading on the same page, stops it as before.
  if (props.float && state.value === "playing" && route.fullPath !== origin) popOut();
  ctl?.abort();
});
if (props.autoplay) void start();
// "Back to video": the card the floating player came from picks up where it was, whether it is still on screen
// or shows once its list has loaded.
function takeResume() {
  const r = player.resume;
  if (!props.float || !r || r.videoId !== props.videoId || !root.value) return;
  player.resume = null;
  from = r.startAt;
  root.value.scrollIntoView({ block: "center", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  void start();
}
onMounted(takeResume);
watch(() => player.resume, () => void nextTick(takeResume));

function toggle() {
  const v = video.value;
  if (!v) return void start();
  if (v.paused) void v.play().catch(fail);
  else v.pause();
}
function seek(to: number) {
  const v = video.value;
  if (!v) return;
  v.currentTime = Math.min(Math.max(0, to), total.value || v.duration || 0);
  time.value = v.currentTime;
}
function fullScreen() {
  const v = video.value as (HTMLVideoElement & { webkitEnterFullscreen?: () => void }) | null;
  if (!v) return;
  if (document.fullscreenElement) void document.exitFullscreen();
  else if (v.requestFullscreen) void v.requestFullscreen().catch(() => {});
  else v.webkitEnterFullscreen?.(); // iPhone: only the system player goes full screen
}
function onKey(e: KeyboardEvent) {
  if (!active.value || e.metaKey || e.ctrlKey || e.altKey) return;
  const onButton = (e.target as HTMLElement).tagName === "BUTTON";
  const onRange = (e.target as HTMLElement).tagName === "INPUT";
  if (e.key === " " && !onButton) toggle();
  else if (e.key === "ArrowRight" && !onRange) seek(time.value + 5);
  else if (e.key === "ArrowLeft" && !onRange) seek(time.value - 5);
  else if (e.key.toLowerCase() === "m") muted.value = !muted.value;
  else if (e.key.toLowerCase() === "f") fullScreen();
  else return;
  e.preventDefault();
}

// The controls stay while the pointer is over the player or focus is inside, and fade 2 s after it leaves.
const awake = ref(true);
let nap: ReturnType<typeof setTimeout> | undefined;
function wake(stay = false) {
  clearTimeout(nap);
  awake.value = true;
  if (!stay) nap = setTimeout(() => (awake.value = false), 2000);
}
onBeforeUnmount(() => clearTimeout(nap));
const shown = computed(() => state.value !== "playing" || awake.value);
watch(shown, (on) => emit("quiet", !on));

/** A tap that only brings the hidden controls back must not also pause the video or press what appears under it. */
let tapWoke = false;
function onEnter(e: PointerEvent) {
  tapWoke = e.pointerType === "touch" && !shown.value;
  wake(!props.cover);
}
function onTap(e: MouseEvent) {
  if (!tapWoke) return;
  tapWoke = false;
  e.stopPropagation();
  e.preventDefault();
}
/** On a covered card only keyboard focus holds the controls: a click leaves focus behind and would keep them up. */
const onFocus = (e: FocusEvent) => wake(!props.cover || (e.target as HTMLElement).matches(":focus-visible"));
const played = computed(() => (total.value ? Math.min(100, (time.value / total.value) * 100) : 0));
defineExpose({ toggle, fullScreen, seek, start, state, time, total, video });
</script>

<template>
  <div
    ref="root"
    class="group/player absolute inset-0"
    :class="active ? '' : 'pointer-events-none'"
    @keydown="onKey"
    @pointerenter="onEnter"
    @pointermove="wake(!cover)"
    @pointerleave="wake()"
    @click.capture="onTap"
    @focusin="onFocus"
    @focusout="wake()"
  >
    <video
      v-if="src"
      ref="video"
      :src="src"
      :muted="muted"
      playsinline
      preload="auto"
      :disablepictureinpicture="!!float || floating"
      class="absolute inset-0 size-full bg-black"
      :class="cover ? 'object-cover [&:fullscreen]:object-contain' : 'object-contain'"
      :aria-label="label"
      @click="bare || toggle()"
      @playing="src && ((state = 'playing'), wake())"
      @pause="state = active ? 'paused' : state"
      @ended="active && ((state = 'paused'), wake(true))"
      @timeupdate="time = video?.currentTime ?? 0"
      @durationchange="total = Number.isFinite(video?.duration) && video!.duration > 0 ? video!.duration : total"
      @loadedmetadata="video?.videoWidth && emit('size', video.videoWidth, video.videoHeight)"
      @error="fail"
    />

    <!-- The strip: one line on wide thumbnails; on phones the scrubber and the time take their own line above 44px controls. -->
    <div
      v-if="!bare && (!compact || active || state === 'failed')"
      class="absolute inset-x-0 bottom-0 text-cap text-white transition-opacity duration-200 motion-reduce:transition-none"
      :class="[
        cover ? 'cover-strip px-3 pb-2.5 max-md:px-2.5' : 'pointer-events-auto bg-linear-to-t from-black/80 to-transparent px-1.5 pt-4 pb-1',
        shown ? 'opacity-100' : cover ? 'opacity-0 has-focus-visible:opacity-100' : 'opacity-0 focus-within:opacity-100',
      ]"
    >
      <slot name="details" :active="active" />
      <div v-if="playable || $slots.action" class="flex flex-wrap items-center gap-x-1" :class="cover && ['mt-2', shown && 'pointer-events-auto']">
        <template v-if="active">
          <input
            type="range"
            min="0"
            :max="total || 0"
            step="0.1"
            :value="time"
            class="scrub order-first h-5 min-w-0"
            :class="floating ? 'mx-1 basis-full' : 'mx-2 basis-[calc(100%-60px)] md:order-none md:mx-1 md:flex-1 md:basis-0'"
            :style="{ '--played': `${played}%` }"
            aria-label="Position"
            :aria-valuetext="`${duration(time)} of ${duration(total)}`"
            @input="seek(Number(($event.target as HTMLInputElement).value))"
          />
          <button type="button" class="ctl -order-1" :aria-label="state === 'playing' ? 'Pause' : 'Play'" @click="toggle">
            <Icon :name="state === 'playing' ? 'pause' : 'play'" :size="18" :class="state === 'playing' ? '' : 'fill-current'" />
          </button>
          <span class="tnum px-0.5 max-md:order-first max-md:w-[40px] max-md:text-right md:-order-1">{{ duration(Math.floor(time)) }}</span>
          <span class="tnum px-0.5 text-white/80 max-md:hidden">{{ duration(total) }}</span>
          <button type="button" class="ctl max-md:ml-auto" :class="floating && 'ml-auto'" :aria-label="muted ? 'Turn sound on' : 'Turn sound off'" :aria-pressed="muted" @click="muted = !muted">
            <Icon :name="muted ? 'volume-off' : 'volume'" :size="18" />
          </button>
          <button v-if="float && !floating" type="button" class="ctl" aria-label="Pop out: keep playing in a corner" title="Pop out" @click="popOut"><Icon name="pop-out" :size="18" /></button>
          <button type="button" class="ctl" aria-label="Full screen" @click="fullScreen"><Icon name="maximize" :size="18" /></button>
        </template>
        <template v-else-if="state === 'failed'">
          <span class="flex min-h-8 min-w-0 flex-1 items-center gap-1.5 px-1 max-md:min-h-[44px]" role="alert">
            <Icon name="alert" :size="14" class="text-bad" /><span class="truncate">Couldn't play this video.</span>
          </span>
          <button type="button" class="h-8 shrink-0 px-2 font-medium underline underline-offset-2 max-md:h-[44px]" @click="start">Try again</button>
        </template>
        <template v-else>
          <button
            v-if="playable"
            type="button"
            class="ctl border border-white/25 bg-black/55"
            :disabled="state === 'loading'"
            :aria-label="state === 'loading' ? `Getting ${label}` : `Play ${label}`"
            @click="start"
          >
            <span v-if="state === 'loading'" class="size-[18px] animate-spin rounded-full border-2 border-white/30 border-t-white motion-reduce:animate-none" />
            <Icon v-else name="play" :size="18" class="fill-current" />
          </button>
          <span v-if="state === 'loading'" class="px-1" role="status">{{ floating && startAt > 1 ? `Picking up at ${duration(Math.floor(startAt))}…` : "Getting the video…" }}</span>
          <span v-else-if="about" class="tnum px-1" :class="$slots.action && 'max-md:hidden'">{{ about }}</span>
          <span v-else-if="lengthSec" class="tnum px-1">{{ duration(lengthSec) }}</span>
          <slot name="action" />
        </template>
      </div>
    </div>

    <!-- Small thumbnails: the play button alone. -->
    <button
      v-else-if="!bare"
      type="button"
      class="ctl pointer-events-auto absolute bottom-1.5 left-1.5 border border-white/25 bg-black/55 text-white"
      :aria-label="`Play ${label}`"
      @click="emit('start')"
    >
      <Icon name="play" :size="18" class="fill-current" />
    </button>
  </div>
</template>

<style scoped>
@reference "../style.css";
.ctl {
  @apply grid size-[32px] shrink-0 place-items-center rounded-full outline-offset-2 hover:bg-white/15 max-md:size-[44px];
}
/* Dark behind the words, then clear. The words start about a third of the way up, where it is already dark enough for them. */
.cover-strip {
  padding-top: var(--strip-top, 80px);
  background: linear-gradient(to top, rgb(0 0 0 / 0.92), rgb(0 0 0 / 0.82) 40%, rgb(0 0 0 / 0.68) 65%, transparent);
}
@media (width < 48rem) {
  .cover-strip {
    padding-top: var(--strip-top, 56px);
  }
}
.scrub {
  appearance: none;
  background: transparent;
  cursor: pointer;
}
.scrub::-webkit-slider-runnable-track {
  height: 4px;
  border-radius: 2px;
  background: linear-gradient(to right, var(--color-accent) var(--played), rgb(255 255 255 / 0.3) var(--played));
}
.scrub::-moz-range-track {
  height: 4px;
  border-radius: 2px;
  background: linear-gradient(to right, var(--color-accent) var(--played), rgb(255 255 255 / 0.3) var(--played));
}
.scrub::-webkit-slider-thumb {
  appearance: none;
  width: 12px;
  height: 12px;
  margin-top: -4px;
  border-radius: 50%;
  background: #fff;
}
.scrub::-moz-range-thumb {
  width: 12px;
  height: 12px;
  border: 0;
  border-radius: 50%;
  background: #fff;
}
</style>

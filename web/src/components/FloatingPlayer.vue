<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from "vue";
import { useRouter } from "vue-router";
import { duration } from "../format";
import { usePlayerStore, type Corner } from "../stores/player";
import Icon from "./Icon.vue";
import VideoPlayer from "./VideoPlayer.vue";

/**
 * The floating player (Figma 82). It lives in the app's frame, outside the pages, so the video keeps playing while
 * the person moves around. On a computer it floats in a corner (drag it to another corner) and can leave the browser
 * in its own always-on-top window (Document Picture-in-Picture, where the browser has it). On a phone it docks as a
 * bar above the tabs; tapping the bar opens the video full screen.
 */
const props = defineProps<{ aboveTabs: boolean }>();
const player = usePlayerStore();
const router = useRouter();
const v = computed(() => player.floating);

const desktop = ref(matchMedia("(min-width: 768px)").matches);
const mq = matchMedia("(min-width: 768px)");
const onMq = (e: MediaQueryListEvent) => (desktop.value = e.matches);
mq.addEventListener("change", onMq);
onBeforeUnmount(() => mq.removeEventListener("change", onMq));

type Exposed = { toggle: () => void; fullScreen: () => void; start: () => Promise<void>; state: string; time: number; total: number };
const vp = ref<Exposed | null>(null);
const playing = computed(() => vp.value?.state === "playing");
// Crossing the phone/computer width rebuilds the player: it carries on from where it is, not where it was floated.
watch(desktop, () => {
  if (player.floating && vp.value?.time) player.floating.startAt = vp.value.time;
}, { flush: "pre" });
const progress = computed(() => (vp.value?.total ? Math.min(100, (vp.value.time / vp.value.total) * 100) : 0));
const reduce = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

// ---- Back and close ------------------------------------------------------------------
async function back() {
  const at = vp.value?.time ?? 0;
  closeWindow();
  const to = player.handBack(at);
  if (to) await router.push(to);
}
function close() {
  closeWindow();
  player.close();
}

// ---- Its own window (Document Picture-in-Picture) ------------------------------------
type PipApi = { requestWindow: (o: { width: number; height: number }) => Promise<Window> };
const pipApi = (window as unknown as { documentPictureInPicture?: PipApi }).documentPictureInPicture;
const canPop = computed(() => !!pipApi && desktop.value);
const stage = ref<HTMLElement | null>(null);
const home = ref<HTMLElement | null>(null);
const popped = ref(false);
let pipWin: Window | null = null;

async function popOut() {
  if (!pipApi || !stage.value || popped.value) return;
  const box = stage.value.getBoundingClientRect();
  let win: Window;
  try {
    win = await pipApi.requestWindow({ width: Math.round(box.width * 1.25), height: Math.round(box.height * 1.25) });
  } catch {
    return; // refused (no click, or the browser said no): it stays in the corner
  }
  // The window starts empty: give it the app's styles, then move the player in. Vue keeps driving it there.
  for (const sheet of Array.from(document.styleSheets)) {
    try {
      const style = win.document.createElement("style");
      style.textContent = Array.from(sheet.cssRules, (r) => r.cssText).join("\n");
      win.document.head.append(style);
    } catch {
      if (sheet.href) {
        const link = win.document.createElement("link");
        link.rel = "stylesheet";
        link.href = sheet.href;
        win.document.head.append(link);
      }
    }
  }
  win.document.title = v.value?.label ?? "Video";
  win.document.body.className = "m-0 bg-black";
  win.document.body.append(stage.value);
  pipWin = win;
  popped.value = true;
  win.addEventListener("pagehide", () => {
    // Closed by the person or by us: the player comes back to the corner, still playing.
    if (stage.value && home.value) home.value.append(stage.value);
    popped.value = false;
    pipWin = null;
  });
}
function closeWindow() {
  pipWin?.close();
}
// Another video started in a card, or signing out: the window goes too.
watch(v, (now) => !now && closeWindow());
onBeforeUnmount(closeWindow);

// ---- Corners and dragging (computer) --------------------------------------------------
const box = ref<HTMLElement | null>(null);
const drag = ref<{ x: number; y: number; sx: number; sy: number; id: number } | null>(null);
const flip = ref<{ x: number; y: number } | null>(null);
const POS: Record<Corner, string> = {
  br: "right-6 bottom-6",
  bl: "left-[264px] bottom-6",
  tr: "right-6 top-[72px]",
  tl: "left-[264px] top-[72px]",
};
function onDown(e: PointerEvent) {
  if (e.button !== 0 || popped.value || (e.target as HTMLElement).closest("button, input, a")) return;
  drag.value = { x: 0, y: 0, sx: e.clientX, sy: e.clientY, id: e.pointerId };
  // Followed at window level, so a fast flick that leaves the player is still a drag.
  window.addEventListener("pointermove", onMove);
  window.addEventListener("pointerup", onUp);
  window.addEventListener("pointercancel", onCancel);
}
/** The browser's own drag of the picture would cancel ours; controls keep their normal press. */
function noNativeDrag(e: MouseEvent) {
  if (!(e.target as HTMLElement).closest("button, input, a")) e.preventDefault();
}
function stopFollowing() {
  window.removeEventListener("pointermove", onMove);
  window.removeEventListener("pointerup", onUp);
  window.removeEventListener("pointercancel", onCancel);
}
function onCancel() {
  stopFollowing();
  drag.value = null;
}
onBeforeUnmount(stopFollowing);
function onMove(e: PointerEvent) {
  const d = drag.value;
  if (!d || e.pointerId !== d.id) return;
  d.x = e.clientX - d.sx;
  d.y = e.clientY - d.sy;
}
async function onUp(e: PointerEvent) {
  const d = drag.value;
  if (!d || e.pointerId !== d.id || !box.value) return;
  stopFollowing();
  drag.value = null;
  // A press that barely moved is a click: it still pauses or plays the video.
  if (Math.hypot(d.x, d.y) <= 6) return;
  // A real drag must not also count as a click on the video under the pointer.
  const eat = (c: MouseEvent) => (c.stopPropagation(), c.preventDefault());
  window.addEventListener("click", eat, { capture: true, once: true });
  setTimeout(() => window.removeEventListener("click", eat, { capture: true }), 0);
  const before = box.value.getBoundingClientRect();
  const cx = before.left + before.width / 2;
  const cy = before.top + before.height / 2;
  player.setCorner(`${cy < innerHeight / 2 ? "t" : "b"}${cx < innerWidth / 2 ? "l" : "r"}` as Corner);
  if (reduce()) return;
  // Glide from where it was dropped into the corner.
  await nextTick();
  const after = box.value.getBoundingClientRect();
  flip.value = { x: before.left - after.left, y: before.top - after.top };
  requestAnimationFrame(() => requestAnimationFrame(() => (flip.value = null)));
}
const boxStyle = computed(() => {
  const d = drag.value;
  if (d) return { transform: `translate(${d.x}px, ${d.y}px)`, transition: "none" };
  if (flip.value) return { transform: `translate(${flip.value.x}px, ${flip.value.y}px)`, transition: "none" };
  return undefined;
});

const timeText = computed(() => `${duration(Math.floor(vp.value?.time ?? 0))} / ${duration(Math.floor(vp.value?.total || v.value?.lengthSec || 0))}`);
</script>

<template>
  <template v-if="v">
    <!-- Computer: a corner of the screen. -->
    <div
      v-if="desktop"
      ref="box"
      class="fixed z-40 touch-none transition-transform duration-200 ease-out select-none motion-reduce:transition-none"
      :class="[POS[player.corner], drag ? 'cursor-grabbing' : 'cursor-grab']"
      :style="boxStyle"
      role="region"
      :aria-label="`Floating player: ${v.label}`"
      @pointerdown="onDown"
      @mousedown="noNativeDrag"
      @dragstart.prevent
    >
      <div ref="home">
        <div
          ref="stage"
          :key="v.videoId"
          class="group/float relative overflow-hidden bg-black"
          :class="popped ? 'h-dvh w-screen' : ['rounded-xl border border-white/10 shadow-[0_14px_40px_-10px_rgb(0_0_0/0.75)]', v.tall ? 'h-[384px] w-[216px]' : 'h-[216px] w-[384px]']"
          :style="{ '--strip-top': '48px' }"
        >
          <img v-if="v.thumbnail" :src="v.thumbnail" alt="" draggable="false" class="absolute inset-0 size-full object-cover" />
          <VideoPlayer
            ref="vp"
            cover
            floating
            autoplay
            current
            :page-id="v.pageId"
            :video-id="v.videoId"
            :label="v.label"
            :length-sec="v.lengthSec"
            :start-at="v.startAt"
          >
            <template #details>
              <p class="line-clamp-1 text-small font-medium" :title="v.label">{{ v.label }}</p>
            </template>
          </VideoPlayer>
          <div
            class="absolute top-2 right-2 flex gap-1.5 transition-opacity duration-200 motion-reduce:transition-none hoverable:opacity-0 hoverable:group-hover/float:opacity-100 hoverable:group-focus-within/float:opacity-100"
            :class="!playing && 'hoverable:!opacity-100'"
          >
            <button type="button" class="fbtn" aria-label="Back to video" title="Back to video" @click="back"><Icon name="arrow-up-left" :size="16" /></button>
            <button v-if="canPop && !popped" type="button" class="fbtn" aria-label="Pop out into its own window" title="Pop out" @click="popOut"><Icon name="pop-out" :size="16" /></button>
            <button type="button" class="fbtn" aria-label="Close the player" title="Close" @click="close"><Icon name="x" :size="16" /></button>
          </div>
        </div>
      </div>
      <!-- While it plays in its own window, the corner keeps a note. -->
      <div v-if="popped" class="flex items-center gap-2.5 rounded-xl border border-line-strong bg-raised py-2 pr-2 pl-3 text-small text-fg-2 shadow-[0_12px_32px_-8px_rgb(0_0_0/0.6)]" role="status">
        <Icon name="pop-out" :size="16" class="text-fg-3" /> Playing in its own window
        <button type="button" class="btn btn-secondary h-8 px-2.5 text-cap" @click="closeWindow">Bring back</button>
      </div>
    </div>

    <!-- Phone: a bar above the tabs. -->
    <div
      v-else
      class="fixed inset-x-2 z-40 overflow-hidden rounded-xl border border-line-strong bg-raised shadow-[0_8px_24px_-6px_rgb(0_0_0/0.6)]"
      :class="props.aboveTabs ? 'bottom-[calc(76px+env(safe-area-inset-bottom))]' : 'bottom-[calc(8px+env(safe-area-inset-bottom))]'"
      role="region"
      :aria-label="`Floating player: ${v.label}`"
    >
      <div class="flex items-center">
        <button type="button" class="flex min-w-0 flex-1 items-center gap-3 text-left" :aria-label="`Open ${v.label} full screen`" @click="vp?.fullScreen()">
          <span class="relative shrink-0 overflow-hidden bg-black" :class="v.tall ? 'h-16 w-9' : 'h-[54px] w-24'">
            <img v-if="v.thumbnail" :src="v.thumbnail" alt="" class="absolute inset-0 size-full object-cover" />
            <VideoPlayer
              ref="vp"
              bare
              floating
              autoplay
              current
              :page-id="v.pageId"
              :video-id="v.videoId"
              :label="v.label"
              :length-sec="v.lengthSec"
              :start-at="v.startAt"
            />
          </span>
          <span class="min-w-0 py-2">
            <span class="block truncate text-small font-medium text-fg">{{ v.label }}</span>
            <span class="tnum block text-cap text-fg-3">
              <template v-if="vp?.state === 'loading'">{{ v.startAt > 1 ? `Picking up at ${duration(Math.floor(v.startAt))}…` : "Getting the video…" }}</template>
              <template v-else-if="vp?.state === 'failed'"><span class="text-bad">Couldn't keep playing.</span></template>
              <template v-else>{{ timeText }}</template>
            </span>
          </span>
        </button>
        <button v-if="vp?.state === 'failed'" type="button" class="grid size-11 shrink-0 place-items-center text-small font-medium" @click="vp?.start()">Retry</button>
        <button v-else type="button" class="grid size-11 shrink-0 place-items-center text-fg" :aria-label="playing ? 'Pause' : 'Play'" @click="vp?.toggle()">
          <Icon :name="playing ? 'pause' : 'play'" :size="20" :class="!playing && 'fill-current'" />
        </button>
        <button type="button" class="mr-1 grid size-11 shrink-0 place-items-center text-fg-3" aria-label="Close the player" @click="close"><Icon name="x" :size="20" /></button>
      </div>
      <div class="absolute inset-x-0 bottom-0 h-0.5 bg-hover" aria-hidden="true"><div class="h-full bg-accent" :style="{ width: `${progress}%` }" /></div>
    </div>
  </template>
</template>

<style scoped>
@reference "../style.css";
.fbtn {
  @apply grid size-[30px] place-items-center rounded-full bg-black/55 text-white outline-offset-2 hover:bg-black/75;
}
</style>

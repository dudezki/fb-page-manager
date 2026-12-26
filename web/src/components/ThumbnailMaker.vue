<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, useId, watch } from "vue";
import type { PostFormat } from "../api";
import type { AlsoYouTube as Also } from "../composables/useAlsoYouTube";
import AlsoYouTube from "./AlsoYouTube.vue";
import { canvasJpeg, fileToCanvas } from "../lib/cropImage";
import {
  COLORS,
  drawCover,
  FONT_IDS,
  FONTS,
  fontCss,
  isKnown,
  loadFont,
  MAX_LINE,
  newDesign,
  outputSize,
  readyFonts,
  sameDesign,
  splitTitle,
  STYLE_IDS,
  STYLES,
  styleSettings,
  type Design,
  type FontId,
  type Picture,
  type StyleId,
} from "../lib/coverText";
import { openVideo, UnreadableVideo, type OpenVideo } from "../lib/videoFrames";
import { useAppStore } from "../stores/app";
import CoverSample from "./thumbnail/CoverSample.vue";
import PicturePanel from "./thumbnail/PicturePanel.vue";
import Drawer from "./Drawer.vue";
import Icon from "./Icon.vue";

/**
 * Makes a thumbnail in the browser (Figma 66): a frame of the video or an image, with up to two lines of words.
 * Style, font, setup and alignment are tabs of one lookup. Hands back one JPEG; the page decides where it goes.
 * The text setup starts from the person's default for the Page, if they saved one (Figma 75).
 * Everything stays as it was left while the page is open, so it can be opened again to change.
 */
const props = defineProps<{
  /** Object URL of the chosen file, or the stored movie's address. */
  videoSrc: string | null;
  videoSize: { width: number | null; height: number | null };
  format: PostFormat;
  title: string;
  /** Whose default text setup to start from and save to. */
  page?: { id: string; name: string } | null;
  saving?: boolean;
  error?: string | null;
  subtitle?: string;
  /** `videoSize` is only a guess: open the video to learn its shape, even for an uploaded image. */
  measure?: boolean;
  /** Something to know before using it. */
  note?: string;
  /** What has worked before, in one line. */
  tip?: string;
  useLabel?: string;
  savingLabel?: string;
  /** Offers another way to a frame when the video can't be shown; emits "other". */
  other?: string;
  /** The checkbox for the video's YouTube copy. */
  also?: Also;
}>();
const open = defineModel<boolean>("open", { required: true });
const emit = defineEmits<{ use: [jpeg: Blob, source: "frame" | "upload", worded: boolean]; other: [] }>();

const seen = shallowRef<{ width: number; height: number } | null>(null); // the opened video's own size
const reel = computed(() => props.format === "reel");
// The video's own shape. Until there is one, the shape Facebook shows for this kind of post.
const ratio = computed(() => {
  const { width, height } = seen.value ?? props.videoSize;
  return width && height ? width / height : reel.value ? 9 / 16 : 16 / 9;
});

// ---- Picture: a frame of the video, or an image ------------------------------------------
const source = ref<"frame" | "upload">("frame");
const framePic = shallowRef<Picture | null>(null);
const imagePic = shallowRef<Picture | null>(null);
const picture = computed(() => (source.value === "frame" ? framePic.value : imagePic.value));
const asPicture = (c: HTMLCanvasElement): Picture => ({ image: c, width: c.width, height: c.height });
/** A small copy for the samples: twenty of them are redrawn on every key press. */
const samplePic = computed(() => {
  const p = picture.value;
  if (!p) return null;
  const k = Math.min(1, 560 / Math.max(p.width, p.height));
  const c = document.createElement("canvas");
  c.width = Math.round(p.width * k);
  c.height = Math.round(p.height * k);
  c.getContext("2d")!.drawImage(p.image, 0, 0, c.width, c.height);
  return asPicture(c);
});

const STILLS = 9;
const video = shallowRef<OpenVideo | null>(null);
const stills = ref<string[]>([]);
const time = ref(0);
const frameLoading = ref(false);
const slow = ref(false); // only say "loading" when it takes long enough to notice
const problem = ref<"unreadable" | "failed" | null>(null);
const pictureError = ref<string | null>(null);
let session = 0; // a new video makes everything still running for the old one stale
let wanted: number | null = null;
let slowTimer: ReturnType<typeof setTimeout> | undefined;

function closeVideo() {
  session++;
  video.value?.close();
  video.value = null;
  stills.value = [];
  framePic.value = null;
  problem.value = null;
  wanted = null;
  frameLoading.value = slow.value = false;
  clearTimeout(slowTimer);
}

let opening: string | null = null;
let resumeAt: number | null = null; // the moment to come back to after a failed load
async function startVideo() {
  if (!props.videoSrc || video.value || opening === props.videoSrc) return;
  const src = (opening = props.videoSrc);
  const mine = ++session;
  problem.value = null;
  try {
    const v = await openVideo(src);
    if (mine !== session) return v.close();
    video.value = v;
    seen.value = { width: v.width, height: v.height };
    time.value = resumeAt ?? Math.round(v.duration * 0.3 * 10) / 10; // the very start is often black
    resumeAt = null;
    void showFrame(time.value);
    void loadStills(src, mine);
  } catch (e) {
    if (mine === session) problem.value = e instanceof UnreadableVideo ? "unreadable" : "failed";
  } finally {
    if (opening === src) opening = null;
  }
}

/** Shows the frame at `sec`. While one loads, only the latest wish is kept. */
async function showFrame(sec: number) {
  wanted = sec;
  const v = video.value;
  if (!v || frameLoading.value) return;
  const mine = session;
  frameLoading.value = true;
  slowTimer = setTimeout(() => (slow.value = true), 300);
  try {
    while (wanted !== null) {
      const t: number = wanted;
      wanted = null;
      let c: HTMLCanvasElement;
      try {
        c = await v.frameAt(t);
      } catch {
        if (mine !== session) return;
        if (wanted !== null) continue; // someone already moved on to another moment
        // Never leave the previous frame under the new time: start over with this moment.
        closeVideo();
        resumeAt = t;
        problem.value = "failed";
        return;
      }
      if (mine !== session) return;
      framePic.value = asPicture(c);
    }
  } finally {
    if (mine === session) {
      clearTimeout(slowTimer);
      frameLoading.value = slow.value = false;
    }
  }
}
watch(time, (t) => void showFrame(t));

/** The strip's stills come from a second copy of the video, so they never hold up the frame being chosen. */
async function loadStills(src: string, mine: number) {
  let v: OpenVideo | null = null;
  try {
    v = await openVideo(src);
    for (let i = 0; i < STILLS && mine === session; i++) {
      const c = await v.frameAt(((i + 0.5) / STILLS) * v.duration, 160);
      if (mine === session) stills.value = [...stills.value, c.toDataURL("image/jpeg", 0.7)];
    }
  } catch {
    // The strip stays plain; choosing a moment still works.
  } finally {
    v?.close();
  }
}

const fileInput = ref<HTMLInputElement | null>(null);
/** Takes an image. False when it can't be used; the reason shows in the drawer. */
async function setImage(file: File | undefined) {
  if (fileInput.value) fileInput.value.value = "";
  if (!file) return false;
  pictureError.value = null;
  try {
    imagePic.value = asPicture(await fileToCanvas(file, 2560));
    source.value = "upload";
    return true;
  } catch (e) {
    pictureError.value = e instanceof Error ? e.message : String(e);
    return false;
  }
}
function useFrame() {
  source.value = "frame";
  pictureError.value = null;
  void startVideo();
}

// ---- Words -------------------------------------------------------------------------------
const first = ref("");
const second = ref("");
const touched = ref(false); // until someone types, the words follow the title
const words = computed<[string, string]>(() => [first.value, second.value]);
const hasWords = computed(() => words.value.some((w) => w.trim()));
function fromTitle() {
  [first.value, second.value] = splitTitle(props.title);
  touched.value = false;
}
function noText() {
  first.value = second.value = "";
  touched.value = true;
}
watch(
  () => props.title,
  () => !touched.value && fromTitle(),
  { immediate: true },
);
const small = ref(false);

// ---- Lookup ------------------------------------------------------------------------------
const TABS = ["Style", "Font", "Setup", "Alignment"] as const;
const tab = ref<(typeof TABS)[number]>("Style");

const LAST_STYLE = "thumbnailStyle";
function lastStyle(): StyleId {
  const s = localStorage.getItem(LAST_STYLE) as StyleId | null;
  return s && STYLE_IDS.includes(s) ? s : "headline";
}

/** This person's defaults: the Page's own, or else the one they saved last on another Page. */
const store = useAppStore();
const defaults = computed(() => (store.me?.thumbnailDefaults ?? []).filter((d) => isKnown(d.design)));
const pageDefault = computed(() => defaults.value.find((d) => d.pageId === props.page?.id)?.design ?? null);
const startDesign = (): Design => pageDefault.value ?? defaults.value[0]?.design ?? newDesign(lastStyle());
let started = startDesign();
const design = ref<Design>(started);
let used = false; // a thumbnail was made with this design, so it stays for editing
// Another Page chosen, or a default saved elsewhere: follow it until someone changes something here.
watch([() => props.page?.id, defaults], () => {
  if (used || !sameDesign(design.value, started)) return;
  design.value = started = startDesign();
  if (open.value) void withFont(design.value.font, () => undefined);
});

const isDefault = computed(() => !!pageDefault.value && sameDesign(design.value, pageDefault.value));
const defaultState = ref<"idle" | "saving" | "failed">("idle");
const statusLine = ref<HTMLElement | null>(null);
watch([design, () => props.page?.id], () => defaultState.value === "failed" && (defaultState.value = "idle"));
async function saveDefault() {
  if (!props.page || defaultState.value === "saving") return;
  defaultState.value = "saving";
  try {
    await store.saveThumbnailDefault(props.page.id, { ...design.value });
    defaultState.value = "idle";
    await keepFocus();
  } catch {
    defaultState.value = "failed";
  }
}
function backToDefault() {
  const d = pageDefault.value;
  if (d) void withFont(d.font, () => ((design.value = d), void keepFocus()));
}
/** The pressed button is gone: keep the keyboard's place in the drawer. */
async function keepFocus() {
  await nextTick();
  if (open.value && document.activeElement === document.body) statusLine.value?.focus();
}
const fontError = ref<{ font: FontId; retry: () => void } | null>(null);

/** Switches only once the font is here, so the words are never drawn in the wrong one. */
let pick = 0;
async function withFont(font: FontId, apply: () => void) {
  const mine = ++pick;
  fontError.value = null;
  try {
    await loadFont(font);
    if (mine === pick) apply();
  } catch {
    if (mine === pick) fontError.value = { font, retry: () => void withFont(font, apply) };
  }
}
const pickStyle = (s: StyleId) => withFont(STYLES[s].font, () => (design.value = { ...design.value, ...styleSettings(s) }));
const pickFont = (f: FontId) => withFont(f, () => (design.value = { ...design.value, font: f }));

const setColor = (line: 0 | 1, value: string) => {
  const colors: [string, string] = [...design.value.colors];
  colors[line] = value;
  design.value = { ...design.value, colors };
};
const isCustom = (value: string) => !COLORS.some((c) => c.value === value);
const changed = computed(() => {
  const d = design.value;
  const s = styleSettings(d.style);
  return d.size !== 1 || d.opacity !== 1 || d.shade !== 0 || d.font !== s.font || d.second !== s.second || d.colors.some((c, i) => c !== s.colors[i]);
});
const resetSettings = () => withFont(STYLES[design.value.style].font, () => (design.value = { ...design.value, ...styleSettings(design.value.style), size: 1, opacity: 1, shade: 0 }));

const sliders = computed(() => {
  const d = design.value;
  const percent = (v: number) => `${Math.round(v * 100)}%`;
  return [
    { key: "size" as const, label: "Size", min: 0.5, max: 1.5, text: percent(d.size) },
    ...(first.value.trim() && second.value.trim() ? [{ key: "second" as const, label: "Second line", min: 0.4, max: 1.2, text: `${percent(d.second)} of the first` }] : []),
    { key: "opacity" as const, label: "Text opacity", min: 0.1, max: 1, text: percent(d.opacity) },
    { key: "shade" as const, label: "Shade behind the text", min: 0, max: 0.8, text: percent(d.shade) },
  ];
});
const colorLines = computed(() => ([0, 1] as const).filter((i) => words.value[i].trim()).map((i) => ({ i, label: i ? "Second line colour" : "First line colour" })));

const ROWS = ["Top", "Middle", "Bottom"];
const COLS = ["left", "centre", "right"];
const PLACES = ([0, 1, 2] as const).flatMap((row) => ([0, 1, 2] as const).map((col) => ({ row, col, label: `${ROWS[row]} ${COLS[col]}` })));
const placeLabel = computed(() => {
  const { row, col, dx, dy } = design.value;
  const way = [Math.abs(dy) > 0.004 && (dy < 0 ? "up" : "down"), Math.abs(dx) > 0.004 && (dx < 0 ? "left" : "right")].filter(Boolean).join(" and ");
  return `${ROWS[row]} ${COLS[col]}${way ? `, moved ${way}` : ""}`;
});
const summary = computed(() => (hasWords.value ? `${STYLES[design.value.style].label} · ${FONTS[design.value.font].label} · ${placeLabel.value}` : "No text"));

// Sample sizes, in canvas pixels. A style's sample shows the part of the thumbnail around the words.
const VIEW = { width: 336, height: 304 };
const styleSample = computed(() => {
  const k = Math.max(VIEW.width / ratio.value, VIEW.height);
  return { width: k * ratio.value, height: k };
});
const placeSample = computed(() => (ratio.value >= 1 ? { width: 300, height: 300 / ratio.value } : { width: 200, height: 200 / ratio.value }));
// On a wide picture the words of a style are made to fit its narrower sample.
const styleDesigns = Object.fromEntries(STYLE_IDS.map((s) => [s, newDesign(s)])) as Record<StyleId, Design>;
const sampleDesign = (s: StyleId): Design => (ratio.value >= 1.2 ? { ...styleDesigns[s], size: 0.8 } : styleDesigns[s]);
const sampleWords = (s: StyleId): [string, string] => (hasWords.value ? words.value : [STYLES[s].label, ""]);

/** Tabs and tile groups: one Tab stop each, arrow keys choose (up and down follow the grid's rows). */
function arrows(e: KeyboardEvent) {
  const items = [...(e.currentTarget as HTMLElement).querySelectorAll<HTMLElement>("[role=radio], [role=tab]")];
  const i = items.indexOf(e.target as HTMLElement);
  if (i < 0) return;
  const cols = items.filter((x) => x.offsetTop === items[0]!.offsetTop).length;
  const to: Record<string, number> = { ArrowLeft: i - 1, ArrowRight: i + 1, ArrowUp: i - cols, ArrowDown: i + cols, Home: 0, End: items.length - 1 };
  if (!(e.key in to)) return;
  e.preventDefault();
  const next = items[to[e.key]!];
  next?.focus();
  next?.click();
}
const panelId = useId();

// ---- Opening and saving ------------------------------------------------------------------
const needsVideo = () => source.value === "frame" || (!!props.measure && !seen.value);
const measuring = computed(() => !!props.measure && !!props.videoSrc && !seen.value && !problem.value);
const wideQuery = window.matchMedia("(min-width: 1024px)");
const wide = ref(wideQuery.matches);
const onWide = () => (wide.value = wideQuery.matches);
wideQuery.addEventListener("change", onWide);
onBeforeUnmount(() => wideQuery.removeEventListener("change", onWide));

watch(
  open,
  (o) => {
    if (!o) return;
    for (const f of FONT_IDS) loadFont(f).catch(() => undefined); // each tile keeps its placeholder; picking it tries again
    void withFont(design.value.font, () => undefined);
    if (needsVideo()) void startVideo();
  },
  { immediate: true },
);
watch(
  () => props.videoSrc,
  () => {
    closeVideo();
    opening = resumeAt = null;
    seen.value = null;
    if (open.value && needsVideo()) void startVideo();
  },
);
onBeforeUnmount(closeVideo);

const drawing = ref(false);
watch([picture, design], () => props.also?.forget(), { deep: 1 });
const canUse = computed(() => !!picture.value && (source.value === "upload" ? !measuring.value : !frameLoading.value) && !drawing.value && !props.saving && (!hasWords.value || readyFonts.has(design.value.font)));
async function use() {
  if (!canUse.value || !picture.value) return;
  drawing.value = true;
  pictureError.value = null;
  try {
    const { width, height } = outputSize(ratio.value, picture.value);
    const c = document.createElement("canvas");
    drawCover(c, width, height, picture.value, words.value, design.value, reel.value);
    const jpeg = await canvasJpeg(c);
    localStorage.setItem(LAST_STYLE, design.value.style);
    used = true;
    emit("use", jpeg, source.value, hasWords.value);
  } catch (e) {
    pictureError.value = e instanceof Error ? e.message : String(e);
  } finally {
    drawing.value = false;
  }
}

const panel = computed(() => ({
  picture: picture.value,
  words: words.value,
  ratio: ratio.value,
  reel: reel.value,
  source: source.value,
  hasVideo: !!props.videoSrc && problem.value !== "unreadable",
  problem: problem.value,
  slow: slow.value,
  duration: video.value?.duration ?? null,
  stills: stills.value,
  stillCount: STILLS,
  timeLabel: clock(time.value),
  measuring: measuring.value,
  other: props.other,
  disabled: props.saving,
}));
const chooseImage = () => fileInput.value?.click();
const clock = (s: number) => `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, "0")}`;
const shownError = computed(() => props.error ?? pictureError.value);

defineExpose({
  /** Opens on the video. */
  openFrame() {
    useFrame();
    open.value = true;
  },
  /** Opens on an image. When the image can't be used, the drawer opens and says why. */
  async openImage(file: File | undefined) {
    if (!file) return;
    if (!(await setImage(file)) && !picture.value) source.value = props.videoSrc ? "frame" : "upload";
    open.value = true;
  },
  /** Remembers an image for later editing, without opening. */
  setImage,
  /** Forgets the image. */
  clear() {
    imagePic.value = null;
    used = false;
    source.value = "frame";
    pictureError.value = null;
  },
});
</script>

<template>
  <Drawer :open="open" wide title="Thumbnail" :subtitle="subtitle" :locked="saving || also?.sending" @close="open = false">
    <input ref="fileInput" type="file" accept="image/jpeg,image/png,image/webp" class="hidden" @change="setImage(($event.target as HTMLInputElement).files?.[0])" />

    <PicturePanel v-if="!wide" v-bind="panel" v-model:design="design" v-model:time="time" @small="small = $event" @image="chooseImage" @frame="useFrame" @retry="startVideo" @other="emit('other')" />
    <p v-if="tip" class="mb-4 text-small text-fg-2">{{ tip }}</p>
    <p v-if="note" class="mb-4 text-small text-fg-2">{{ note }}</p>
    <p v-if="shownError" role="alert" class="notice notice-bad mb-4">{{ shownError }}</p>

    <div class="relative mb-6 grid grid-cols-2 gap-3 max-md:gap-2">
      <label v-for="(line, i) in ['First line', 'Second line']" :key="line" class="block min-w-0">
        <span class="label">{{ line }}</span>
        <input
          :value="words[i]"
          type="text"
          autocomplete="off"
          :maxlength="MAX_LINE"
          class="field max-md:h-[44px] max-md:text-[16px]"
          @input="((touched = true), i ? (second = ($event.target as HTMLInputElement).value) : (first = ($event.target as HTMLInputElement).value))"
        />
      </label>
      <!-- In the gap under the fields, so nothing moves when it shows. -->
      <p v-if="small && hasWords" class="absolute top-full left-0 mt-0.5 text-cap text-warn">This will be small on a phone. Fewer words read better.</p>
    </div>

    <div class="mb-4 flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
      <div class="flex rounded-md bg-hover/40 p-0.5 max-md:w-full" role="tablist" aria-label="How the words look" @keydown="arrows">
        <button
          v-for="t in TABS"
          :key="t"
          type="button"
          role="tab"
          :aria-selected="tab === t"
          :aria-controls="panelId"
          :tabindex="tab === t ? 0 : -1"
          class="h-8 rounded px-3 text-small font-medium max-md:h-[44px] max-md:flex-1 max-md:px-1"
          :class="tab === t ? 'bg-app text-fg' : 'text-fg-2 hover:text-fg'"
          @click="tab = t"
        >
          {{ t }}
        </button>
      </div>
      <button v-if="hasWords || title.trim()" type="button" class="text-small font-medium text-accent hover:underline max-md:min-h-[44px]" @click="hasWords ? noText() : fromTitle()">{{ hasWords ? "No text" : "Use the title" }}</button>
    </div>

    <div v-if="fontError" role="alert" class="mb-4 flex items-center justify-between gap-3 text-small">
      <span class="result-bad">{{ FONTS[fontError.font].label }} didn't load.{{ fontError.font !== design.font ? ` Still using ${FONTS[design.font].label}.` : "" }}</span>
      <button type="button" class="shrink-0 font-medium text-accent hover:underline max-md:min-h-[44px]" @click="fontError.retry()">Try again</button>
    </div>

    <div :id="panelId" role="tabpanel" :aria-label="tab">
      <!-- Style -->
      <div v-if="tab === 'Style'" role="radiogroup" @keydown="arrows" aria-label="Style" class="grid grid-cols-2 gap-x-3.5 gap-y-4 max-md:gap-x-3 sm:grid-cols-4">
        <button v-for="s in STYLE_IDS" :key="s" type="button" role="radio" :aria-checked="design.style === s" :tabindex="design.style === s ? 0 : -1" class="group/tile min-w-0 text-left outline-none" @click="pickStyle(s)">
          <span
            class="block overflow-hidden rounded-md border-2 group-focus-visible/tile:shadow-[0_0_0_2px_var(--color-accent)]"
            :class="design.style === s ? 'border-accent' : 'border-transparent group-hover/tile:border-line-strong'"
            :style="{ aspectRatio: `${VIEW.width} / ${VIEW.height}` }"
          >
            <CoverSample v-if="samplePic" :picture="samplePic" :words="sampleWords(s)" :design="sampleDesign(s)" :reel="reel" v-bind="styleSample" :view="VIEW" />
            <span v-else class="bone block size-full" />
          </span>
          <span class="mt-1.5 flex items-center gap-1 text-small font-medium" :class="design.style === s ? 'text-accent' : 'text-fg'">
            {{ STYLES[s].label }}<Icon v-if="design.style === s" name="check" :size="14" />
          </span>
        </button>
      </div>

      <!-- Font -->
      <div v-else-if="tab === 'Font'" role="radiogroup" @keydown="arrows" aria-label="Font" class="grid grid-cols-2 gap-x-3 gap-y-4">
        <button v-for="f in FONT_IDS" :key="f" type="button" role="radio" :aria-checked="design.font === f" :tabindex="design.font === f ? 0 : -1" class="group/tile min-w-0 text-left outline-none" @click="pickFont(f)">
          <span
            class="grid h-16 place-items-center overflow-hidden rounded-md border-2 bg-app px-2 group-focus-visible/tile:shadow-[0_0_0_2px_var(--color-accent)]"
            :class="design.font === f ? 'border-accent' : 'border-transparent group-hover/tile:border-line-strong'"
          >
            <span v-if="readyFonts.has(f)" class="max-w-full truncate px-1 text-[26px] leading-[1.4]" :class="{ uppercase: STYLES[design.style].upper }" :style="fontCss(f)">{{ first.trim() || second.trim() || "Aa" }}</span>
            <span v-else class="bone h-6 w-24 rounded" />
          </span>
          <span class="mt-1.5 flex items-center gap-1 text-small font-medium" :class="design.font === f ? 'text-accent' : 'text-fg'">
            {{ FONTS[f].label }}<Icon v-if="design.font === f" name="check" :size="14" />
          </span>
        </button>
      </div>

      <!-- Setup -->
      <div v-else-if="tab === 'Setup'" class="flex max-w-[420px] flex-col gap-5">
        <label v-for="s in sliders" :key="s.key" class="block">
          <span class="mb-1 flex justify-between text-small"
            ><span class="font-medium text-fg-2">{{ s.label }}</span
            ><span class="tnum">{{ s.text }}</span></span
          >
          <input
            type="range"
            class="block h-6 w-full cursor-pointer max-md:h-[44px]"
            :min="s.min"
            :max="s.max"
            step="0.01"
            :value="design[s.key]"
            :aria-valuetext="s.text"
            @input="design = { ...design, [s.key]: Number(($event.target as HTMLInputElement).value) }"
          />
        </label>
        <div v-for="l in colorLines" :key="l.i" role="group" :aria-label="l.label">
          <span class="label">{{ l.label }}</span>
          <div class="flex flex-wrap items-center gap-2.5 max-md:gap-0">
            <button
              v-for="c in COLORS"
              :key="c.value"
              type="button"
              :aria-label="c.label"
              :aria-pressed="design.colors[l.i] === c.value"
              class="grid size-8 place-items-center rounded-full max-md:size-[44px]"
              @click="setColor(l.i, c.value)"
            >
              <span class="block size-7 rounded-full border border-line-strong" :class="design.colors[l.i] === c.value && 'outline-2 outline-offset-2 outline-accent'" :style="{ background: c.value }" />
            </button>
            <label class="relative ml-1 flex h-8 cursor-pointer items-center gap-2.5 rounded text-small font-medium text-accent focus-within:outline-2 focus-within:outline-accent hover:underline max-md:h-[44px]">
              <span v-if="isCustom(design.colors[l.i])" class="block size-7 rounded-full outline-2 outline-offset-2 outline-accent" :style="{ background: design.colors[l.i] }" />
              Other
              <input type="color" class="absolute inset-0 cursor-pointer opacity-0" :aria-label="`Other ${l.label.toLowerCase()}`" :value="design.colors[l.i]" @input="setColor(l.i, ($event.target as HTMLInputElement).value)" />
            </label>
          </div>
        </div>
        <button v-if="changed" type="button" class="self-start text-small font-medium text-accent hover:underline max-md:min-h-[44px]" @click="resetSettings">Back to the style's settings</button>
      </div>

      <!-- Alignment -->
      <div v-else>
        <div role="radiogroup" @keydown="arrows" aria-label="Alignment" class="grid grid-cols-3 gap-3" :class="ratio < 1 ? 'max-w-[330px]' : 'max-w-[600px]'">
          <button
            v-for="p in PLACES"
            :key="p.label"
            type="button"
            role="radio"
            :aria-checked="design.row === p.row && design.col === p.col"
            :tabindex="design.row === p.row && design.col === p.col ? 0 : -1"
            :aria-label="p.label"
            class="overflow-hidden rounded-md border-2"
            :class="design.row === p.row && design.col === p.col ? 'border-accent' : 'border-transparent hover:border-line-strong'"
            :style="{ aspectRatio: String(ratio) }"
            @click="design = { ...design, row: p.row, col: p.col, dx: 0, dy: 0 }"
          >
            <CoverSample v-if="samplePic" :picture="samplePic" :words="words" :design="{ ...design, row: p.row, col: p.col, dx: 0, dy: 0 }" :reel="reel" v-bind="placeSample" />
            <span v-else class="bone block size-full" />
          </button>
        </div>
        <p class="mt-3 text-small text-fg-2">{{ placeLabel }}. Drag the text on the preview to move it.</p>
      </div>
    </div>

    <template v-if="wide" #side>
      <div class="px-5 py-4">
        <PicturePanel v-bind="panel" v-model:design="design" v-model:time="time" @small="small = $event" @image="chooseImage" @frame="useFrame" @retry="startVideo" @other="emit('other')" />
      </div>
    </template>

    <template #footer>
      <div class="flex w-full items-center gap-x-5 max-md:flex-wrap">
        <p ref="statusLine" tabindex="-1" role="status" class="min-w-0 flex-1 truncate text-small text-fg-2 outline-none max-md:basis-full max-md:leading-[44px]" :class="{ 'max-md:hidden': !(hasWords && isDefault) }">
          <span class="max-md:hidden">{{ summary }}<template v-if="hasWords && isDefault"> · </template></span>
          <template v-if="hasWords && isDefault">Your default for {{ page?.name }}</template>
        </p>
        <!-- On phones this row keeps its height, so the button under it never moves. -->
        <div v-if="page && !(hasWords && isDefault)" class="flex shrink-0 items-center gap-x-5 text-small max-md:min-h-[44px] max-md:w-full max-md:justify-between">
          <template v-if="hasWords">
            <span v-if="defaultState === 'failed'" role="alert" class="result-bad">Your default wasn't saved.</span>
            <button v-else-if="pageDefault && defaultState !== 'saving'" type="button" class="font-medium text-accent hover:underline max-md:min-h-[44px]" @click="backToDefault">Back to my default</button>
            <button
              type="button"
              class="font-medium max-md:min-h-[44px]"
              :class="defaultState === 'saving' ? 'cursor-default text-fg-2' : 'text-accent hover:underline'"
              :aria-disabled="defaultState === 'saving'"
              @click="saveDefault"
            >
              {{ defaultState === "saving" ? "Saving…" : defaultState === "failed" ? "Try again" : "Save as default" }}
            </button>
          </template>
        </div>
        <AlsoYouTube v-if="also" class="max-md:!order-none" :also="also" :disabled="saving" />
        <button v-if="!also?.failed" type="button" class="btn btn-primary max-md:h-[48px] max-md:flex-1" :disabled="!canUse" @click="use">
          <template v-if="saving">{{ also?.on ? "Saving…" : (savingLabel ?? "Saving…") }}</template>
          <span v-else><template v-if="also?.on">Use on <span class="md:hidden">both</span><span class="max-md:hidden">Facebook and YouTube</span></template><template v-else>{{ useLabel ?? "Use as thumbnail" }}</template></span>
        </button>
      </div>
    </template>
  </Drawer>
</template>

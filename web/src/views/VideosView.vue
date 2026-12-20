<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { api, artworkUrl, type Artwork, type Frame, type PageVideo, type VideoKind, type VideoStats } from "../api";
import AspectPicker from "../components/AspectPicker.vue";
import Drawer from "../components/Drawer.vue";
import TitleControls from "../components/TitleControls.vue";
import GeneratingTiles from "../components/GeneratingTiles.vue";
import DraftHoverCard from "../components/DraftHoverCard.vue";
import { useDraftHover } from "../lib/draftHover";
import { useStopGeneration } from "../lib/stopGeneration";
import ModelPicker from "../components/ModelPicker.vue";
import StarRating from "../components/StarRating.vue";
import type { Aspect } from "../lib/titleArt";
import { formatCost, modelById, useImageModelChoice } from "../lib/imageModels";
import Icon, { type IconName } from "../components/Icon.vue";
import VideosSkeleton from "../components/skeletons/VideosSkeleton.vue";
import { useSkeleton } from "../composables/useSkeleton";
import { duration } from "../format";
import { canvasJpegBase64, drawTitled, isTitleStyle, loadImage, type TitleStyle } from "../lib/titleArt";
import { useAppStore } from "../stores/app";

/**
 * Every video on the selected Page, one per row, read live from Facebook (old ones included).
 * Each row shows its thumbnail and can take a new one: a frame Facebook generated (free) or
 * AI artwork, or an image the owner uploads. Nothing changes on Facebook until "Use" is pressed.
 */
const store = useAppStore();
const page = computed(() => store.selectedPage);

const kind = ref<VideoKind>("video");
const videos = ref<PageVideo[]>([]);
const next = ref<string | null>(null);
const loading = ref(false);
/** A fresh list (new Page or Videos/Reels switch), not "Load more": the only case that shows the skeleton. */
const freshLoading = ref(false);
const skeleton = useSkeleton(freshLoading);
const error = ref<string | null>(null);

async function load(more = false) {
  if (!page.value) return;
  loading.value = true;
  freshLoading.value = !more;
  error.value = null;
  try {
    const r = await api.pageVideos(page.value.id, kind.value, more ? next.value : null);
    videos.value = more ? [...videos.value, ...r.videos] : r.videos;
    next.value = r.next;
    void loadStats(r.videos);
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    loading.value = false;
    freshLoading.value = false;
  }
}

// ---- Views and reactions: fetched after the list so it never waits on them --------------------
const stats = ref<Record<string, VideoStats>>({});
async function loadStats(list: PageVideo[]) {
  const pageId = page.value?.id;
  const k = kind.value;
  const ids = list.map((v) => v.id).filter((id) => /^\d+$/.test(id));
  if (!pageId || !ids.length) return;
  try {
    const r = await api.videoStats(pageId, k, ids);
    if (page.value?.id === pageId && kind.value === k) stats.value = { ...stats.value, ...r.stats }; // skip answers for a list no longer shown
  } catch {
    // Counts are a nicety: without them the list still does its job, so it stays quiet.
  }
}
/** The counts Facebook reported for a video, or null when it reported none. */
const counts = (v: PageVideo) => {
  const s = stats.value[v.id];
  if (!s || (s.views === null && s.reactions === null)) return null;
  return [
    { icon: "eye" as const, value: s.views, unit: "views" },
    { icon: "heart" as const, value: s.reactions, unit: "reactions" },
  ].filter((c): c is { icon: "eye" | "heart"; value: number; unit: string } => c.value !== null);
};
const compactFmt = new Intl.NumberFormat(undefined, {
  notation: "compact",
  maximumFractionDigits: 1,
});
const compact = (n: number) => compactFmt.format(n);

// ---- One open panel at a time ---------------------------------------------------------
type Mode = "upload" | "frames" | "artwork";
const open = ref<{ id: string; mode: Mode } | null>(null);
const frames = ref<Frame[]>([]);
const artworks = ref<Artwork[]>([]);
const chosen = ref<string | null>(null); // frame id or artwork id
const busy = ref<"loading" | "applying" | "generating" | null>(null);
const panelError = ref<string | null>(null);
const done = ref<string | null>(null); // video id that just got a new thumbnail

// The drawer keeps showing the last video and mode while it slides out, so content doesn't vanish mid-animation.
const shown = ref<{ video: PageVideo; mode: Mode } | null>(null);

function close() {
  if (busy.value === "applying") return;
  gen.stop(); // closing mid-generation stops it rather than leaving it running
  open.value = null;
  busy.value = null;
}

async function toggle(v: PageVideo, mode: Mode) {
  frames.value = [];
  artworks.value = [];
  chosen.value = null;
  clearUpload();
  panelError.value = null;
  open.value = { id: v.id, mode };
  shown.value = { video: v, mode };
  busy.value = "loading";
  try {
    if (mode === "upload") {
      showTitle.value = false; // an uploaded image often has its own lettering
      titleText.value = defaultTitle(v);
      aspect.value = kindAspect(v.kind);
    } else if (mode === "frames") {
      frames.value = (await api.videoFrames(page.value!.id, v.id)).frames;
      chosen.value = null;
    } else {
      showTitle.value = true;
      resetModel();
      aspect.value = kindAspect(v.kind);
      void loadRatings();
      artworks.value = (await api.videoArtwork(page.value!.id, v.id)).artwork;
      chosen.value = artworks.value[0]?.id ?? null;
    }
  } catch (e) {
    panelError.value = e instanceof Error ? e.message : String(e);
  } finally {
    busy.value = null;
  }
}

// Generating overlay: tiles are cut from the picture being replaced, then ripple away to reveal the new one.
const tileSrc = ref<string | undefined>();
const revealing = ref(false);
let revealTimer: ReturnType<typeof setTimeout> | undefined;

async function generate(v: PageVideo) {
  tileSrc.value = chosenArtwork.value ? artworkUrl(chosenArtwork.value.id) : (v.thumbnail ?? undefined);
  revealing.value = false;
  clearTimeout(revealTimer);
  busy.value = "generating";
  panelError.value = null;
  try {
    const { artwork } = await api.generateArtwork(page.value!.id, v.id, v.kind, imageModel.value, aspect.value, gen.begin());
    artworks.value = [artwork, ...artworks.value];
    chosen.value = artwork.id;
    revealing.value = true;
    revealTimer = setTimeout(() => (revealing.value = false), 1100);
  } catch (e) {
    if (!gen.handled(e)) panelError.value = e instanceof Error ? e.message : String(e);
  } finally {
    busy.value = null;
  }
}

async function apply(v: PageVideo) {
  if (!open.value || (open.value.mode === "upload" ? !uploaded.value : !chosen.value)) return;
  busy.value = "applying";
  panelError.value = null;
  try {
    let r: { thumbnail: string | null };
    if (open.value.mode === "upload") {
      if (!canvasEl.value) throw new Error("The image isn't ready yet.");
      r = await api.useImage(page.value!.id, v.id, await canvasJpegBase64(canvasEl.value));
    } else if (open.value.mode === "frames") r = await api.useFrame(page.value!.id, v.id, chosen.value!);
    else {
      const titled = canvasEl.value ? await canvasJpegBase64(canvasEl.value) : undefined;
      r = await api.useArtwork(chosen.value!, titled);
    }
    v.thumbnail = r.thumbnail ?? v.thumbnail;
    done.value = v.id;
    setTimeout(() => done.value === v.id && (done.value = null), 6000);
    busy.value = null;
    close();
  } catch (e) {
    panelError.value = e instanceof Error ? e.message : String(e);
    busy.value = null;
  }
}

watch(
  [() => page.value?.id, kind],
  () => {
    close();
    videos.value = [];
    stats.value = {};
    next.value = null;
    void load();
  },
  { immediate: true },
);

const chosenArtwork = computed(() => artworks.value.find((a) => a.id === chosen.value) ?? null);

// ---- Title on artwork: drawn in the browser so spelling is exact and editable --------------
const titleText = ref("");
// Default image model (remembered on this device); every time the artwork drawer opens it starts on it.
// The pick inside the drawer only applies to that session unless "Use as default" is pressed.
const { imageModel, defaultModel, currentModel, reset: resetModel } = useImageModelChoice();
// Shape of the next draft (or of the uploaded image). Starts on Facebook's own shape for the video type each time the drawer opens.
const kindAspect = (k: string): Aspect => (k === "reel" ? "9:16" : "16:9");
const aspect = ref<Aspect>("16:9");
const FRAME: Record<Aspect, string> = {
  "16:9": "aspect-video w-full",
  "9:16": "mx-auto aspect-[9/16] h-[60vh] max-w-full",
  "1:1": "mx-auto aspect-square h-[min(60vh,32rem)] max-w-full",
  "4:5": "mx-auto aspect-[4/5] h-[60vh] max-w-full",
};
const ratings = ref<Record<string, { average: number; count: number }>>({});
const loadRatings = () =>
  api
    .modelRatings()
    .then((r) => (ratings.value = r.ratings))
    .catch(() => undefined);
const ratingBusy = ref(false);
const deleting = ref<string | null>(null);
async function removeDraft(a: Artwork) {
  if (!confirm(`Delete this ${modelById(a.model)?.label ?? ""} draft? It can't be brought back.`)) return;
  deleting.value = a.id;
  try {
    await api.deleteArtwork(a.id);
    const i = artworks.value.findIndex((x) => x.id === a.id);
    artworks.value = artworks.value.filter((x) => x.id !== a.id);
    if (chosen.value === a.id) chosen.value = artworks.value[Math.min(i, artworks.value.length - 1)]?.id ?? null;
  } catch (e) {
    panelError.value = e instanceof Error ? e.message : String(e);
  } finally {
    deleting.value = null;
  }
}
async function rate(a: Artwork, value: number | null) {
  const before = a.rating;
  a.rating = value; // optimistic
  ratingBusy.value = true;
  try {
    Object.assign(a, (await api.rateArtwork(a.id, value)).artwork);
    await loadRatings();
  } catch (e) {
    a.rating = before;
    panelError.value = e instanceof Error ? e.message : String(e);
  } finally {
    ratingBusy.value = false;
  }
}
/** "GPT Image 2 · 1,204 in / 6,310 out tokens · $0.196" */
const usageLine = (a: Artwork) => {
  const m = modelById(a.model);
  const parts = [m?.label ?? a.model];
  if (a.tokensIn != null && a.tokensOut != null) parts.push(`${a.tokensIn.toLocaleString()} in / ${a.tokensOut.toLocaleString()} out tokens`);
  const c = formatCost(a.costUsd);
  parts.push(c ? `${c}${a.tokensIn == null ? " per image" : ""}` : "cost not reported");
  return parts.join(" · ");
};
// Poster style for the title; remembered on this device (not sensitive).
const savedStyle = localStorage.getItem("titleStyle");
const titleStyle = ref<TitleStyle>(isTitleStyle(savedStyle) ? savedStyle : "epic");
watch(titleStyle, (v) => localStorage.setItem("titleStyle", v));
const showTitle = ref(true);
const canvasEl = ref<HTMLCanvasElement | null>(null);
const images = new Map<string, Promise<HTMLImageElement>>();
const setCanvas = (el: unknown) => (canvasEl.value = (el as HTMLCanvasElement | null) ?? null);
/** A clean default title: the video title, or the description's first line without hashtags. */
const defaultTitle = (v: PageVideo) => {
  const t = (v.title || v.description?.split("\n")[0] || "")
    .replace(/#[\p{L}\p{N}_]+/gu, "")
    .replace(/\s+/g, " ")
    .trim();
  return t.length > 48 ? t.slice(0, 48).replace(/\s+\S*$/, "") : t; // whole words only
};
// Each draft carries the AI's short poster title; picking a draft puts it in the box (still editable).
watch(
  () => chosenArtwork.value?.id,
  () => {
    const v = shown.value?.video;
    if (chosenArtwork.value && v) {
      titleText.value = chosenArtwork.value.title || defaultTitle(v);
      showTitle.value = !chosenArtwork.value.lettered; // the model already lettered it
    }
  },
);

watch(
  [chosenArtwork, titleText, showTitle, titleStyle, canvasEl],
  async () => {
    const a = chosenArtwork.value;
    const canvas = canvasEl.value;
    const v = videos.value.find((x) => x.id === open.value?.id);
    if (!a || !canvas || !v) return;
    if (!images.has(a.id)) images.set(a.id, loadImage(artworkUrl(a.id)));
    try {
      await drawTitled(canvas, await images.get(a.id)!, showTitle.value ? titleText.value : "", v.kind, titleStyle.value, a.aspect ?? kindAspect(v.kind));
    } catch (e) {
      images.delete(a.id);
      panelError.value = e instanceof Error ? e.message : String(e);
    }
  },
  { flush: "post" },
);
// ---- Uploaded image: cropped to the shape and titled in the browser, then sent as one JPEG --------
const UPLOAD_TYPES = ["image/jpeg", "image/png", "image/webp"];
const UPLOAD_MAX_BYTES = 20 * 1024 ** 2;
const UPLOAD_MAX_SIDE = 2560; // plenty for a thumbnail, and keeps the JPEG under the 3 MB send limit
const uploaded = ref<{ img: HTMLImageElement; name: string } | null>(null);
const dragging = ref(false);
const fileInput = ref<HTMLInputElement | null>(null);
function clearUpload() {
  uploaded.value = null;
  dragging.value = false;
}

async function pickFile(file: File | undefined) {
  if (!file) return;
  panelError.value = null;
  if (!UPLOAD_TYPES.includes(file.type)) return void (panelError.value = "Choose a JPEG, PNG or WebP image.");
  if (file.size > UPLOAD_MAX_BYTES) return void (panelError.value = "That image is over 20 MB. Choose a smaller one.");
  const url = URL.createObjectURL(file);
  try {
    let img = await loadImage(url);
    const scale = UPLOAD_MAX_SIDE / Math.max(img.naturalWidth, img.naturalHeight);
    if (scale < 1) {
      const c = document.createElement("canvas");
      c.width = Math.round(img.naturalWidth * scale);
      c.height = Math.round(img.naturalHeight * scale);
      c.getContext("2d")!.drawImage(img, 0, 0, c.width, c.height);
      img = await loadImage(c.toDataURL("image/jpeg", 0.92));
    }
    uploaded.value = { img, name: file.name };
  } catch {
    panelError.value = "That file couldn't be opened as an image.";
  } finally {
    URL.revokeObjectURL(url);
    if (fileInput.value) fileInput.value.value = "";
  }
}
const onDrop = (e: DragEvent) => {
  dragging.value = false;
  void pickFile(e.dataTransfer?.files[0]);
};

watch(
  [uploaded, titleText, showTitle, titleStyle, aspect, canvasEl],
  async () => {
    const u = uploaded.value;
    const canvas = canvasEl.value;
    const v = shown.value?.video;
    if (open.value?.mode !== "upload" || !u || !canvas || !v) return;
    await drawTitled(canvas, u.img, showTitle.value ? titleText.value : "", v.kind, titleStyle.value, aspect.value);
  },
  { flush: "post" },
);

// ---- Layout: one-column list or masonry cards, remembered on this device ---------------------
type Layout = "list" | "cards";
const LAYOUTS: { v: Layout; l: string; icon: IconName }[] = [
  { v: "list", l: "List", icon: "list" },
  { v: "cards", l: "Cards", icon: "cards" },
];
const layout = ref<Layout>(localStorage.getItem("videosLayout") === "list" ? "list" : "cards");
watch(layout, (v) => {
  localStorage.setItem("videosLayout", v);
  closeMenu();
});

const ACTIONS: { mode: Mode; icon: IconName; short: string; label: string }[] = [
  {
    mode: "upload",
    icon: "upload",
    short: "Upload",
    label: "Upload an image",
  },
  {
    mode: "frames",
    icon: "film",
    short: "Pick a frame",
    label: "Pick a frame",
  },
  {
    mode: "artwork",
    icon: "sparkles",
    short: "Generate artwork",
    label: "Generate artwork",
  },
];

// Masonry: cards are dealt across columns in order, so the newest stay along the top and
// "Load more" adds to the bottom of each column without reshuffling what's already there.
const CARD_MIN_WIDTH = 240;
const gridEl = ref<HTMLElement | null>(null);
const cols = ref(3);
const fitCols = (width: number) => (cols.value = Math.max(1, Math.min(5, Math.floor(width / CARD_MIN_WIDTH))));
let gridObserver: ResizeObserver | undefined;
watch(
  gridEl,
  (el) => {
    gridObserver?.disconnect();
    if (!el) return;
    fitCols(el.clientWidth);
    gridObserver = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width;
      if (w) fitCols(w);
    });
    gridObserver.observe(el);
  },
  { flush: "post" },
);
const columns = computed(() => {
  const out: PageVideo[][] = Array.from({ length: cols.value }, () => []);
  videos.value.forEach((v, i) => out[i % cols.value]!.push(v));
  return out;
});

// ---- Card menu: one open at a time -----------------------------------------------------------
const menuFor = ref<string | null>(null);
const menuEl = ref<HTMLElement | null>(null);
const setMenu = (el: unknown) => (menuEl.value = (el as HTMLElement | null) ?? null);
let menuTrigger: HTMLElement | null = null;
const menuItems = () => Array.from(menuEl.value?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []);

function closeMenu(refocus = false) {
  if (!menuFor.value) return;
  menuFor.value = null;
  if (refocus) menuTrigger?.focus();
}
async function toggleMenu(v: PageVideo, e: MouseEvent) {
  if (menuFor.value === v.id) return closeMenu();
  menuTrigger = e.currentTarget as HTMLElement;
  menuFor.value = v.id;
  await nextTick();
  menuItems()[0]?.focus();
}
function onMenuKey(e: KeyboardEvent) {
  const items = menuItems();
  const i = items.indexOf(document.activeElement as HTMLElement);
  const to = {
    ArrowDown: (i + 1) % items.length,
    ArrowUp: (i - 1 + items.length) % items.length,
    Home: 0,
    End: items.length - 1,
  }[e.key];
  if (to !== undefined) {
    e.preventDefault();
    items[to]?.focus();
  } else if (e.key === "Escape") {
    e.stopPropagation();
    closeMenu(true);
  } else if (e.key === "Tab") closeMenu();
}
function pick(v: PageVideo, mode: Mode) {
  closeMenu();
  void toggle(v, mode);
}
const onOutside = (e: MouseEvent) => {
  if (menuFor.value && !(e.target as Element | null)?.closest?.("[data-video-menu]")) closeMenu();
};
onMounted(() => document.addEventListener("mousedown", onOutside));
onBeforeUnmount(() => {
  document.removeEventListener("mousedown", onOutside);
  gridObserver?.disconnect();
});

const DRAWER_TITLE: Record<Mode, string> = {
  upload: "Upload an image",
  frames: "Pick a frame",
  artwork: "Generate artwork",
};

const label = (v: PageVideo) => v.title || v.description?.split("\n")[0] || "Untitled";
const day = (iso: string | null) =>
  iso
    ? new Date(iso).toLocaleDateString(undefined, {
        month: "short",
        day: "numeric",
        year: "numeric",
      })
    : "";
const draftHover = useDraftHover();
const gen = useStopGeneration();
/** Spoken summary of a draft, matching the hover card: model, rating, cost, date, whether it is used. */
const draftLabel = (a: Artwork) =>
  [
    `${modelById(a.model)?.label ?? "Draft"} draft from ${day(a.createdAt)}`,
    a.rating ? `rated ${a.rating} of 5` : "not rated",
    formatCost(a.costUsd),
    a.appliedAt ? "used" : "",
  ]
    .filter(Boolean)
    .join(", ");
</script>

<template>
  <header class="mb-5">
    <h1 class="text-page font-semibold">Videos</h1>
    <p class="mt-1 text-small text-fg-3">
      Everything on {{ page?.name ?? "this Page" }}, newest first. Give any video a thumbnail: upload your own image, pick one of Facebook's frames, or generate
      artwork.
    </p>
  </header>

  <p v-if="!page" class="rounded-md bg-raised px-4 py-6 text-center text-small text-fg-3">Connect a Page in Settings to see its videos.</p>

  <template v-else>
    <div class="mb-4 flex items-end justify-between gap-3 border-b border-line">
      <div role="tablist" aria-label="Video type" class="flex gap-1">
        <button
          v-for="t in [
            { v: 'video', l: 'Videos' },
            { v: 'reel', l: 'Reels' },
          ] as const"
          :key="t.v"
          role="tab"
          :aria-selected="kind === t.v"
          class="-mb-px border-b-2 px-3 pb-2 text-small"
          :class="kind === t.v ? 'border-accent text-fg' : 'border-transparent text-fg-3 hover:text-fg'"
          @click="kind = t.v"
        >
          {{ t.l }}
        </button>
      </div>
      <div role="group" aria-label="Layout" class="mb-1.5 flex rounded-md border border-line-strong p-0.5">
        <button
          v-for="o in LAYOUTS"
          :key="o.v"
          type="button"
          class="grid h-7 w-8 place-items-center rounded-sm transition-colors"
          :class="layout === o.v ? 'bg-hover text-fg' : 'text-fg-3 hover:text-fg'"
          :aria-pressed="layout === o.v"
          :aria-label="`${o.l} view`"
          :title="`${o.l} view`"
          @click="layout = o.v"
        >
          <Icon :name="o.icon" />
        </button>
      </div>
    </div>

    <p v-if="error" role="alert" class="mb-4 rounded-md bg-bad-soft px-3 py-2 text-small text-bad">
      {{ error }}
    </p>

    <VideosSkeleton v-if="skeleton" :layout="layout" :reels="kind === 'reel'" />
    <ul v-else-if="videos.length && layout === 'list'" class="panel fade-in divide-y divide-line overflow-hidden">
      <li v-for="v in videos" :key="v.id">
        <div
          class="group relative flex items-center gap-4 px-4 py-3 transition-colors max-sm:flex-wrap hoverable:focus-within:bg-raised hoverable:hover:bg-raised"
          :class="open?.id === v.id && 'hoverable:bg-raised'"
        >
          <!-- Thumbnail -->
          <div class="relative grid h-[81px] w-36 shrink-0 place-items-center overflow-hidden rounded-md bg-black">
            <img v-if="v.thumbnail" :src="v.thumbnail" alt="" class="size-full" :class="v.kind === 'reel' ? 'object-contain' : 'object-cover'" loading="lazy" />
            <span v-else class="flex flex-col items-center gap-1 text-cap text-fg-3"><Icon name="image" /> No thumbnail</span>
            <span v-if="done === v.id" class="absolute inset-x-0 bottom-0 bg-ok-soft/90 py-0.5 text-center text-cap text-ok" role="status">Updated</span>
          </div>

          <div class="min-w-0 flex-1">
            <p class="truncate text-body font-medium">{{ label(v) }}</p>
            <p class="tnum mt-0.5 text-cap text-fg-3">
              {{ v.kind === "reel" ? "Reel" : "Video" }}<template v-if="v.createdAt"> · {{ day(v.createdAt) }}</template
              ><template v-if="v.lengthSec"> · {{ duration(v.lengthSec) }}</template>
              <a v-if="v.permalink" :href="v.permalink" target="_blank" rel="noopener noreferrer" class="ml-1 inline-flex items-center gap-0.5 hover:text-fg">
                · Facebook <Icon name="arrow-up-right" :size="12" />
              </a>
            </p>
          </div>

          <p v-if="counts(v)" class="tnum flex shrink-0 items-center gap-3 self-end text-cap text-fg-2">
            <span v-for="c in counts(v)" :key="c.unit" class="inline-flex items-center gap-1" :title="`${c.value.toLocaleString()} ${c.unit}`">
              <Icon :name="c.icon" :size="14" class="text-fg-3" />
              {{ compact(c.value) }}<span class="sr-only"> {{ c.unit }}</span>
            </span>
          </p>

          <!-- With a mouse the actions lie over the row's right edge and wait for hover or keyboard focus, so titles get the full width.
               Touch screens and narrow windows can't rely on hover, so there they stay in the row, always visible. -->
          <div
            class="flex shrink-0 flex-wrap justify-end gap-1.5 transition-opacity duration-150 group-focus-within:opacity-100 group-hover:opacity-100 max-sm:w-full max-sm:shrink max-sm:justify-start hoverable:absolute hoverable:inset-y-0 hoverable:right-0 hoverable:flex-nowrap hoverable:items-center hoverable:bg-[linear-gradient(to_right,transparent,var(--color-raised)_2.5rem)] hoverable:pr-4 hoverable:pl-14 hoverable:opacity-0"
            :class="open?.id === v.id && 'opacity-100!'"
          >
            <button
              v-for="a in ACTIONS"
              :key="a.mode"
              class="btn h-8 text-small"
              :class="a.mode === 'artwork' && !v.thumbnail ? 'btn-primary' : 'btn-secondary'"
              aria-haspopup="dialog"
              @click="toggle(v, a.mode)"
            >
              <Icon :name="a.icon" /> {{ a.short }}
            </button>
          </div>
        </div>
      </li>
    </ul>

    <div v-else-if="videos.length" ref="gridEl" role="list" class="fade-in flex items-start gap-4">
      <div v-for="(col, ci) in columns" :key="ci" role="presentation" class="flex min-w-0 flex-1 flex-col gap-4">
        <article v-for="v in col" :key="v.id" role="listitem" class="panel relative" :class="menuFor === v.id && 'z-10'">
          <div class="relative overflow-hidden rounded-t-[9px] bg-black">
            <img v-if="v.thumbnail" :src="v.thumbnail" alt="" class="block h-auto min-h-24 w-full object-cover" loading="lazy" />
            <span v-else class="flex aspect-video flex-col items-center justify-center gap-1 text-cap text-fg-3"><Icon name="image" /> No thumbnail</span>
            <span v-if="done === v.id" class="absolute inset-x-0 bottom-0 bg-ok-soft/90 py-0.5 text-center text-cap text-ok" role="status">Updated</span>
            <p
              v-if="counts(v)"
              class="tnum absolute top-2 left-2 flex h-8 max-w-[calc(100%-3.5rem)] items-center gap-2.5 rounded-md border border-line-strong bg-app/85 px-2 text-cap text-fg"
            >
              <span v-for="c in counts(v)" :key="c.unit" class="inline-flex items-center gap-1" :title="`${c.value.toLocaleString()} ${c.unit}`">
                <Icon :name="c.icon" :size="14" /> {{ compact(c.value) }}<span class="sr-only"> {{ c.unit }}</span>
              </span>
            </p>
          </div>

          <div class="px-3 pt-2.5 pb-3">
            <p class="line-clamp-3 text-body font-medium [overflow-wrap:anywhere]">
              {{ label(v) }}
            </p>
            <p class="tnum mt-1 text-cap text-fg-3">
              {{ v.kind === "reel" ? "Reel" : "Video" }}<template v-if="v.createdAt"> · {{ day(v.createdAt) }}</template
              ><template v-if="v.lengthSec"> · {{ duration(v.lengthSec) }}</template>
              <a v-if="v.permalink" :href="v.permalink" target="_blank" rel="noopener noreferrer" class="ml-1 inline-flex items-center gap-0.5 hover:text-fg">
                · Facebook <Icon name="arrow-up-right" :size="12" />
              </a>
            </p>
          </div>

          <div data-video-menu class="absolute top-2 right-2">
            <button
              type="button"
              class="grid size-8 place-items-center rounded-md border border-line-strong bg-app/85 text-fg transition-colors hover:bg-hover"
              :class="menuFor === v.id && 'bg-hover!'"
              aria-haspopup="menu"
              :aria-expanded="menuFor === v.id"
              :aria-label="`Thumbnail options for ${label(v)}`"
              @click="toggleMenu(v, $event)"
            >
              <Icon name="menu" />
            </button>
            <Transition
              enter-from-class="-translate-y-1 opacity-0"
              leave-to-class="opacity-0"
              enter-active-class="transition duration-150 ease-out-expo"
              leave-active-class="transition-opacity duration-100"
            >
              <div
                v-if="menuFor === v.id"
                :ref="setMenu"
                role="menu"
                aria-label="Thumbnail options"
                class="absolute top-full right-0 mt-1 w-48 rounded-md border border-line-strong bg-raised p-1 shadow-[0_10px_28px_rgb(0_0_0/0.5)]"
                @keydown="onMenuKey"
              >
                <button
                  v-for="a in ACTIONS"
                  :key="a.mode"
                  type="button"
                  role="menuitem"
                  class="flex h-8 w-full items-center gap-2 rounded-sm px-2.5 text-left text-small text-fg hover:bg-hover focus-visible:bg-hover focus-visible:outline-none"
                  @click="pick(v, a.mode)"
                >
                  <Icon :name="a.icon" class="text-fg-2" /> {{ a.label }}
                </button>
              </div>
            </Transition>
          </div>
        </article>
      </div>
    </div>

    <p v-else-if="!error && !loading" class="py-12 text-center text-small text-fg-3">No {{ kind === "reel" ? "Reels" : "videos" }} on this Page yet.</p>

    <div v-if="next" class="mt-4 text-center">
      <button class="btn btn-secondary" :disabled="loading" @click="load(true)">
        {{ loading ? "Loading…" : "Load more" }}
      </button>
    </div>
  </template>
  <Drawer
    :open="!!open"
    :locked="busy === 'applying'"
    :title="shown ? DRAWER_TITLE[shown.mode] : ''"
    :subtitle="shown ? label(shown.video) : undefined"
    @close="close"
  >
    <template v-if="shown">
      <p v-if="panelError" role="alert" class="mb-3 rounded-md bg-bad-soft px-3 py-2 text-small text-bad">
        {{ panelError }}
      </p>
      <p v-if="shown.video.kind === 'reel'" class="mb-3 text-cap text-fg-3">
        Facebook doesn't document whether this changes a Reel's cover. After using one, open the Reel to check.
      </p>

      <!-- Upload -->
      <template v-if="shown.mode === 'upload'">
        <input
          ref="fileInput"
          type="file"
          accept="image/jpeg,image/png,image/webp"
          class="sr-only"
          tabindex="-1"
          aria-hidden="true"
          @change="pickFile(($event.target as HTMLInputElement).files?.[0])"
        />
        <div class="flex flex-col gap-5">
          <button
            v-if="!uploaded"
            type="button"
            class="flex w-full flex-col items-center justify-center gap-2 rounded-md border-2 border-dashed px-6 py-12 text-center transition-colors"
            :class="dragging ? 'border-accent bg-accent/10' : 'border-line hover:border-line-strong'"
            @click="fileInput?.click()"
            @dragover.prevent="dragging = true"
            @dragleave="dragging = false"
            @drop.prevent="onDrop"
          >
            <Icon name="image" :size="24" class="text-fg-3" />
            <span class="text-body font-medium text-fg">Choose an image</span>
            <span class="text-cap text-fg-3">or drop it here · JPEG, PNG or WebP, up to 20 MB</span>
          </button>
          <template v-else>
            <AspectPicker v-model="aspect" :kind="shown.video.kind" :disabled="busy === 'applying'" />
            <div class="w-full">
              <div class="relative grid place-items-center overflow-hidden rounded-md bg-black" :class="FRAME[aspect]">
                <canvas
                  :ref="setCanvas"
                  role="img"
                  :aria-label="showTitle && titleText.trim() ? `Your image titled ${titleText.trim()}` : 'Your image'"
                  class="h-auto max-h-full w-auto max-w-full"
                />
              </div>
              <div class="mt-2 flex items-center gap-2 text-cap text-fg-3">
                <span class="min-w-0 truncate">{{ uploaded.name }} · cropped from the centre</span>
                <button
                  type="button"
                  class="ml-auto shrink-0 font-medium text-accent hover:underline"
                  :disabled="busy === 'applying'"
                  @click="fileInput?.click()"
                >
                  Choose another
                </button>
              </div>
              <TitleControls v-model:text="titleText" v-model:show="showTitle" v-model:title-style="titleStyle" />
            </div>
          </template>
        </div>
      </template>

      <!-- Frames -->
      <template v-else-if="shown.mode === 'frames'">
        <p v-if="busy === 'loading'" class="text-small text-fg-3">Loading Facebook's frames…</p>
        <p v-else-if="!frames.length && !panelError" class="text-small text-fg-3">Facebook has no frames for this video yet.</p>
        <div v-else role="radiogroup" aria-label="Frames" class="grid grid-cols-2 gap-2">
          <button
            v-for="f in frames"
            :key="f.id"
            role="radio"
            :aria-checked="chosen === f.id"
            class="relative overflow-hidden rounded-md border-2 bg-black"
            :class="chosen === f.id ? 'border-accent' : 'border-transparent hover:border-line-strong'"
            @click="chosen = f.id"
          >
            <img :src="f.uri" alt="Video frame" class="aspect-video w-full object-contain" loading="lazy" />
            <span v-if="f.isPreferred" class="absolute top-1 left-1 rounded bg-raised/90 px-1.5 text-cap text-fg-2">Current</span>
          </button>
        </div>
      </template>

      <!-- Artwork -->
      <template v-else>
        <div class="flex flex-col gap-5">
          <ModelPicker
            v-model="imageModel"
            v-model:default="defaultModel"
            :ratings="ratings"
            :disabled="busy === 'generating'"
            :generate-label="`${artworks.length ? 'Generate another' : 'Generate'} with ${currentModel.label}`"
            :generating="busy === 'generating'"
            :can-generate="!busy && !!currentModel.id"
            @generate="generate(shown!.video)"
            @stop="gen.stop()"
          />
          <AspectPicker v-model="aspect" :kind="shown.video.kind" :disabled="busy === 'generating'" />
          <div class="w-full">
            <div
              class="relative grid place-items-center overflow-hidden rounded-md bg-black"
              :class="FRAME[busy === 'generating' || !chosenArtwork ? aspect : (chosenArtwork.aspect ?? kindAspect(shown.video.kind))]"
            >
              <canvas
                v-if="chosenArtwork"
                :ref="setCanvas"
                role="img"
                :aria-label="showTitle && titleText.trim() ? `Generated artwork titled ${titleText.trim()}` : 'Generated artwork'"
                class="h-auto max-h-full w-auto max-w-full"
              />
              <span v-else class="px-6 text-center text-small text-fg-3">
                AI writes a cinematic art prompt from the title and description, then {{ currentModel.label }} paints it{{
                  currentModel.letters ? " with the title lettered in" : ""
                }}.
              </span>
              <Transition
                enter-from-class="opacity-0"
                leave-to-class="opacity-0"
                enter-active-class="transition-opacity duration-300 motion-reduce:transition-none"
                leave-active-class="transition-opacity duration-500 motion-reduce:transition-none"
              >
                <GeneratingTiles
                  v-if="busy === 'generating' || revealing"
                  :vertical="aspect !== '16:9'"
                  :src="tileSrc"
                  :revealing="revealing"
                  :steps="['Reading the movie…', 'Writing the art prompt…', `Painting with ${currentModel.label}…`]"
                />
              </Transition>
              <Transition
                enter-from-class="opacity-0"
                leave-to-class="opacity-0"
                enter-active-class="transition-opacity duration-200 motion-reduce:transition-none"
                leave-active-class="transition-opacity duration-300 motion-reduce:transition-none"
              >
                <div v-if="gen.stoppedNote.value" role="status" class="pointer-events-none absolute inset-x-0 bottom-3 grid place-items-center px-3">
                  <span class="flex items-center gap-2 rounded-full bg-app/90 px-3 py-1.5 text-small font-medium text-fg">
                    <span class="size-2 rounded-full bg-fg-3" aria-hidden="true" />
                    Stopped · nothing saved
                  </span>
                </div>
              </Transition>
            </div>
            <p v-if="gen.stoppedNote.value" class="mt-2 text-cap text-fg-3">
              If the model had already started painting, its provider may still bill that image.
            </p>
            <TitleControls v-if="chosenArtwork" v-model:text="titleText" v-model:show="showTitle" v-model:title-style="titleStyle" />
            <details v-if="chosenArtwork" class="mt-2 text-cap text-fg-3">
              <summary class="cursor-pointer hover:text-fg">Prompt</summary>
              <p class="mt-1 leading-relaxed">{{ chosenArtwork.prompt }}</p>
            </details>
            <p v-if="chosenArtwork" class="tnum mt-1 text-cap text-fg-3">
              {{ usageLine(chosenArtwork) }}
            </p>
            <div v-if="chosenArtwork" class="mt-2 flex items-center gap-2">
              <span class="text-small text-fg-2">Rate this draft</span>
              <StarRating
                :model-value="chosenArtwork.rating"
                :label="`Rate this ${modelById(chosenArtwork.model)?.label ?? ''} draft`"
                :disabled="ratingBusy"
                @update:model-value="rate(chosenArtwork!, $event)"
              />
              <span class="text-cap text-fg-3">Helps compare models</span>
            </div>
          </div>

          <div v-if="artworks.length">
            <p class="label mb-1.5">
              Your drafts
              <span class="tnum text-fg-3">({{ artworks.length }})</span>
            </p>
            <ul class="flex flex-wrap gap-2">
              <li v-for="a in artworks" :key="a.id" class="group relative">
                <button
                  class="relative block h-16 w-24 overflow-hidden rounded border-2 bg-black"
                  :class="chosen === a.id ? 'border-accent' : 'border-transparent hover:border-line-strong'"
                  :aria-pressed="chosen === a.id"
                  :aria-label="draftLabel(a)"
                  v-bind="draftHover.bind(a)"
                  @click="chosen = a.id"
                >
                  <img :src="artworkUrl(a.id)" alt="" class="size-full object-cover" loading="lazy" />
                  <span v-if="a.appliedAt" class="absolute top-0.5 left-0.5 rounded bg-raised/90 px-1 text-[10px] text-fg-2">Used</span>
                  <span v-if="a.rating" class="tnum absolute bottom-0.5 left-0.5 rounded bg-raised/90 px-1 text-[10px] text-fg-2"
                    ><span class="text-[#f5b942]">★</span> {{ a.rating }}</span
                  >
                </button>
                <button
                  type="button"
                  class="absolute -top-1.5 -right-1.5 grid size-6 place-items-center rounded-full border border-line-strong bg-raised text-fg-2 shadow transition-opacity hover:bg-hover hover:text-fg focus-visible:opacity-100 disabled:opacity-50 sm:opacity-0 sm:group-hover:opacity-100"
                  :aria-label="`Delete ${modelById(a.model)?.label ?? ''} draft from ${day(a.createdAt)}`"
                  :disabled="deleting === a.id || !!busy"
                  @click="removeDraft(a)"
                >
                  <Icon name="x" :size="12" />
                </button>
              </li>
            </ul>
            <DraftHoverCard
              :artwork="draftHover.artwork.value"
              :anchor="draftHover.anchor.value"
              :open="draftHover.open.value"
              :src="(a: Artwork) => artworkUrl(a.id)"
            />
          </div>
        </div>
      </template>
    </template>
    <template v-if="shown" #footer>
      <button
        v-if="shown.mode === 'frames' || (shown.mode === 'upload' && uploaded) || (shown.mode === 'artwork' && artworks.length)"
        class="btn btn-primary h-8 text-small"
        :disabled="(shown.mode === 'upload' ? !uploaded : !chosen) || !!busy"
        @click="apply(shown.video)"
      >
        <Icon name="check" />
        {{ busy === "applying" ? "Sending to Facebook…" : "Use on Facebook" }}
      </button>
      <button class="btn btn-ghost h-8 text-small" :disabled="busy === 'applying'" @click="close">Cancel</button>
    </template>
  </Drawer>
</template>

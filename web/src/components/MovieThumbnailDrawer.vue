<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { api, mediaUrl, movieArtworkUrl, type Artwork, type Batch, type Preflight } from "../api";
import AspectPicker from "./AspectPicker.vue";
import Drawer from "./Drawer.vue";
import GeneratingTiles from "./GeneratingTiles.vue";
import Icon from "./Icon.vue";
import DraftHoverCard from "./DraftHoverCard.vue";
import { useDraftHover } from "../lib/draftHover";
import { useStopGeneration } from "../lib/stopGeneration";
import ModelPicker from "./ModelPicker.vue";
import StarRating from "./StarRating.vue";
import TitleControls from "./TitleControls.vue";
import { formatCost, modelById, useImageModelChoice } from "../lib/imageModels";
import { canvasJpegBase64, drawTitled, isTitleStyle, loadImage, type Aspect, type TitleStyle } from "../lib/titleArt";
import { useAppStore } from "../stores/app";

/**
 * Thumbnail for a movie that isn't on Facebook yet: upload an image, capture a frame of the movie,
 * or generate AI artwork. Every source is cropped to a shape and can get a title, drawn in the
 * browser; the result is saved as the movie's thumbnail (one JPEG) and sent with the post.
 */
export type ThumbMode = "upload" | "frame" | "artwork";

const props = defineProps<{ batch: Batch; mode: ThumbMode | null }>();
const emit = defineEmits<{
  close: [];
  saved: [r: { batch: Batch; preflight: Preflight }];
}>();
const store = useAppStore();

const TITLES: Record<ThumbMode, string> = {
  upload: "Upload an image",
  frame: "Pick a frame",
  artwork: "Generate artwork",
};
const shownMode = ref<ThumbMode>("upload"); // keeps content while the drawer slides out
const busy = ref<"loading" | "saving" | "generating" | null>(null);
const error = ref<string | null>(null);

const kind = computed(() => props.batch.format);
const kindAspect = (): Aspect => (kind.value === "reel" ? "9:16" : "16:9");
const aspect = ref<Aspect>("16:9");
const titleText = ref("");
const showTitle = ref(false);
const savedStyle = localStorage.getItem("titleStyle");
const titleStyle = ref<TitleStyle>(isTitleStyle(savedStyle) ? savedStyle : "epic");
watch(titleStyle, (s) => localStorage.setItem("titleStyle", s));

const FRAME: Record<Aspect, string> = {
  "16:9": "aspect-video w-full",
  "9:16": "mx-auto aspect-[9/16] h-[60vh] max-w-full",
  "1:1": "mx-auto aspect-square h-[min(60vh,32rem)] max-w-full",
  "4:5": "mx-auto aspect-[4/5] h-[60vh] max-w-full",
};

// AI drafts for this movie (artwork mode).
const artworks = ref<Artwork[]>([]);
const chosen = ref<string | null>(null);
const chosenArtwork = computed(() => artworks.value.find((a) => a.id === chosen.value) ?? null);

// The picture being turned into the thumbnail (whatever the mode).
const source = ref<{ img: HTMLImageElement; label: string } | null>(null);
const canvasEl = ref<HTMLCanvasElement | null>(null);
const setCanvas = (el: unknown) => (canvasEl.value = (el as HTMLCanvasElement | null) ?? null);

watch(
  () => props.mode,
  async (m) => {
    if (!m) return;
    shownMode.value = m;
    error.value = null;
    source.value = null;
    chosen.value = null;
    aspect.value = kindAspect();
    titleText.value = props.batch.title;
    showTitle.value = m === "frame"; // a frame has no lettering; uploads and lettered art may
    if (m === "artwork") await openArtwork();
  },
);

watch(
  [source, titleText, showTitle, titleStyle, aspect, canvasEl, () => chosenArtwork.value?.aspect],
  async () => {
    const s = source.value;
    const c = canvasEl.value;
    if (!s || !c) return;
    const shape = shownMode.value === "artwork" ? (chosenArtwork.value?.aspect ?? kindAspect()) : aspect.value;
    try {
      await drawTitled(c, s.img, showTitle.value ? titleText.value : "", kind.value, titleStyle.value, shape);
    } catch (e) {
      error.value = e instanceof Error ? e.message : String(e);
    }
  },
  { flush: "post" },
);

const previewShape = computed<Aspect>(() => (shownMode.value === "artwork" ? (chosenArtwork.value?.aspect ?? aspect.value) : aspect.value));

// ---- Upload ----------------------------------------------------------------------------
const UPLOAD_TYPES = ["image/jpeg", "image/png", "image/webp"];
const MAX_SIDE = 2560; // plenty for a thumbnail; keeps the JPEG under the 3 MB send limit
const fileInput = ref<HTMLInputElement | null>(null);
const dragging = ref(false);

async function shrink(img: HTMLImageElement) {
  const scale = MAX_SIDE / Math.max(img.naturalWidth, img.naturalHeight);
  if (scale >= 1) return img;
  const c = document.createElement("canvas");
  c.width = Math.round(img.naturalWidth * scale);
  c.height = Math.round(img.naturalHeight * scale);
  c.getContext("2d")!.drawImage(img, 0, 0, c.width, c.height);
  return loadImage(c.toDataURL("image/jpeg", 0.92));
}

async function pickFile(file: File | undefined) {
  if (!file) return;
  error.value = null;
  if (!UPLOAD_TYPES.includes(file.type)) return void (error.value = "Choose a JPEG, PNG or WebP image.");
  if (file.size > 20 * 1024 ** 2) return void (error.value = "That image is over 20 MB. Choose a smaller one.");
  const url = URL.createObjectURL(file);
  try {
    source.value = {
      img: await shrink(await loadImage(url)),
      label: file.name,
    };
  } catch {
    error.value = "That file couldn't be opened as an image.";
  } finally {
    URL.revokeObjectURL(url);
    if (fileInput.value) fileInput.value.value = "";
  }
}

// ---- Frame -----------------------------------------------------------------------------
const videoEl = ref<HTMLVideoElement | null>(null);
async function captureFrame() {
  const v = videoEl.value;
  if (!v || !v.videoWidth) return void (error.value = "The video hasn't loaded yet. Play or seek it first.");
  error.value = null;
  const c = document.createElement("canvas");
  c.width = v.videoWidth;
  c.height = v.videoHeight;
  c.getContext("2d")!.drawImage(v, 0, 0);
  const t = Math.floor(v.currentTime);
  source.value = {
    img: await shrink(await loadImage(c.toDataURL("image/jpeg", 0.92))),
    label: `Frame at ${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}`,
  };
}

// ---- Artwork ---------------------------------------------------------------------------
const { imageModel, defaultModel, currentModel, reset: resetModel } = useImageModelChoice();
const ratings = ref<Record<string, { average: number; count: number }>>({});
const tileSrc = ref<string | undefined>();
const revealing = ref(false);
const deleting = ref<string | null>(null);
const images = new Map<string, Promise<HTMLImageElement>>();

async function openArtwork() {
  resetModel();
  if (store.isOwner)
    api
      .modelRatings()
      .then((r) => (ratings.value = r.ratings))
      .catch(() => undefined);
  busy.value = "loading";
  try {
    artworks.value = (await api.movieArtwork(props.batch.id)).artwork;
    chosen.value = artworks.value[0]?.id ?? null;
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    busy.value = null;
  }
}

watch(chosenArtwork, async (a) => {
  if (shownMode.value !== "artwork") return;
  if (!a) return void (source.value = null);
  titleText.value = a.title || props.batch.title;
  showTitle.value = !a.lettered; // the model already lettered it
  if (!images.has(a.id)) images.set(a.id, loadImage(movieArtworkUrl(props.batch.id, a.id)));
  try {
    source.value = {
      img: await images.get(a.id)!,
      label: modelById(a.model)?.label ?? a.model,
    };
  } catch (e) {
    images.delete(a.id);
    error.value = e instanceof Error ? e.message : String(e);
  }
});

async function generate() {
  tileSrc.value = chosenArtwork.value ? movieArtworkUrl(props.batch.id, chosenArtwork.value.id) : undefined;
  revealing.value = false;
  busy.value = "generating";
  error.value = null;
  try {
    const { artwork } = await api.generateMovieArtwork(props.batch.id, imageModel.value, aspect.value, gen.begin());
    artworks.value = [artwork, ...artworks.value];
    chosen.value = artwork.id;
    revealing.value = true;
    setTimeout(() => (revealing.value = false), 1100);
  } catch (e) {
    if (!gen.handled(e)) error.value = e instanceof Error ? e.message : String(e);
  } finally {
    busy.value = null;
  }
}

async function removeDraft(a: Artwork) {
  if (!confirm(`Delete this ${modelById(a.model)?.label ?? ""} draft? It can't be brought back.`)) return;
  deleting.value = a.id;
  try {
    await api.deleteMovieArtwork(props.batch.id, a.id);
    const i = artworks.value.findIndex((x) => x.id === a.id);
    artworks.value.splice(i, 1);
    if (chosen.value === a.id) chosen.value = artworks.value[Math.min(i, artworks.value.length - 1)]?.id ?? null;
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    deleting.value = null;
  }
}

async function rate(a: Artwork, value: number | null) {
  const before = a.rating;
  a.rating = value;
  try {
    await api.rateArtwork(a.id, value);
  } catch (e) {
    a.rating = before;
    error.value = e instanceof Error ? e.message : String(e);
  }
}

const usageLine = (a: Artwork) => [modelById(a.model)?.label ?? a.model, formatCost(a.costUsd)].filter(Boolean).join(" · ");
const day = (iso: string) =>
  new Date(iso).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
  });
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

// ---- Save ------------------------------------------------------------------------------
async function save() {
  if (!source.value || !canvasEl.value) return;
  busy.value = "saving";
  error.value = null;
  try {
    const jpeg = await canvasJpegBase64(canvasEl.value);
    const r = await api.setMovieThumbnail(props.batch.id, {
      jpeg,
      source: shownMode.value,
      artworkId: shownMode.value === "artwork" ? (chosen.value ?? undefined) : undefined,
    });
    emit("saved", r);
    busy.value = null;
    emit("close");
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
    busy.value = null;
  }
}

function close() {
  if (busy.value === "saving") return;
  gen.stop(); // closing mid-generation stops it rather than leaving it running
  emit("close");
}
</script>

<template>
  <Drawer :open="!!mode" :locked="busy === 'saving'" :title="TITLES[shownMode]" :subtitle="batch.title" @close="close">
    <p v-if="error" role="alert" class="mb-3 rounded-md bg-bad-soft px-3 py-2 text-small text-bad">
      {{ error }}
    </p>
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
      <!-- Source -->
      <button
        v-if="shownMode === 'upload' && !source"
        type="button"
        class="flex w-full flex-col items-center justify-center gap-2 rounded-md border-2 border-dashed px-6 py-12 text-center transition-colors"
        :class="dragging ? 'border-accent bg-accent/10' : 'border-line hover:border-line-strong'"
        @click="fileInput?.click()"
        @dragover.prevent="dragging = true"
        @dragleave="dragging = false"
        @drop.prevent="((dragging = false), pickFile($event.dataTransfer?.files[0]))"
      >
        <Icon name="image" :size="24" class="text-fg-3" />
        <span class="text-body font-medium text-fg">Choose an image</span>
        <span class="text-cap text-fg-3">or drop it here · JPEG, PNG or WebP, up to 20 MB</span>
      </button>

      <div v-if="shownMode === 'frame'">
        <template v-if="batch.videoPath">
          <video
            ref="videoEl"
            :src="mediaUrl(batch, 'video')"
            controls
            muted
            playsinline
            preload="metadata"
            class="w-full rounded-md bg-black"
            :class="kind === 'reel' ? 'mx-auto max-h-[45vh]' : 'aspect-video'"
          />
          <div class="mt-2 flex items-center gap-2">
            <span class="text-cap text-fg-3">Pause or seek to the moment you want.</span>
            <button type="button" class="btn btn-secondary ml-auto h-8 text-small" :disabled="busy === 'saving'" @click="captureFrame">
              <Icon name="film" />
              {{ source ? "Capture again" : "Capture this frame" }}
            </button>
          </div>
        </template>
        <p v-else class="text-small text-fg-3">Upload the movie first to pick a frame from it.</p>
      </div>

      <template v-if="shownMode === 'artwork'">
        <p v-if="!batch.pageId" class="rounded-md bg-raised px-3 py-2 text-small text-fg-2">
          Choose the Facebook Page for this movie first; artwork counts toward that Page's daily limit.
        </p>
        <ModelPicker
          v-model="imageModel"
          v-model:default="defaultModel"
          :ratings="ratings"
          :disabled="busy === 'generating'"
          :generate-label="`${artworks.length ? 'Generate another' : 'Generate'} with ${currentModel.label}`"
          :generating="busy === 'generating'"
          :can-generate="!busy && !!batch.pageId && !!currentModel.id"
          @generate="generate"
          @stop="gen.stop()"
        />
        <AspectPicker v-model="aspect" :kind="kind" :disabled="busy === 'generating'" />
      </template>

      <!-- Shape (upload and frame; artwork keeps the shape it was painted for) -->
      <AspectPicker v-if="shownMode !== 'artwork' && source" v-model="aspect" :kind="kind" :disabled="busy === 'saving'" />

      <!-- Preview -->
      <div v-if="source || shownMode === 'artwork'" class="w-full">
        <div class="relative grid place-items-center overflow-hidden rounded-md bg-black" :class="FRAME[busy === 'generating' ? aspect : previewShape]">
          <canvas
            v-if="source"
            :ref="setCanvas"
            role="img"
            :aria-label="showTitle && titleText.trim() ? `Thumbnail titled ${titleText.trim()}` : 'Thumbnail preview'"
            class="h-auto max-h-full w-auto max-w-full"
          />
          <span v-else-if="busy === 'loading'" class="text-small text-fg-3">Loading drafts…</span>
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
        <p v-if="gen.stoppedNote.value" class="mt-2 text-cap text-fg-3">If the model had already started painting, its provider may still bill that image.</p>
        <div v-if="source && shownMode !== 'artwork'" class="mt-2 flex items-center gap-2 text-cap text-fg-3">
          <span class="min-w-0 truncate">{{ source.label }} · cropped from the centre</span>
          <button
            v-if="shownMode === 'upload'"
            type="button"
            class="ml-auto shrink-0 font-medium text-accent hover:underline"
            :disabled="busy === 'saving'"
            @click="fileInput?.click()"
          >
            Choose another
          </button>
        </div>
        <TitleControls v-if="source" v-model:text="titleText" v-model:show="showTitle" v-model:title-style="titleStyle" />
        <template v-if="shownMode === 'artwork' && chosenArtwork">
          <details class="mt-2 text-cap text-fg-3">
            <summary class="cursor-pointer hover:text-fg">Prompt</summary>
            <p class="mt-1 leading-relaxed">{{ chosenArtwork.prompt }}</p>
          </details>
          <p class="tnum mt-1 text-cap text-fg-3">
            {{ usageLine(chosenArtwork) }}
          </p>
          <div v-if="store.isOwner" class="mt-2 flex items-center gap-2">
            <span class="text-small text-fg-2">Rate this draft</span>
            <StarRating
              :model-value="chosenArtwork.rating"
              :label="`Rate this ${modelById(chosenArtwork.model)?.label ?? ''} draft`"
              @update:model-value="rate(chosenArtwork!, $event)"
            />
          </div>
        </template>
      </div>

      <div v-if="shownMode === 'artwork' && artworks.length">
        <p class="label mb-1.5">
          Drafts <span class="tnum text-fg-3">({{ artworks.length }})</span>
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
              <img :src="movieArtworkUrl(batch.id, a.id)" alt="" class="size-full object-cover" loading="lazy" />
              <span v-if="a.appliedAt" class="absolute top-0.5 left-0.5 rounded bg-raised/90 px-1 text-[10px] text-fg-2">Used</span>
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
          :src="(a: Artwork) => movieArtworkUrl(batch.id, a.id)"
        />
      </div>
    </div>

    <template #footer>
      <button v-if="source" class="btn btn-primary h-8 text-small" :disabled="!!busy" @click="save">
        <Icon name="check" />
        {{ busy === "saving" ? "Saving…" : "Use as thumbnail" }}
      </button>
      <button class="btn btn-ghost h-8 text-small" :disabled="busy === 'saving'" @click="close">Cancel</button>
    </template>
  </Drawer>
</template>

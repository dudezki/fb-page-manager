<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import { api, type Artwork, type ArtworkRequest } from "../api";
import { noReference, referenceToSend } from "../lib/artworkReference";
import { canvasJpegBase64, drawCropped, loadImage, type ArtKind, type Aspect } from "../lib/cropImage";
import { useDraftHover } from "../lib/draftHover";
import { duration as clock } from "../format";
import { formatCost, modelById, useImageModelChoice } from "../lib/imageModels";
import { bestShape } from "../lib/shapes";
import { useStopGeneration } from "../lib/stopGeneration";
import { useAppStore } from "../stores/app";
import type { AlsoYouTube as Also } from "../composables/useAlsoYouTube";
import AlsoYouTube from "./AlsoYouTube.vue";
import ArtDirectionFields from "./ArtDirectionFields.vue";
import DraftHoverCard from "./DraftHoverCard.vue";
import Drawer from "./Drawer.vue";
import GeneratingTiles from "./GeneratingTiles.vue";
import Icon from "./Icon.vue";
import ModelPicker from "./ModelPicker.vue";
import ReferencePhoto from "./ReferencePhoto.vue";
import SkeletonRegion from "./SkeletonRegion.vue";
import StarRating from "./StarRating.vue";

/** Where the drafts live: a movie not on Facebook yet, or a video already on the Page. */
export interface ArtworkHost {
  list: () => Promise<{ artwork: Artwork[] }>;
  generate: (body: ArtworkRequest, signal: AbortSignal) => Promise<{ artwork: Artwork }>;
  remove: (id: string) => Promise<unknown>;
  src: (id: string) => string;
  /** Makes the draft the thumbnail. The drawer closes once this resolves, unless it says false. */
  use: (a: Artwork, jpeg: string) => Promise<boolean | void>;
}

/**
 * AI artwork as a thumbnail (Figma 87, 90): the reference and the words on the left, the result in its own shape on
 * the right. The model paints the title in; nothing is drawn on here. An uploaded photo or a frame is let go when this closes.
 */
const props = defineProps<{
  open: boolean;
  subtitle?: string;
  pageId: string | null;
  kind: ArtKind;
  host: ArtworkHost;
  /** The thumbnail in use, for the tiles' colours before there is a draft. */
  cover?: string | null;
  /** The video to take a frame from; without one, that choice isn't offered. */
  videoSrc?: string | null;
  useLabel: string;
  usingLabel: string;
  /** The checkbox for the video's YouTube copy. */
  also?: Also;
}>();
const emit = defineEmits<{ close: [] }>();
const store = useAppStore();

const busy = ref<"loading" | "saving" | "generating" | null>(null);
const error = ref<string | null>(null);
const failed = ref<string | null>(null); // why the last picture couldn't be made; shown in its place
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

const aspect = ref<Aspect>("16:9");
const title = ref("");
const notes = ref("");
const reference = ref(noReference());

// The pick inside the drawer only applies to this session unless it is made the default.
const { imageModel, defaultModel, currentModel, reset: resetModel } = useImageModelChoice();
const toSend = computed(() => referenceToSend(reference.value));
const sending = computed(() => (currentModel.value.references ? toSend.value : null));
const onFrame = computed(() => reference.value.source === "frame");
const frameProblem = ref(false);
/** Generating before the first frame is there would quietly make a picture without it. */
const frameOpening = computed(() => onFrame.value && !reference.value.frame && !frameProblem.value);
const warning = computed(() =>
  toSend.value && currentModel.value.id && !currentModel.value.references
    ? `${currentModel.value.label} can't use reference photos, so your ${onFrame.value ? "frame" : toSend.value.images > 1 ? "photos" : "photo"} won't be sent. Pick a model that can.`
    : null,
);
const steps = computed(() => [
  "Reading the movie…",
  "Writing the art prompt…",
  !sending.value ? `Painting with ${currentModel.value.label}…` : reference.value.source === "character" ? `Painting ${reference.value.character!.name}…` : onFrame.value ? "Painting from your frame…" : "Painting from your photo…",
]);

// ---- Drafts ----
const drafts = ref<Artwork[]>([]);
const chosenId = ref<string | null>(null);
const chosen = computed(() => drafts.value.find((a) => a.id === chosenId.value) ?? null);
const ratings = ref<Record<string, { average: number; count: number }>>({});
const loadRatings = () =>
  store.isOwner
    ? api
        .modelRatings()
        .then((r) => void (ratings.value = r.ratings))
        .catch(() => undefined)
    : undefined;

const revealing = ref(false); // the tiles are clearing off the new picture
let visit = 0; // each opening; an answer that comes back after closing belongs to nobody
const gen = useStopGeneration();
watch(
  () => props.open,
  async (open) => {
    const mine = ++visit;
    reference.value = noReference();
    if (!open) {
      gen.stop();
      busy.value = null;
      return;
    }
    error.value = failed.value = chosenId.value = null;
    drafts.value = [];
    title.value = notes.value = "";
    aspect.value = bestShape(props.kind);
    revealing.value = frameProblem.value = false;
    resetModel();
    void loadRatings();
    busy.value = "loading";
    try {
      const { artwork } = await props.host.list();
      if (mine !== visit) return;
      drafts.value = artwork;
      chosenId.value = artwork[0]?.id ?? null;
      title.value = artwork[0]?.title ?? ""; // carry on with the title of the latest draft
    } catch (e) {
      if (mine === visit) error.value = message(e);
    }
    if (mine === visit) busy.value = null;
  },
  { immediate: true },
);

const top = ref<HTMLElement | null>(null);
const tileSrc = ref<string | undefined>();
let revealTimer: ReturnType<typeof setTimeout> | undefined;
async function generate() {
  if (busy.value) return;
  const mine = visit;
  tileSrc.value = chosen.value ? props.host.src(chosen.value.id) : (props.cover ?? undefined);
  clearTimeout(revealTimer);
  revealing.value = false;
  busy.value = "generating";
  error.value = failed.value = null;
  // On phones, "Try again" can be below the Stop button.
  if (matchMedia("(width < 48rem)").matches) void nextTick(() => top.value?.scrollIntoView({ block: "center" }));
  try {
    const signal = gen.begin();
    const sent = await sending.value?.get();
    if (mine !== visit) return;
    const { artwork } = await props.host.generate({ model: imageModel.value, aspect: aspect.value, title: title.value.trim(), instructions: notes.value.trim(), reference: sent }, signal);
    if (mine !== visit) return;
    if (!title.value.trim()) title.value = artwork.title ?? ""; // show the title the AI picked; still editable
    drafts.value = [artwork, ...drafts.value];
    chosenId.value = artwork.id;
    revealing.value = true;
    revealTimer = setTimeout(() => (revealing.value = false), 1100);
  } catch (e) {
    if (mine === visit && !gen.handled(e)) failed.value = message(e);
  }
  if (mine === visit) busy.value = null;
}

const deleting = ref<string | null>(null);
async function removeDraft(a: Artwork) {
  if (!confirm(`Delete this ${modelById(a.model)?.label ?? ""} draft? It can't be brought back.`)) return;
  deleting.value = a.id;
  error.value = null;
  try {
    await props.host.remove(a.id);
    const i = drafts.value.findIndex((x) => x.id === a.id);
    drafts.value = drafts.value.filter((x) => x.id !== a.id);
    if (chosenId.value === a.id) chosenId.value = drafts.value[Math.min(i, drafts.value.length - 1)]?.id ?? null;
  } catch (e) {
    error.value = message(e);
  } finally {
    deleting.value = null;
  }
}
async function rate(a: Artwork, value: number | null) {
  const before = a.rating;
  a.rating = value; // optimistic
  error.value = null;
  try {
    await api.rateArtwork(a.id, value);
    void loadRatings();
  } catch (e) {
    a.rating = before;
    error.value = message(e);
  }
}

// ---- The result box ----
const RATIO: Record<Aspect, number> = { "16:9": 16 / 9, "9:16": 9 / 16, "1:1": 1, "4:5": 4 / 5 };
const GRID: Record<Aspect, [number, number]> = { "16:9": [12, 7], "9:16": [6, 10], "1:1": [8, 8], "4:5": [6, 8] };
const boxAspect = computed<Aspect>(() => (busy.value === "generating" || !chosen.value ? aspect.value : (chosen.value.aspect ?? bestShape(props.kind))));
const tilesOn = computed(() => busy.value === "generating" || revealing.value);
const empty = computed(() => !chosen.value && !tilesOn.value && busy.value !== "loading");

const canvas = ref<HTMLCanvasElement | null>(null);
const setCanvas = (el: unknown) => (canvas.value = (el as HTMLCanvasElement | null) ?? null);
const drawnId = ref<string | null>(null); // the draft on the canvas; only that one can be used
const images = new Map<string, Promise<HTMLImageElement>>();
watch(
  [chosen, canvas],
  async () => {
    const a = chosen.value;
    const c = canvas.value;
    if (!a || !c) return void (drawnId.value = null);
    if (!images.has(a.id)) images.set(a.id, loadImage(props.host.src(a.id)));
    try {
      const img = await images.get(a.id)!;
      if (chosen.value?.id !== a.id || canvas.value !== c) return;
      drawCropped(c, img, a.aspect ?? bestShape(props.kind));
      drawnId.value = a.id;
    } catch (e) {
      images.delete(a.id);
      error.value = message(e);
    }
  },
  { flush: "post" },
);
function choose(a: Artwork) {
  chosenId.value = a.id;
  failed.value = null;
}

const MAY_BILL = "If the model had already started painting, its provider may still bill that image.";
const from = (a: Artwork) => (a.frameAt != null ? `Frame at ${clock(a.frameAt)}` : a.refsUsed ? `${a.refsUsed} reference${a.refsUsed > 1 ? "s" : ""}` : "");
const usage = (a: Artwork) => [modelById(a.model)?.label ?? a.model, from(a), formatCost(a.costUsd)].filter(Boolean).join(" · ");
const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
/** Spoken summary of a draft, matching the hover card. */
const draftLabel = (a: Artwork) =>
  [`${modelById(a.model)?.label ?? "Draft"} draft from ${day(a.createdAt)}`, a.frameAt != null ? `made from the frame at ${clock(a.frameAt)}` : a.refsUsed ? "made from a reference" : "", a.rating ? `rated ${a.rating} of 5` : "not rated", formatCost(a.costUsd), a.appliedAt ? "used" : ""].filter(Boolean).join(", ");
const draftHover = useDraftHover();

const locked = computed(() => busy.value === "saving" || !!props.also?.sending);
watch(chosenId, () => props.also?.forget());
async function save() {
  const a = chosen.value;
  if (!a || !canvas.value || drawnId.value !== a.id) return;
  busy.value = "saving";
  error.value = null;
  try {
    const finished = await props.host.use(a, await canvasJpegBase64(canvas.value));
    busy.value = null;
    if (finished !== false) emit("close");
  } catch (e) {
    error.value = message(e);
    busy.value = null;
  }
}
function close() {
  if (!locked.value) emit("close"); // closing mid-generation stops it (see the watcher on `open`)
}
</script>

<template>
  <Drawer :open="open" :locked="locked" title="Generate artwork" :subtitle="subtitle" wide @close="close">
    <p v-if="error" role="alert" class="notice notice-bad mb-3">{{ error }}</p>
    <slot name="intro" />
    <div class="studio" :class="[RATIO[boxAspect] < 1 ? 'tall' : 'flat', { framed: onFrame }]">
      <div ref="top" class="picker">
        <ModelPicker
          v-model="imageModel"
          v-model:default="defaultModel"
          v-model:aspect="aspect"
          :page-id="pageId"
          :kind="kind"
          :ratings="ratings"
          :needs-references="!!toSend"
          :disabled="busy === 'generating'"
          :generate-label="`${drafts.length ? 'Generate another' : 'Generate'} with ${currentModel.label}`"
          :generating="busy === 'generating'"
          :can-generate="!busy && !!pageId && !!currentModel.id && !frameOpening"
          @generate="generate"
          @stop="gen.stop()"
        />
      </div>
      <ReferencePhoto v-model="reference" class="reference" :page-id="pageId" :disabled="busy === 'generating'" :warning="warning" :video-src="videoSrc" :tall="kind === 'reel'" @problem="frameProblem = $event" />
      <ArtDirectionFields v-model:title="title" v-model:instructions="notes" class="words" :disabled="busy === 'generating'" />

      <section class="result" aria-label="Result">
        <div class="box-area">
          <div class="box relative overflow-hidden rounded-xl" :class="empty ? 'border border-dashed border-line-strong' : 'bg-black'" :style="{ aspectRatio: String(RATIO[boxAspect]), '--r': String(RATIO[boxAspect]) }">
            <canvas v-if="chosen" :ref="setCanvas" role="img" :aria-label="chosen.lettered && chosen.title ? `Generated artwork titled ${chosen.title}` : 'Generated artwork'" class="block size-full" />
            <SkeletonRegion v-else-if="busy === 'loading'" label="Loading drafts…" class="absolute inset-0"><span class="bone absolute inset-0" /></SkeletonRegion>
            <p v-else-if="!tilesOn && !failed && !gen.stoppedNote.value" class="absolute inset-0 grid place-items-center px-5 text-center text-cap text-fg-3">
              AI writes a cinematic art prompt from the title and description, then {{ currentModel.label }} paints it with the title lettered in.
            </p>
            <Transition
              enter-from-class="opacity-0"
              leave-to-class="opacity-0"
              enter-active-class="transition-opacity duration-300 motion-reduce:transition-none"
              leave-active-class="transition-opacity duration-500 motion-reduce:transition-none"
            >
              <GeneratingTiles v-if="tilesOn" :grid="GRID[boxAspect]" :src="tileSrc" :revealing="revealing" :steps="steps" />
            </Transition>
            <!-- Over a draft these lie on its lower edge; with nothing there yet they stand in the middle. -->
            <div v-if="failed" role="alert" class="absolute inset-x-0 flex flex-col items-center gap-2.5 px-4 text-center" :class="chosen ? 'bottom-0 bg-app py-3' : 'inset-y-0 justify-center'">
              <Icon name="alert" :size="20" class="text-bad" />
              <p class="text-small text-fg-2 wrap-anywhere">{{ failed }}</p>
              <button type="button" class="btn btn-secondary" :disabled="!!busy || !currentModel.id" @click="generate">Try again</button>
            </div>
            <div v-else-if="gen.stoppedNote.value" role="status" class="pointer-events-none absolute inset-x-0 grid place-content-center justify-items-center px-3" :class="chosen ? 'bottom-3' : 'inset-y-0'">
              <span class="flex items-center gap-2 rounded-full bg-app/90 px-3 py-1.5 text-small font-medium text-fg"><span class="size-2 rounded-full bg-fg-3" aria-hidden="true" />Stopped · nothing saved</span>
              <!-- Without drafts there is no row below on smaller screens, and adding one would push the fields. -->
              <p v-if="!drafts.length" class="mt-2 text-center text-cap text-fg-3 lg:hidden">{{ MAY_BILL }}</p>
            </div>
          </div>
        </div>

        <div class="meta" :class="{ 'max-lg:hidden': !drafts.length }">
          <!-- One row, always there, so a note never moves the drafts. -->
          <div class="flex min-h-9 items-center justify-between gap-3">
            <p v-if="gen.stoppedNote.value" class="text-cap text-fg-3">{{ MAY_BILL }}</p>
            <template v-else-if="chosen && !tilesOn">
              <p class="tnum min-w-0 truncate text-cap text-fg-3" :title="usage(chosen)">{{ usage(chosen) }}</p>
              <StarRating v-if="store.isOwner" class="shrink-0" :model-value="chosen.rating" :label="`Rate this ${modelById(chosen.model)?.label ?? ''} draft`" @update:model-value="rate(chosen!, $event)" />
            </template>
          </div>
          <details v-if="chosen" class="mt-1 text-cap text-fg-3">
            <summary class="cursor-pointer hover:text-fg max-md:py-3">Prompt</summary>
            <p class="mt-1 leading-relaxed whitespace-pre-line wrap-anywhere">{{ chosen.prompt }}</p>
          </details>
          <div v-if="drafts.length" class="mt-3">
            <p class="label mb-1.5">Your drafts <span class="tnum text-fg-3">({{ drafts.length }})</span></p>
            <ul class="flex flex-wrap gap-2">
              <li v-for="a in drafts" :key="a.id" class="group relative">
                <button
                  type="button"
                  class="relative block h-16 overflow-hidden rounded border-2 bg-black"
                  :class="chosenId === a.id ? 'border-accent' : 'border-transparent hover:border-line-strong'"
                  :style="{ aspectRatio: String(RATIO[a.aspect ?? bestShape(kind)]) }"
                  :aria-pressed="chosenId === a.id"
                  :aria-label="draftLabel(a)"
                  :disabled="tilesOn"
                  v-bind="draftHover.bind(a)"
                  @click="choose(a)"
                >
                  <img :src="host.src(a.id)" alt="" class="size-full object-cover" loading="lazy" />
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
            <DraftHoverCard :artwork="draftHover.artwork.value" :anchor="draftHover.anchor.value" :open="draftHover.open.value" :src="(a: Artwork) => host.src(a.id)" />
          </div>
        </div>
      </section>
    </div>

    <template #footer>
      <button v-if="drafts.length && !also?.failed" type="button" class="btn btn-primary max-md:flex-1" :disabled="!chosen || drawnId !== chosenId || !!busy" @click="save">
        <Icon name="check" />
        <template v-if="busy === 'saving'">{{ also?.on ? "Saving…" : usingLabel }}</template>
        <span v-else><template v-if="also?.on">Use on <span class="md:hidden">both</span><span class="max-md:hidden">Facebook and YouTube</span></template><template v-else>{{ useLabel }}</template></span>
      </button>
      <AlsoYouTube v-if="also?.failed" :also="also" />
      <button v-if="!also?.failed" type="button" class="btn btn-ghost" :disabled="locked" @click="close">Cancel</button>
      <AlsoYouTube v-if="also && !also.failed && drafts.length" class="md:ml-3" :also="also" :disabled="!!busy" />
    </template>
  </Drawer>
</template>

<style scoped>
/* Large screens: the form left, the result right. Tablets: one column, result first. Phones: a tall picture sits
   beside the photo, a wide one above it; ReferencePhoto and .result hand their parts to this grid there. */
.studio {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 400px);
  grid-template-rows: auto auto auto 1fr;
  grid-template-areas: "picker result" "reference result" "words result" ". result";
  gap: 20px 32px;
}
.picker {
  grid-area: picker;
  min-width: 0;
}
.reference {
  grid-area: reference;
  min-width: 0;
}
.words {
  grid-area: words;
}
.result {
  grid-area: result;
  min-width: 0;
}
.box-area {
  display: grid;
  justify-items: center;
  min-width: 0;
}
.box {
  width: min(100%, calc((100dvh - 330px) * var(--r)));
}
.meta {
  margin-top: 8px;
  min-width: 0;
}
@media (width < 64rem) {
  .studio {
    grid-template-columns: minmax(0, 1fr);
    grid-template-rows: none;
    grid-template-areas: "picker" "box" "meta" "reference" "words";
    gap: 20px;
  }
  .result {
    display: contents;
  }
  .box-area {
    grid-area: box;
  }
  .meta {
    grid-area: meta;
    margin-top: -12px;
  }
  .box {
    width: min(100%, calc(48dvh * var(--r)));
  }
}
@media (width < 48rem) {
  .studio {
    gap: 14px 12px;
  }
  .studio.flat {
    grid-template-areas: "picker" "box" "meta" "head" "photo" "note" "words";
  }
  .studio.tall {
    grid-template-columns: minmax(0, 2fr) minmax(0, 3fr);
    grid-template-areas: "picker picker" "head head" "photo box" "note note" "meta meta" "words words";
  }
  .studio.flat.framed {
    grid-template-areas: "picker" "box" "meta" "head" "strip" "photo" "note" "words";
  }
  .studio.tall.framed {
    grid-template-areas: "picker picker" "head head" "strip strip" "photo box" "note note" "meta meta" "words words";
  }
  .meta {
    margin-top: -6px;
  }
  .box {
    width: 100%;
  }
  .tall :deep(.ref-tile) {
    flex-direction: column;
    align-items: stretch;
  }
  .tall :deep(.ref-add) {
    aspect-ratio: 4 / 5;
  }
  .tall :deep(.ref-thumb),
  .tall :deep(.ref-img) {
    width: 100%;
  }
  .tall :deep(.ref-actions) {
    flex-direction: column;
  }
}
</style>

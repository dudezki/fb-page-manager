<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { aiImageUrl, api, STUDIO_LIMITS, type AiImage, type Character, type PhotoStyle } from "../api";
import { useAiJob } from "../composables/useAiJob";
import { when } from "../format";
import { assetsApi, type LostPart, type ReuseStart } from "../lib/assetsApi";
import { fileToJpegBase64, type Aspect } from "../lib/cropImage";
import { referencePlan, type ReferenceIds, type ReferenceKind } from "../lib/referencePhotos";
import { formatCost, modelById, useImageModelChoice } from "../lib/imageModels";
import { listNames } from "../lib/wardrobe";
import { useStopGeneration } from "../lib/stopGeneration";
import AiStatus from "./AiStatus.vue";
import GeneratingTiles from "./GeneratingTiles.vue";
import IconButton from "./IconButton.vue";
import StarRating from "./StarRating.vue";
import Icon from "./Icon.vue";
import ModelPicker from "./ModelPicker.vue";
import ReferencePhotos from "./ReferencePhotos.vue";
import PresetPicker from "./PresetPicker.vue";
import type { CustomOutfit } from "../lib/wardrobeApi";

/**
 * Generate asset (Figma 31): New Post's image generator in the Assets drawer. Every image it makes, and every
 * upload, is saved to the library at once. Clothes and background photos stay out of it.
 * `reuse` starts it filled in with what an earlier photo was made with (Figma 80); the photo itself is never changed.
 */
const props = defineProps<{ pageId: string; characters: Character[]; reuse?: ReuseStart | null }>();
const from = props.reuse?.setup;
const emit = defineEmits<{ saved: [id: string]; busy: [busy: boolean]; post: [id: string]; motion: [id: string] }>();

const mode = ref<"generate" | "upload">("generate");
const prompt = ref(from?.prompt ?? "");
const characterId = ref<string | null>(from?.characterId ?? null);
const character = computed(() => props.characters.find((c) => c.id === characterId.value) ?? null);
const style = ref<PhotoStyle>(from?.style ?? "phone");
const shot = ref<string | null>(from?.shot ?? null);
const mood = ref<string | null>(from?.mood ?? null);
const outfit = ref<string | null>(from?.outfit ?? null);
const outfitColour = ref<string | null>(from?.outfitColour ?? null);
const outfitCustom = ref<CustomOutfit | null>(from?.outfitCustom ?? null);
const outfitOccasion = ref<string | null>(from?.outfitOccasion ?? null);
const hair = ref<string | null>(from?.hair ?? null);
const hairColour = ref<string | null>(from?.hairColour ?? null);
const hairBangs = ref<string | null>(from?.hairBangs ?? null);
const place = ref<string | null>(from?.place ?? null);
const environment = ref<string | null>(from?.environment ?? null);
const STYLE_LABELS: Record<PhotoStyle, string> = { phone: "Phone photo", editorial: "Editorial", as_written: "As written" };
const aspect = ref<Aspect>(from?.aspect ?? "4:5");
const { imageModel, defaultModel, currentModel } = useImageModelChoice();
if (from?.model) imageModel.value = from.model;
const made = ref<AiImage[]>([]);
const error = ref<string | null>(null);

const usage = (i: AiImage) =>
  [modelById(i.model ?? "")?.label ?? i.model, i.refsUsed ? `${i.refsUsed} refs` : "", formatCost(i.costUsd)].filter(Boolean).join(" · ");

// ---- Your own clothes and background photo: this drawer's only, dropped when it closes ----
const refPhotos = ref<ReferenceIds>({ clothes: from?.clothesId ?? null, background: from?.backgroundId ?? null });
async function saveRef(kind: ReferenceKind, jpeg: string) {
  const { id } = await assetsApi.addReference(props.pageId, jpeg);
  dropRef(kind);
  refPhotos.value = { ...refPhotos.value, [kind]: id };
  clearPick(kind);
}
/** The server keeps one that a photo was made with; the daily clean-up takes any that couldn't be dropped now. */
function dropRef(kind: ReferenceKind) {
  const id = refPhotos.value[kind];
  refPhotos.value = { ...refPhotos.value, [kind]: null };
  if (id) void assetsApi.dropReference(props.pageId, id).catch(() => {});
}
const removeRef = async (kind: ReferenceKind) => dropRef(kind);
onBeforeUnmount(() => {
  dropRef("clothes");
  dropRef("background");
});
/** A photo and a pick do the same job, so the newer one replaces the other. */
function clearPick(kind: ReferenceKind) {
  if (kind === "background") place.value = environment.value = null;
  else {
    outfit.value = outfitColour.value = outfitOccasion.value = null;
    outfitCustom.value = null;
  }
}
watch([outfit, outfitCustom], ([o, c]) => {
  if ((o || c) && refPhotos.value.clothes) dropRef("clothes");
});
watch(place, (p) => {
  if (p && refPhotos.value.background) dropRef("background");
});
const refPlan = computed(() =>
  referencePlan({ model: currentModel.value, name: character.value?.name, images: Math.min(character.value?.setIds.length ?? 0, STUDIO_LIMITS.references), photos: refPhotos.value }),
);

// ---- Reuse (Figma 80) ----
const LOST: Record<Exclude<LostPart, "model">, { name: string; next: string }> = {
  character: { name: "the character", next: "Pick another one." },
  shot: { name: "the shot", next: "Pick one again." },
  mood: { name: "the mood", next: "Pick one again." },
  outfit: { name: "the outfit", next: "Pick one again." },
  hair: { name: "the hairstyle", next: "Pick one again." },
  place: { name: "the place", next: "Pick one again." },
  clothes: { name: "the clothes photo", next: "Add it again, or pick an outfit." },
  background: { name: "the background photo", next: "Add it again, or pick a place." },
};
const notBack = computed(() => {
  const lost = props.reuse?.lost ?? [];
  const parts = lost.flatMap((l) => (l === "model" ? [] : [LOST[l]]));
  const model = props.reuse?.original.model ?? "";
  return [
    parts.length ? `Not brought back: ${listNames(parts.map((p) => p.name))}. ${parts.length === 1 ? parts[0]!.next : "Pick or add them again."}` : "",
    lost.includes("model") ? `${modelById(model)?.label ?? model} is no longer offered, so your default model is picked.` : "",
  ]
    .filter(Boolean)
    .join(" ");
});
/** The photo it started from is on show, until one is made or picked below. */
const onOriginal = ref(!!props.reuse);
const originalLine = computed(() => (props.reuse ? `Original · ${when(props.reuse.original.createdAt)}` : ""));

// ---- Preview (Figma 35): shaped like the aspect; Uploads' checkered tiles while painting ----
const RATIO: Record<Aspect, number> = { "16:9": 16 / 9, "9:16": 9 / 16, "1:1": 1, "4:5": 4 / 5 };
const GRID: Record<Aspect, [number, number]> = { "16:9": [12, 7], "9:16": [6, 10], "1:1": [8, 8], "4:5": [6, 8] };
const shownId = ref<string | null>(null);
const shown = computed(() => onOriginal.value ? null : made.value.find((i) => i.id === shownId.value) ?? made.value[0] ?? null);
const revealing = ref(false);
const tilesOn = computed(() => generating.value || revealing.value);
/** While painting (or before anything is made) the box takes the aspect picked; after, the image's own. */
const boxAspect = computed<Aspect>(() => (!tilesOn.value && onOriginal.value ? (from?.aspect ?? aspect.value) : tilesOn.value || !shown.value ? aspect.value : ((shown.value.aspect as Aspect | null) ?? aspect.value)));
// The tiles carry the character's photo colours when one is picked (as Uploads does with the current art).
const tilesSrc = computed(() => (character.value?.setIds[0] ? aiImageUrl(character.value.setIds[0]) : shown.value ? aiImageUrl(shown.value.id) : props.reuse ? aiImageUrl(props.reuse.original.id) : undefined));
async function rate(img: AiImage, rating: number | null) {
  const before = img.rating;
  img.rating = rating;
  try {
    await api.patchAiImage(img.id, { rating });
  } catch (e) {
    img.rating = before;
    error.value = e instanceof Error ? e.message : String(e);
  }
}

// ---- Generate ----------------------------------------------------------------------------
const gen = useStopGeneration();
const genJob = useAiJob();
const generating = ref(false);

async function generate() {
  if (generating.value || (!shot.value && prompt.value.trim().length < 3)) return;
  generating.value = true;
  emit("busy", true);
  error.value = null;
  const c = character.value;
  const sent = refPlan.value.total;
  genJob.start([
    sent ? `Painting ${c ? `${c.name} ` : ""}with ${sent} reference${sent > 1 ? "s" : ""}…` : `Painting with ${currentModel.value.label}…`,
  ]);
  try {
    const { image } = await assetsApi.generate(
      props.pageId,
      {
        characterId: c?.id ?? null,
        prompt: prompt.value.trim(),
        style: style.value,
        shot: shot.value,
        mood: mood.value,
        outfit: outfit.value,
        outfitColour: outfitColour.value,
        outfitCustom: outfitCustom.value,
        outfitOccasion: outfitOccasion.value,
        hair: hair.value,
        hairColour: hairColour.value,
        hairBangs: hairBangs.value,
        place: place.value,
        environment: environment.value,
        model: imageModel.value || undefined,
        aspect: aspect.value,
        clothesId: currentModel.value.references ? refPhotos.value.clothes : null,
        backgroundId: currentModel.value.references ? refPhotos.value.background : null,
      },
      gen.begin(),
    );
    made.value = [image, ...made.value];
    shownId.value = image.id;
    onOriginal.value = false;
    // Tiles shrink away from the centre to reveal it (instant with reduced motion).
    revealing.value = true;
    setTimeout(() => (revealing.value = false), matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 650);
    genJob.done("Saved to Assets");
    emit("saved", image.id);
  } catch (e) {
    if (gen.handled(e)) genJob.fail("Stopped · nothing saved");
    else genJob.fail(e instanceof Error ? e.message : String(e));
  } finally {
    generating.value = false;
    emit("busy", false);
  }
}

// ---- Upload ------------------------------------------------------------------------------
const fileInput = ref<HTMLInputElement | null>(null);
const uploading = ref(false);
const dragging = ref(false);
async function upload(file: File | undefined) {
  dragging.value = false;
  if (!file || uploading.value) return;
  uploading.value = true;
  emit("busy", true);
  error.value = null;
  try {
    const { id } = await assetsApi.upload(props.pageId, await fileToJpegBase64(file));
    emit("saved", id);
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    uploading.value = false;
    emit("busy", false);
    if (fileInput.value) fileInput.value.value = "";
  }
}
</script>

<template>
  <!-- Figma 35: form left, shaped preview right (sticky); on phones the preview comes first once it has something to show. -->
  <div class="flex flex-col gap-5 lg:grid lg:grid-cols-[minmax(0,1fr)_minmax(0,400px)] lg:items-start lg:gap-8">
  <section aria-labelledby="gen-image-h" class="flex flex-col gap-3">
    <div class="flex items-center justify-between gap-3">
      <h3 id="gen-image-h" class="text-body font-semibold">Image</h3>
      <div class="flex rounded-md bg-hover/40 p-0.5" role="radiogroup" aria-label="Image source">
        <button
          v-for="m in ['generate', 'upload'] as const"
          :key="m"
          type="button"
          role="radio"
          :aria-checked="mode === m"
          class="h-7 rounded px-3 text-small font-medium capitalize max-md:h-10"
          :class="mode === m ? 'bg-hover text-fg' : 'text-fg-2 hover:text-fg'"
          :disabled="generating || uploading"
          @click="mode = m"
        >
          {{ m }}
        </button>
      </div>
    </div>

    <template v-if="mode === 'generate'">
      <div v-if="reuse" class="flex items-center gap-2.5 lg:hidden">
        <img :src="aiImageUrl(reuse.original.id)" alt="" class="aspect-[4/5] w-11 rounded-md bg-black object-cover" />
        <span class="text-cap text-fg-3">{{ originalLine }}</span>
      </div>
      <p v-if="notBack" role="status" class="notice notice-warn">{{ notBack }}</p>
      <ModelPicker
        v-model="imageModel"
        v-model:default="defaultModel"
        v-model:aspect="aspect"
        kind="photo"
        :needs-references="!!character?.setIds.length || !!refPhotos.clothes || !!refPhotos.background"
        :disabled="generating"
        :generate-label="`${made.length ? 'Generate another' : 'Generate'} with ${currentModel.label}`"
        :generating="generating"
        :can-generate="!generating && !!currentModel.id && (!!shot || prompt.trim().length >= 3)"
        @generate="generate"
        @stop="gen.stop()"
      />
      <PresetPicker :page-id="pageId" v-model:shot="shot" v-model:mood="mood" v-model:outfit="outfit" v-model:colour="outfitColour" v-model:custom="outfitCustom" v-model:occasion="outfitOccasion" v-model:hair="hair" v-model:hair-colour="hairColour" v-model:hair-bangs="hairBangs" :person="character?.name" :photos-skipped="!!character?.setIds.length && !!currentModel.id && !currentModel.references" v-model:place="place" v-model:environment="environment" :disabled="generating" />
      <label class="block">
        <span class="label">{{ shot ? "Add details" : "Describe the photo" }}<span v-if="shot" class="font-normal text-fg-3"> (optional)</span></span>
        <textarea
          v-model="prompt"
          class="field min-h-[60px] resize-y max-md:text-[16px]"
          :maxlength="STUDIO_LIMITS.prompt"
          :disabled="generating"
          placeholder="Morning coffee at a window table in Lisbon, laughing at something off camera"
        />
      </label>

      <div class="flex flex-wrap items-start gap-x-7 gap-y-3">
      <div class="flex min-w-0 flex-col gap-2">
        <span class="label mb-0">Character <span class="font-normal text-fg-3">(optional)</span></span>
        <div class="flex flex-wrap gap-2" role="radiogroup" aria-label="Character">
          <button
            v-for="c in characters"
            :key="c.id"
            type="button"
            role="radio"
            :aria-checked="characterId === c.id"
            class="flex h-9 items-center gap-2 rounded-full border py-1 pr-3 pl-1 text-small font-medium max-md:h-11"
            :class="characterId === c.id ? 'border-accent bg-accent-soft text-fg' : 'border-line text-fg-2 hover:border-line-strong hover:text-fg'"
            @click="characterId = characterId === c.id ? null : c.id"
          >
            <img v-if="c.setIds[0]" :src="aiImageUrl(c.setIds[0])" alt="" class="size-7 rounded-full object-cover" />
            <span v-else class="grid size-7 place-items-center rounded-full bg-raised text-cap"><Icon name="user" :size="14" /></span>
            {{ c.name }}
            <span v-if="c.setIds.length" class="tnum text-cap font-normal text-fg-3">{{ c.setIds.length }}</span>
          </button>
          <RouterLink
            :to="{ name: 'characters' }"
            class="flex h-9 items-center gap-1.5 rounded-full border border-dashed border-line px-3 text-small font-medium text-fg-2 hover:text-fg max-md:h-11"
          >
            {{ characters.length ? "Manage characters" : "Create a character" }}
          </RouterLink>
        </div>
      </div>

      <ReferencePhotos :photos="refPhotos" :disabled="generating" :save="saveRef" :remove="removeRef" />
      </div>

      <div class="flex flex-col gap-2">
        <span class="label mb-0">Style</span>
        <div class="flex flex-wrap gap-2" role="radiogroup" aria-label="Style">
          <button
            v-for="(label, id) in STYLE_LABELS"
            :key="id"
            type="button"
            role="radio"
            :aria-checked="style === id"
            class="h-8 rounded-full border px-3 text-small font-medium max-md:h-11"
            :class="style === id ? 'border-accent bg-accent-soft text-fg' : 'border-line text-fg-2 hover:border-line-strong hover:text-fg'"
            @click="style = id"
          >
            {{ label }}
          </button>
        </div>
      </div>
      <p v-if="refPlan.warning" role="status" class="notice notice-warn">{{ refPlan.warning }}</p>
      <p v-else-if="refPlan.line" class="text-cap text-fg-3">{{ refPlan.line }}</p>

    </template>

    <template v-else>
      <input
        ref="fileInput"
        type="file"
        accept="image/jpeg,image/png,image/webp"
        class="sr-only"
        tabindex="-1"
        aria-hidden="true"
        @change="upload(($event.target as HTMLInputElement).files?.[0])"
      />
      <button
        type="button"
        class="flex w-full flex-col items-center justify-center gap-2 rounded-md border-2 border-dashed px-6 py-10 text-center transition-colors"
        :class="dragging ? 'border-accent bg-accent/10' : 'border-line hover:border-line-strong'"
        :disabled="uploading"
        @click="fileInput?.click()"
        @dragover.prevent="dragging = true"
        @dragleave="dragging = false"
        @drop.prevent="upload($event.dataTransfer?.files[0])"
      >
        <Icon name="image" :size="24" class="text-fg-3" />
        <span class="text-body font-medium text-fg">{{ uploading ? "Uploading…" : "Choose a photo" }}</span>
        <span class="text-cap text-fg-3">or drop it here · JPEG, PNG or WebP. It goes straight into Assets.</span>
      </button>
    </template>

    <p v-if="error" role="alert" class="text-small text-bad">{{ error }}</p>

  </section>

  <aside
    v-if="mode === 'generate'"
    class="flex flex-col items-center gap-3 max-lg:order-first lg:sticky lg:top-0"
    :class="{ 'max-lg:hidden': !tilesOn && !made.length }"
    aria-label="Preview"
  >
    <div
      class="relative overflow-hidden rounded-xl bg-black w-[min(100%,calc(40dvh*var(--r)))] lg:w-[min(100%,calc((100dvh_-_300px)*var(--r)))]"
      :class="!tilesOn && !shown && !onOriginal ? 'border border-dashed border-line-strong bg-transparent' : ''"
      :style="{ aspectRatio: String(RATIO[boxAspect]), '--r': String(RATIO[boxAspect]) }"
    >
      <img v-if="reuse && onOriginal" :src="aiImageUrl(reuse.original.id)" alt="The original photo" class="size-full object-cover" />
      <img v-else-if="shown" :src="aiImageUrl(shown.id)" :alt="shown.prompt || 'Generated image'" class="size-full object-cover" />
      <span v-else-if="!tilesOn" class="absolute inset-0 grid place-items-center px-4 text-center text-cap text-fg-3">Your image appears here</span>
      <GeneratingTiles v-if="tilesOn" :key="String(generating)" :src="tilesSrc" :grid="GRID[boxAspect]" :revealing="revealing" :steps="genJob.steps.value" />
      <!-- The result line lies over the preview's lower edge, so nothing below moves. Stop lives in the model bar. -->
      <div v-if="!generating && genJob.state.value && genJob.state.value !== 'working'" class="absolute inset-x-2 bottom-2 flex justify-center">
        <AiStatus class="max-w-full rounded-md bg-black/75 px-2.5 py-1" :state="genJob.state.value" :label="genJob.label.value" @retry="generate" />
      </div>
    </div>
    <p v-if="gen.stoppedNote.value" class="w-full text-cap text-fg-3">If the model had already started painting, its provider may still bill that image.</p>

    <p v-if="onOriginal && !tilesOn" class="text-cap text-fg-3">{{ originalLine }}</p>
    <template v-if="shown && !tilesOn">
      <div class="flex w-full items-center gap-3">
        <span class="tnum min-w-0 flex-1 truncate text-cap text-fg-3">{{ usage(shown) }} · Saved to Assets</span>
        <StarRating :model-value="shown.rating" label="Rate this image" @update:model-value="rate(shown!, $event)" />
      </div>
      <div role="toolbar" aria-label="Image actions" class="flex self-start divide-x divide-line-strong rounded-md border border-line-strong">
        <IconButton label="Use in new post" @click="emit('post', shown.id)"><Icon name="square-plus" /></IconButton>
        <IconButton label="Use in Motion" @click="emit('motion', shown.id)"><Icon name="film" /></IconButton>
        <a class="group/tip relative grid size-10 place-items-center text-fg-2 hover:bg-hover hover:text-fg" :href="aiImageUrl(shown.id)" :download="`asset-${shown.id.slice(0, 8)}.jpg`" aria-label="Download">
          <Icon name="download" />
          <span class="pointer-events-none absolute top-full left-1/2 z-30 mt-1.5 -translate-x-1/2 rounded-md bg-raised px-2 py-1 text-cap whitespace-nowrap text-fg opacity-0 shadow-lg ring-1 ring-line-strong transition-opacity group-hover/tip:opacity-100 group-focus-visible/tip:opacity-100" aria-hidden="true">Download</span>
        </a>
      </div>
    </template>

    <div v-if="made.length" class="w-full border-t border-line pt-3">
      <p class="label">Made here <span class="tnum text-fg-3">· {{ made.length }}</span></p>
      <ul class="flex flex-wrap gap-2">
        <li v-for="img in made" :key="img.id">
          <button
            type="button"
            class="block w-12 overflow-hidden rounded-md border-2 bg-black"
            :class="shown?.id === img.id ? 'border-accent' : 'border-transparent hover:border-line-strong'"
            :aria-pressed="shown?.id === img.id"
            :aria-label="`Show: ${usage(img)}`"
            :disabled="tilesOn"
            @click="((shownId = img.id), (onOriginal = false))"
          >
            <img :src="aiImageUrl(img.id)" alt="" loading="lazy" class="aspect-[4/5] w-full object-cover" />
          </button>
        </li>
        <li v-if="reuse">
          <button
            type="button"
            class="block w-12 overflow-hidden rounded-md border-2 bg-black"
            :class="onOriginal ? 'border-accent' : 'border-transparent hover:border-line-strong'"
            :aria-pressed="onOriginal"
            aria-label="Show: the original"
            :disabled="tilesOn"
            @click="onOriginal = true"
          >
            <img :src="aiImageUrl(reuse.original.id)" alt="" class="aspect-[4/5] w-full object-cover" />
          </button>
          <span class="mt-0.5 block text-center text-cap text-fg-3">Original</span>
        </li>
      </ul>
    </div>
  </aside>
  </div>
</template>
<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { aiImageUrl, api, STUDIO_LIMITS, type AiImage, type Character, type PhotoStyle, type ReferenceKind } from "../api";
import { useAiJob } from "../composables/useAiJob";
import { assetsApi } from "../lib/assetsApi";
import { fileToJpegBase64, type Aspect } from "../lib/cropImage";
import { formatCost, modelById, useImageModelChoice } from "../lib/imageModels";
import { useStopGeneration } from "../lib/stopGeneration";
import AiStatus from "./AiStatus.vue";
import GeneratingTiles from "./GeneratingTiles.vue";
import IconButton from "./IconButton.vue";
import StarRating from "./StarRating.vue";
import Icon from "./Icon.vue";
import ModelPicker from "./ModelPicker.vue";
import PresetPicker from "./PresetPicker.vue";
import type { CustomOutfit } from "../lib/wardrobeApi";

/**
 * Generate asset (Figma 31): New Post's image generator in the Assets drawer. Every image it makes, and every
 * upload, is saved to the library at once. Clothes and background photos belong to this drawer only: they are
 * dropped when it closes (and by the daily clean-up if the tab was closed instead).
 */
const props = defineProps<{ pageId: string; characters: Character[] }>();
const emit = defineEmits<{ saved: [id: string]; busy: [busy: boolean]; post: [id: string]; motion: [id: string] }>();

const mode = ref<"generate" | "upload">("generate");
const prompt = ref("");
const characterId = ref<string | null>(null);
const character = computed(() => props.characters.find((c) => c.id === characterId.value) ?? null);
const style = ref<PhotoStyle>("phone");
const shot = ref<string | null>(null);
const mood = ref<string | null>(null);
const outfit = ref<string | null>(null);
const outfitColour = ref<string | null>(null);
const outfitCustom = ref<CustomOutfit | null>(null);
const outfitOccasion = ref<string | null>(null);
const place = ref<string | null>(null);
const environment = ref<string | null>(null);
const STYLE_LABELS: Record<PhotoStyle, string> = { phone: "Phone photo", editorial: "Editorial", as_written: "As written" };
const aspect = ref<Aspect>("4:5");
const { imageModel, defaultModel, currentModel } = useImageModelChoice();
const made = ref<AiImage[]>([]);
const error = ref<string | null>(null);

const usage = (i: AiImage) =>
  [modelById(i.model ?? "")?.label ?? i.model, i.refsUsed ? `${i.refsUsed} refs` : "", formatCost(i.costUsd)].filter(Boolean).join(" · ");

// ---- Clothes and background --------------------------------------------------------------
const REF_LABELS: Record<ReferenceKind, string> = { clothes: "Clothes", background: "Background" };
const refs = ref<Record<ReferenceKind, string | null>>({ clothes: null, background: null });
const refInput = ref<HTMLInputElement | null>(null);
const refKind = ref<ReferenceKind>("clothes");
const refBusy = ref<ReferenceKind | null>(null);
function pickRef(kind: ReferenceKind) {
  refKind.value = kind;
  refInput.value?.click();
}
async function setRef(file: File | undefined) {
  const kind = refKind.value;
  if (refInput.value) refInput.value.value = "";
  if (!file) return;
  refBusy.value = kind;
  error.value = null;
  try {
    const { id } = await assetsApi.addReference(props.pageId, await fileToJpegBase64(file, 1536));
    const before = refs.value[kind];
    refs.value = { ...refs.value, [kind]: id };
    // Same job: a photo replaces the matching pick.
    if (kind === "clothes") outfit.value = outfitColour.value = outfitCustom.value = outfitOccasion.value = null;
    else place.value = environment.value = null;
    if (before) void assetsApi.dropReference(props.pageId, before).catch(() => {});
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    refBusy.value = null;
  }
}
function removeRef(kind: ReferenceKind) {
  const id = refs.value[kind];
  refs.value = { ...refs.value, [kind]: null };
  if (id) void assetsApi.dropReference(props.pageId, id).catch(() => {});
}
// An outfit replaces the clothes photo and a place the background photo, and the other way round.
watch([outfit, outfitCustom], ([o, c]) => {
  if ((o || c) && refs.value.clothes) removeRef("clothes");
});
watch(place, (p) => {
  if (p && refs.value.background) removeRef("background");
});
onBeforeUnmount(() => {
  for (const id of Object.values(refs.value)) if (id) void assetsApi.dropReference(props.pageId, id).catch(() => {});
});

const refPlan = computed(() => {
  if (!currentModel.value.references) return "";
  const c = character.value;
  const person = c ? Math.min(c.setIds.length, STUDIO_LIMITS.references) : 0;
  const parts = [person ? `${c!.name} (${person})` : "", refs.value.clothes ? "the clothes" : "", refs.value.background ? "the background" : ""].filter(Boolean);
  const total = person + (refs.value.clothes ? 1 : 0) + (refs.value.background ? 1 : 0);
  if (!total) return "";
  const list = parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}` : parts[0];
  return `${total} image${total === 1 ? "" : "s"} go${total === 1 ? "es" : ""} with your prompt: ${list}.`;
});
const refWarning = computed(() => {
  if (!currentModel.value.id || currentModel.value.references) return null;
  const lost = [character.value?.setIds.length ? `${character.value.name}'s images` : "", refs.value.clothes ? "your clothes photo" : "", refs.value.background ? "your background photo" : ""].filter(Boolean);
  if (!lost.length) return null;
  const list = lost.length > 1 ? `${lost.slice(0, -1).join(", ")} and ${lost.at(-1)}` : lost[0];
  return `${currentModel.value.label} can't use reference photos, so ${list} won't be sent. Pick a model that can.`;
});

// ---- Preview (Figma 35): shaped like the aspect; Uploads' checkered tiles while painting ----
const RATIO: Record<Aspect, number> = { "16:9": 16 / 9, "9:16": 9 / 16, "1:1": 1, "4:5": 4 / 5 };
const GRID: Record<Aspect, [number, number]> = { "16:9": [12, 7], "9:16": [6, 10], "1:1": [8, 8], "4:5": [6, 8] };
const shownId = ref<string | null>(null);
const shown = computed(() => made.value.find((i) => i.id === shownId.value) ?? made.value[0] ?? null);
const revealing = ref(false);
const tilesOn = computed(() => generating.value || revealing.value);
/** While painting (or before anything is made) the box takes the aspect picked; after, the image's own. */
const boxAspect = computed<Aspect>(() => (tilesOn.value || !shown.value ? aspect.value : ((shown.value.aspect as Aspect | null) ?? aspect.value)));
// The tiles carry the character's photo colours when one is picked (as Uploads does with the current art).
const tilesSrc = computed(() => (character.value?.setIds[0] ? aiImageUrl(character.value.setIds[0]) : shown.value ? aiImageUrl(shown.value.id) : undefined));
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
  const sent = currentModel.value.references
    ? (c ? Math.min(c.setIds.length, STUDIO_LIMITS.references) : 0) + (refs.value.clothes ? 1 : 0) + (refs.value.background ? 1 : 0)
    : 0;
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
        place: place.value,
        environment: environment.value,
        model: imageModel.value || undefined,
        aspect: aspect.value,
        clothesId: currentModel.value.references ? refs.value.clothes : null,
        backgroundId: currentModel.value.references ? refs.value.background : null,
      },
      gen.begin(),
    );
    made.value = [image, ...made.value];
    shownId.value = image.id;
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
      <ModelPicker
        v-model="imageModel"
        v-model:default="defaultModel"
        v-model:aspect="aspect"
        kind="photo"
        :needs-references="!!character?.setIds.length || !!refs.clothes || !!refs.background"
        :disabled="generating"
        :generate-label="`${made.length ? 'Generate another' : 'Generate'} with ${currentModel.label}`"
        :generating="generating"
        :can-generate="!generating && !!currentModel.id && (!!shot || prompt.trim().length >= 3)"
        @generate="generate"
        @stop="gen.stop()"
      />
      <PresetPicker v-model:shot="shot" v-model:mood="mood" v-model:outfit="outfit" v-model:colour="outfitColour" v-model:custom="outfitCustom" v-model:occasion="outfitOccasion" v-model:place="place" v-model:environment="environment" :disabled="generating" />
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

      <div class="flex flex-col gap-2">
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
            to="/characters"
            class="flex h-9 items-center gap-1.5 rounded-full border border-dashed border-line px-3 text-small font-medium text-fg-2 hover:text-fg max-md:h-11"
          >
            {{ characters.length ? "Manage characters" : "Create a character" }}
          </RouterLink>
        </div>
      </div>

      <div v-if="currentModel.references" class="flex flex-col gap-2">
        <span class="label mb-0">Clothes and background <span class="font-normal text-fg-3">(optional)</span></span>
        <input
          ref="refInput"
          type="file"
          accept="image/jpeg,image/png,image/webp"
          class="sr-only"
          tabindex="-1"
          aria-hidden="true"
          @change="setRef(($event.target as HTMLInputElement).files?.[0])"
        />
        <div class="flex flex-wrap gap-3">
          <div v-for="kind in ['clothes', 'background'] as const" :key="kind" class="flex flex-col gap-1">
            <div v-if="refs[kind]" class="relative w-14">
              <img
                :src="aiImageUrl(refs[kind]!)"
                :alt="`${REF_LABELS[kind]} photo`"
                class="aspect-[4/5] w-14 rounded-md bg-black object-cover"
                :class="{ 'opacity-50': refBusy === kind }"
              />
              <button
                type="button"
                class="absolute -top-1.5 -right-1.5 grid size-5 place-items-center rounded-full border border-line-strong bg-raised text-fg-2 hover:bg-hover hover:text-fg max-md:size-7"
                :aria-label="`Remove ${REF_LABELS[kind].toLowerCase()} photo`"
                :disabled="refBusy === kind || generating"
                @click="removeRef(kind)"
              >
                <Icon name="x" :size="12" />
              </button>
            </div>
            <button
              v-else
              type="button"
              class="grid aspect-[4/5] w-14 place-items-center rounded-md border border-dashed border-line text-fg-2 hover:border-line-strong hover:text-fg"
              :class="{ 'opacity-50': refBusy === kind }"
              :disabled="refBusy === kind || generating"
              :aria-label="`Add ${REF_LABELS[kind].toLowerCase()} photo`"
              @click="pickRef(kind)"
            >
              <span aria-hidden="true" class="text-section leading-none">+</span>
            </button>
            <span class="text-cap font-medium" :class="refs[kind] ? 'text-fg' : 'text-fg-3'">{{ REF_LABELS[kind] }}</span>
            <span v-if="refBusy === kind" class="text-cap text-fg-3">Uploading…</span>
          </div>
        </div>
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
      <p v-if="refWarning" role="status" class="flex gap-2 rounded-md bg-warn-soft px-3 py-2 text-small text-warn"><Icon name="alert" class="mt-0.5" /> {{ refWarning }}</p>
      <p v-else-if="refPlan" class="text-cap text-fg-3">{{ refPlan }}</p>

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
      :class="!tilesOn && !shown ? 'border border-dashed border-line-strong bg-transparent' : ''"
      :style="{ aspectRatio: String(RATIO[boxAspect]), '--r': String(RATIO[boxAspect]) }"
    >
      <img v-if="shown" :src="aiImageUrl(shown.id)" :alt="shown.prompt || 'Generated image'" class="size-full object-cover" />
      <span v-else-if="!tilesOn" class="absolute inset-0 grid place-items-center px-4 text-center text-cap text-fg-3">Your image appears here</span>
      <GeneratingTiles v-if="tilesOn" :key="String(generating)" :src="tilesSrc" :grid="GRID[boxAspect]" :revealing="revealing" :steps="genJob.steps.value" />
    </div>

    <!-- Stop lives in the model bar, as on every other generator. -->
    <AiStatus
      v-if="!generating && genJob.state.value && genJob.state.value !== 'working'"
      class="w-full"
      :state="genJob.state.value"
      :label="genJob.label.value"
      @retry="generate"
    />
    <p v-if="gen.stoppedNote.value" class="w-full text-cap text-fg-3">If the model had already started painting, its provider may still bill that image.</p>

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
            @click="shownId = img.id"
          >
            <img :src="aiImageUrl(img.id)" alt="" loading="lazy" class="aspect-[4/5] w-full object-cover" />
          </button>
        </li>
      </ul>
    </div>
  </aside>
  </div>
</template>
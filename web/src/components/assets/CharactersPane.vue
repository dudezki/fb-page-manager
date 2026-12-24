<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { onBeforeRouteLeave, onBeforeRouteUpdate } from "vue-router";
import { aiImageUrl, api, STUDIO_LIMITS, type AiImage, type Character, type CharacterFields, type Shot } from "../../api";
import AiStatus from "../AiStatus.vue";
import Icon from "../Icon.vue";
import ModelPicker from "../ModelPicker.vue";
import { useAiJob } from "../../composables/useAiJob";
import { fileToJpegBase64, type Aspect } from "../../lib/cropImage";
import { formatCost, modelById, useImageModelChoice } from "../../lib/imageModels";
import { useStopGeneration } from "../../lib/stopGeneration";
import AiKeyNotice from "../AiKeyNotice.vue";
import { useAiReady } from "../../lib/aiReady";
import EmptyState from "../EmptyState.vue";

/**
 * Characters: fictional personas for the selected Page. Each has a look (repeated in every prompt), a voice
 * (used for captions) and a reference set of up to 8 images; the first 4 go with each prompt so the same
 * person appears every time. Build the set from a portrait and a few angles, or upload images of the persona.
 *
 * The Characters tab of Assets. AssetsView loads the Page's characters (its Images tab uses them too) and mounts
 * this once they are in, so the list is shared: changes made here go back through `v-model:characters`.
 */
const props = defineProps<{ page: { id: string; name: string } }>();
const characters = defineModel<Character[]>("characters", { required: true });
const aiReady = useAiReady("text");

const error = ref<string | null>(null);
/** The character open in the pane; "new" for the create form. */
/** Null while there are no characters and none is being made: the empty state shows instead of the form. */
const selectedId = ref<string | "new" | null>(characters.value[0]?.id ?? null);
const selected = computed(() => characters.value.find((c) => c.id === selectedId.value) ?? null);

const upsert = (c: Character) => {
  characters.value = characters.value.some((x) => x.id === c.id) ? characters.value.map((x) => (x.id === c.id ? c : x)) : [...characters.value, c];
};

// ---- Persona fields ----------------------------------------------------------------------
const form = ref<CharacterFields>({ name: "", look: "", voice: "" });
const brief = ref("");
const saving = ref(false);
const saved = ref(false);
const dirty = computed(() => {
  const c = selected.value;
  return c ? c.name !== form.value.name || c.look !== form.value.look || c.voice !== form.value.voice : !!(form.value.name || form.value.look || form.value.voice);
});

const draftJob = useAiJob();
let draftCtl: AbortController | null = null;
async function draftWithAi() {
  if (!brief.value.trim()) return;
  draftCtl?.abort();
  draftCtl = new AbortController();
  draftJob.start(["Reading the brief…", "Inventing the persona…", "Writing the look and voice…"]);
  try {
    const { draft } = await api.draftPersona(props.page.id, brief.value.trim(), draftCtl.signal);
    form.value = { name: draft.name, look: draft.look, voice: draft.voice };
    draftJob.done(`Drafted by ${draft.provider} · review, then save`);
  } catch (e) {
    if (draftCtl.signal.aborted) draftJob.fail("Stopped · nothing changed");
    else draftJob.fail(e instanceof Error ? e.message : String(e));
  } finally {
    draftCtl = null;
  }
}

async function save() {
  if (!form.value.name.trim()) return;
  saving.value = true;
  error.value = null;
  try {
    const fields = { name: form.value.name.trim(), look: form.value.look.trim(), voice: form.value.voice.trim() };
    const { character } = selected.value ? await api.updateCharacter(selected.value.id, fields) : await api.createCharacter(props.page.id, fields);
    upsert(character);
    selectedId.value = character.id;
    form.value = { name: character.name, look: character.look, voice: character.voice };
    saved.value = true;
    setTimeout(() => (saved.value = false), 2000);
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    saving.value = false;
  }
}

async function remove() {
  const c = selected.value;
  if (!c || !confirm(`Delete ${c.name} and the images made for them? Photo posts already on Facebook stay. This can't be undone.`)) return;
  try {
    await api.deleteCharacter(c.id);
    characters.value = characters.value.filter((x) => x.id !== c.id);
    selectedId.value = characters.value[0]?.id ?? null;
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  }
}

// ---- Reference set and drafts --------------------------------------------------------------
const images = ref<AiImage[]>([]);
const imagesLoading = ref(false);
const setImages = computed(() => (selected.value?.setIds ?? []).map((id) => images.value.find((i) => i.id === id)).filter((i): i is AiImage => !!i));
const drafts = computed(() => images.value.filter((i) => !i.inSet));

async function loadImages() {
  const c = selected.value;
  images.value = [];
  if (!c) return;
  imagesLoading.value = true;
  try {
    images.value = (await api.characterImages(c.id)).images;
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    imagesLoading.value = false;
  }
}

const SHOT_LABELS: Record<Shot, string> = {
  portrait: "Portrait",
  three_quarter: "Three-quarter",
  profile: "Profile",
  full_body: "Full body",
  candid: "Candid",
};
const SHOT_ASPECT: Record<Shot, Aspect> = { portrait: "1:1", three_quarter: "1:1", profile: "1:1", full_body: "9:16", candid: "4:5" };
const shot = ref<Shot>("portrait");
const aspect = ref<Aspect>("1:1");
watch(shot, (s) => (aspect.value = SHOT_ASPECT[s]));
const notes = ref("");

const { imageModel, defaultModel, currentModel } = useImageModelChoice();
const gen = useStopGeneration();
const genJob = useAiJob();
const generating = ref(false);
const setFull = computed(() => (selected.value?.setIds.length ?? 0) >= STUDIO_LIMITS.set);
const refWarning = computed(() =>
  selected.value?.setIds.length && currentModel.value.id && !currentModel.value.references
    ? `${currentModel.value.label} can't use reference images, so this image won't match ${selected.value.name}'s set. Pick a model that can.`
    : null,
);

async function generate() {
  const c = selected.value;
  if (!c || generating.value) return;
  generating.value = true;
  error.value = null;
  const refs = Math.min(c.setIds.length, STUDIO_LIMITS.references);
  genJob.start([refs && currentModel.value.references ? `Painting with ${currentModel.value.label} and ${refs} reference${refs > 1 ? "s" : ""}…` : `Painting with ${currentModel.value.label}…`]);
  try {
    const r = await api.generateCharacterImage(c.id, { shot: shot.value, model: imageModel.value, aspect: aspect.value, notes: notes.value.trim() || undefined }, gen.begin());
    images.value = [r.image, ...images.value];
    upsert(r.character);
    genJob.done(c.setIds.length ? "New draft below" : "New draft below · add it to the set if it's right");
  } catch (e) {
    if (gen.handled(e)) genJob.fail(e instanceof Error ? e.message : "Stopped");
    else genJob.fail(e instanceof Error ? e.message : String(e));
  } finally {
    generating.value = false;
  }
}

async function toggleSet(img: AiImage) {
  try {
    const r = await api.patchAiImage(img.id, { inSet: !img.inSet });
    Object.assign(img, r.image);
    if (r.character) upsert(r.character);
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  }
}

async function removeImage(img: AiImage) {
  if (!confirm("Delete this image? It can't be brought back.")) return;
  try {
    const r = await api.deleteAiImage(img.id);
    images.value = images.value.filter((i) => i.id !== img.id);
    if (r.character) upsert(r.character);
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  }
}

const fileInput = ref<HTMLInputElement | null>(null);
const uploading = ref(false);
async function upload(files: FileList | null | undefined) {
  const c = selected.value;
  if (!c || !files?.length) return;
  uploading.value = true;
  error.value = null;
  try {
    for (const f of Array.from(files)) {
      const r = await api.uploadCharacterImage(c.id, await fileToJpegBase64(f));
      images.value = [r.image, ...images.value];
      upsert(r.character);
    }
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    uploading.value = false;
    if (fileInput.value) fileInput.value.value = "";
  }
}

const usage = (i: AiImage) =>
  i.source === "upload"
    ? "Uploaded"
    : [modelById(i.model ?? "")?.label ?? i.model, i.refsUsed ? `${i.refsUsed} refs` : "", formatCost(i.costUsd)].filter(Boolean).join(" · ");
const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join("");

// Runs at once, so it sits after everything it touches.
watch(
  selectedId,
  () => {
    const c = selected.value;
    form.value = c ? { name: c.name, look: c.look, voice: c.voice } : { name: "", look: "", voice: "" };
    brief.value = "";
    saved.value = false;
    draftJob.clear();
    void loadImages();
  },
  { immediate: true },
);

// ---- Don't lose unsaved work: the other tab, another page and closing the window all ask first ----
const leave = () => !dirty.value || window.confirm(`Leave without saving ${selected.value ? `the changes to ${selected.value.name}` : "the new character"}?`);
onBeforeRouteLeave(leave);
onBeforeRouteUpdate(leave);
const beforeUnload = (e: BeforeUnloadEvent) => {
  if (dirty.value) e.preventDefault();
};
window.addEventListener("beforeunload", beforeUnload);
onBeforeUnmount(() => window.removeEventListener("beforeunload", beforeUnload));

/** The page heading's primary action on this tab lives in AssetsView; it calls this. */
defineExpose({ startNew: () => (selectedId.value = "new"), isNew: computed(() => selectedId.value === "new") });
</script>

<template>
  <p v-if="error" role="alert" class="notice notice-bad mb-4">{{ error }}</p>

  <EmptyState v-if="selectedId === null" graphic="characters" title="No characters yet" text="Describe someone once, then use them in any image.">
    <button type="button" class="btn btn-secondary" @click="selectedId = 'new'">New character</button>
  </EmptyState>

  <div v-else class="grid gap-8" :class="{ 'md:grid-cols-[220px_minmax(0,1fr)]': characters.length }">
    <!-- List -->
    <nav v-if="characters.length" aria-label="Characters" class="flex flex-col gap-0.5">
      <button
        v-for="c in characters"
        :key="c.id"
        type="button"
        class="flex min-h-[40px] items-center gap-2.5 rounded-md px-2 py-1.5 text-left text-small font-medium"
        :class="selectedId === c.id ? 'text-accent' : 'text-fg-2 hover:bg-hover hover:text-fg'"
        :aria-current="selectedId === c.id ? 'true' : undefined"
        @click="selectedId = c.id"
      >
        <img v-if="c.setIds[0]" :src="aiImageUrl(c.setIds[0])" alt="" class="size-7 shrink-0 rounded-full object-cover" />
        <span v-else class="grid size-7 shrink-0 place-items-center rounded-full bg-raised text-cap text-fg-2">{{ initials(c.name) }}</span>
        <span class="min-w-0 flex-1 truncate">{{ c.name }}</span>
        <span v-if="!c.setIds.length" class="text-cap font-normal text-warn">No set</span>
      </button>
    </nav>

    <!-- Pane -->
    <div class="min-w-0">
      <!-- Persona -->
      <section aria-labelledby="persona-h" class="flex max-w-[720px] flex-col gap-4">
        <h2 id="persona-h" class="text-section font-semibold">{{ selected ? selected.name : "New character" }}</h2>

        <AiKeyNotice v-if="!selected && !aiReady" to="draft characters with AI" />
        <div v-else-if="!selected">
          <div class="mb-1.5 flex min-h-6 items-center justify-between gap-3">
            <label class="label mb-0 shrink-0" for="brief">Start from a brief <span class="font-normal text-fg-3">(optional)</span></label>
            <AiStatus
              v-if="draftJob.state.value"
              :state="draftJob.state.value"
              :steps="draftJob.steps.value"
              :label="draftJob.label.value"
              :started-at="draftJob.startedAt.value"
              @retry="draftWithAi"
            />
          </div>
          <div class="flex gap-2">
            <input
              id="brief"
              v-model="brief"
              class="field"
              :maxlength="STUDIO_LIMITS.brief"
              placeholder="Travel and coffee lover from Lisbon, late 20s, warm and witty"
              @keydown.enter.prevent="draftWithAi"
            />
            <button v-if="draftJob.state.value !== 'working'" type="button" class="btn btn-ai h-[38px] shrink-0" :disabled="!brief.trim()" @click="draftWithAi">
              <Icon name="sparkles" /> Draft with AI
            </button>
            <button v-else type="button" class="btn h-[38px] shrink-0 bg-bad text-app" @click="draftCtl?.abort()">Stop</button>
          </div>
        </div>

        <label class="block">
          <span class="label">Name</span>
          <input v-model="form.name" class="field" :maxlength="STUDIO_LIMITS.name" required />
        </label>
        <label class="block">
          <span class="label">Look</span>
          <textarea v-model="form.look" class="field min-h-[120px] resize-y" :maxlength="STUDIO_LIMITS.look" />
          <span class="mt-1 block text-cap text-fg-3">Repeated in every prompt: age (adult), face, hair, skin tone, build and style.</span>
        </label>
        <label class="block">
          <span class="label">Voice</span>
          <textarea v-model="form.voice" class="field min-h-[84px] resize-y" :maxlength="STUDIO_LIMITS.voice" />
          <span class="mt-1 block text-cap text-fg-3">How they write captions.</span>
        </label>
        <div class="flex flex-wrap items-center gap-3">
          <button class="btn btn-primary" :disabled="saving || !form.name.trim() || !dirty" @click="save">
            {{ saving ? "Saving…" : selected ? "Save changes" : `Create ${form.name.trim() || "character"}` }}
          </button>
          <span v-if="saved" role="status" class="flex items-center gap-1 text-cap text-ok"><Icon name="check" :size="13" /> Saved</span>
          <button v-if="selected" type="button" class="btn btn-ghost ml-auto text-bad" @click="remove">Delete {{ selected.name }}</button>
        </div>
      </section>

      <!-- Reference set -->
      <template v-if="selected">
        <hr class="my-8 border-line" />
        <section aria-labelledby="set-h" class="flex flex-col gap-4">
          <div class="flex flex-wrap items-center gap-x-3 gap-y-2">
            <h2 id="set-h" class="text-section font-semibold">Reference set</h2>
            <span class="tnum text-cap text-fg-3">{{ selected.setIds.length }} of {{ STUDIO_LIMITS.set }}</span>
            <button type="button" class="btn btn-ghost ml-auto" :disabled="uploading || setFull" @click="fileInput?.click()">
              <Icon name="upload" /> {{ uploading ? "Uploading…" : "Upload images" }}
            </button>
            <input
              ref="fileInput"
              type="file"
              accept="image/jpeg,image/png,image/webp"
              multiple
              class="sr-only"
              tabindex="-1"
              aria-hidden="true"
              @change="upload(($event.target as HTMLInputElement).files)"
            />
          </div>
          <p class="text-cap text-fg-3">
            The first {{ STUDIO_LIMITS.references }} go with every prompt so {{ selected.name }} looks the same. Use only images of this fictional persona.
          </p>

          <ul v-if="setImages.length" class="grid grid-cols-[repeat(auto-fill,minmax(120px,1fr))] gap-3">
            <li v-for="(img, i) in setImages" :key="img.id" class="group relative">
              <img :src="aiImageUrl(img.id)" alt="" class="aspect-square w-full rounded-md bg-black object-cover" :class="{ 'opacity-60': i >= STUDIO_LIMITS.references }" />
              <span v-if="i >= STUDIO_LIMITS.references" class="absolute bottom-1 left-1 rounded bg-app/90 px-1 text-[10px] text-fg-2">Not sent</span>
              <button
                type="button"
                class="absolute -top-1.5 -right-1.5 grid size-6 place-items-center rounded-full border border-line-strong bg-raised text-fg-2 shadow hover:bg-hover hover:text-fg focus-visible:opacity-100 sm:opacity-0 sm:group-hover:opacity-100"
                :aria-label="`Take image ${i + 1} out of the set`"
                @click="toggleSet(img)"
              >
                <Icon name="x" :size="12" />
              </button>
            </li>
          </ul>
          <ul v-else-if="imagesLoading && selected.setIds.length" class="grid grid-cols-[repeat(auto-fill,minmax(120px,1fr))] gap-3" aria-hidden="true">
            <li v-for="id in selected.setIds" :key="id" class="bone aspect-square rounded-md" />
          </ul>
          <p v-else-if="!imagesLoading" class="rounded-md border border-dashed border-line px-4 py-6 text-center text-small text-fg-3">
            Generate a Portrait, then add the best one to the set.
          </p>

          <!-- Generate -->
          <div class="flex flex-col gap-3">
            <div class="flex flex-wrap gap-2" role="radiogroup" aria-label="Shot">
              <button
                v-for="(label, id) in SHOT_LABELS"
                :key="id"
                type="button"
                role="radio"
                :aria-checked="shot === id"
                class="h-8 rounded-full border px-3 text-small font-medium max-md:h-11"
                :class="shot === id ? 'border-accent bg-accent-soft text-fg' : 'border-line text-fg-2 hover:border-line-strong hover:text-fg'"
                @click="shot = id"
              >
                {{ label }}
              </button>
              <!-- Beside the shots, so the fields below stay put. -->
              <AiStatus
                v-if="genJob.state.value"
                class="h-8! min-w-0 flex-1 justify-end"
                :state="genJob.state.value"
                :steps="genJob.steps.value"
                :label="genJob.label.value"
                :started-at="genJob.startedAt.value"
                @retry="generate"
              />
            </div>
            <ModelPicker
              v-model="imageModel"
              v-model:default="defaultModel"
              v-model:aspect="aspect"
              kind="character"
              :needs-references="!!selected.setIds.length"
              :disabled="generating"
              :generate-label="`Generate ${SHOT_LABELS[shot].toLowerCase()} with ${currentModel.label}`"
              :generating="generating"
              :can-generate="!generating && !!currentModel.id && !!selected.look.trim()"
              @generate="generate"
              @stop="gen.stop()"
            />
            <p v-if="!selected.look.trim()" class="text-cap text-fg-3">Describe how {{ selected.name }} looks and save first.</p>
            <p v-if="refWarning" role="status" class="notice notice-warn">
              {{ refWarning }}
            </p>
            <input v-model="notes" class="field" :maxlength="STUDIO_LIMITS.notes" placeholder="Direction (optional): navy wool coat, soft smile" />
            <p v-if="gen.stoppedNote.value" class="text-cap text-fg-3">If the model had already started painting, its provider may still bill that image.</p>
          </div>

          <!-- Drafts -->
          <div v-if="drafts.length || generating">
            <p class="label">Drafts <span class="tnum text-fg-3">({{ drafts.length }})</span></p>
            <ul class="grid grid-cols-[repeat(auto-fill,minmax(160px,1fr))] gap-3">
              <li v-if="generating" class="bone aspect-square w-full rounded-md" aria-hidden="true" />
              <li v-for="img in drafts" :key="img.id" class="group flex flex-col gap-1.5">
                <div class="relative">
                  <img :src="aiImageUrl(img.id)" alt="" loading="lazy" class="aspect-square w-full rounded-md bg-black object-cover" />
                  <button
                    type="button"
                    class="absolute -top-1.5 -right-1.5 grid size-6 place-items-center rounded-full border border-line-strong bg-raised text-fg-2 shadow hover:bg-hover hover:text-fg focus-visible:opacity-100 sm:opacity-0 sm:group-hover:opacity-100"
                    aria-label="Delete this draft"
                    @click="removeImage(img)"
                  >
                    <Icon name="x" :size="12" />
                  </button>
                </div>
                <div class="flex items-center gap-2">
                  <span class="tnum min-w-0 flex-1 truncate text-cap text-fg-3" :title="img.prompt">{{ usage(img) }}</span>
                  <button type="button" class="btn btn-secondary h-7 shrink-0 px-2 text-cap" :disabled="setFull" @click="toggleSet(img)">Add to set</button>
                </div>
              </li>
            </ul>
          </div>
        </section>
      </template>
    </div>
  </div>
</template>

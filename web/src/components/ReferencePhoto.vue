<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { aiImageUrl, api, STUDIO_LIMITS, type Character } from "../api";
import { STILLS, useVideoFrames } from "../composables/useVideoFrames";
import { duration as clock } from "../format";
import { noReference, referenceToSend, type ReferencePhoto } from "../lib/artworkReference";
import { blobBase64, canvasJpeg, fileToCanvas } from "../lib/cropImage";
import { useAppStore } from "../stores/app";
import PhotoPicker from "./inbox/PhotoPicker.vue";
import Icon from "./Icon.vue";
import FrameStrip from "./thumbnail/FrameStrip.vue";

/**
 * What the artwork is made from: a person or character to show (Figma 87 D), or a frame of the video to repaint
 * (Figma 90). Contributors can upload or take a frame; characters and Assets are the super admin's. Its parts are laid out by the parent's grid on phones, where the photo sits beside the result.
 */
const model = defineModel<ReferencePhoto>({ required: true });
const props = defineProps<{ pageId: string | null; disabled?: boolean; warning?: string | null; videoSrc?: string | null; tall?: boolean }>();
const emit = defineEmits<{ problem: [value: boolean] }>();
const store = useAppStore();
const full = computed(() => store.isOwner && !!props.pageId);
const SOURCES = { upload: "Upload", character: "Character", frame: "Video frame" } as const;
const sources = computed(() => (["upload", "character", "frame"] as const).filter((s) => s === "upload" || (s === "character" ? full.value : !!props.videoSrc)));

const error = ref<string | null>(null);
const dragging = ref(false);
const reading = ref(false);
const input = ref<HTMLInputElement | null>(null);
const assetsOpen = ref(false);

const size = (bytes: number) => (bytes < 1024 ** 2 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 ** 2).toFixed(1)} MB`);

let preview: string | null = null;
function setPhoto(photo: ReferencePhoto["photo"]) {
  if (preview && preview !== photo?.src) URL.revokeObjectURL(preview);
  preview = photo?.src.startsWith("blob:") ? photo.src : null;
  model.value = { ...model.value, photo };
}
onBeforeUnmount(() => preview && URL.revokeObjectURL(preview));

async function add(file: File | undefined) {
  dragging.value = false;
  if (input.value) input.value.value = "";
  if (!file || props.disabled || reading.value) return;
  error.value = null;
  reading.value = true;
  try {
    const canvas = await fileToCanvas(file, 1536).catch(() => {
      throw new Error("That file isn't a photo. Choose a JPEG, PNG or WebP.");
    });
    const blob = await canvasJpeg(canvas);
    setPhoto({ src: URL.createObjectURL(blob), name: file.name, detail: `${canvas.width}×${canvas.height} · ${size(blob.size)}`, sent: { jpeg: await blobBase64(blob) } });
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    reading.value = false;
  }
}
function fromAssets(id: string) {
  assetsOpen.value = false;
  error.value = null;
  setPhoto({ src: aiImageUrl(id), name: "From Assets", detail: "", sent: { assetId: id } });
}

// ---- Characters: loaded the first time their tab is opened ----
const characters = ref<Character[] | null>(null);
async function loadCharacters() {
  const page = props.pageId;
  if (!page) return;
  error.value = null;
  try {
    const r = await api.characters(page);
    if (page === props.pageId) characters.value = r.characters;
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  }
}
watch(
  () => props.pageId,
  () => {
    characters.value = null;
    model.value = noReference();
  },
);
function show(source: ReferencePhoto["source"]) {
  error.value = null;
  model.value = { ...model.value, source };
  if (source === "character" && !characters.value) void loadCharacters();
  if (source === "frame") void startVideo();
}

// ---- A frame of the video: opened the first time its tab is ----
const { size: videoSize, duration, frame, stills, time, slow, problem, start: startVideo, settled } = useVideoFrames(() => props.videoSrc);
const onFrame = computed(() => model.value.source === "frame");
const ratio = computed(() => (videoSize.value ? videoSize.value.width / videoSize.value.height : props.tall ? 9 / 16 : 16 / 9));
watch(
  () => !!frame.value,
  (shown) => (model.value = { ...model.value, frame: shown ? { take: settled } : null }),
);
watch(problem, (p) => emit("problem", !!p));
const thumb = ref<HTMLCanvasElement | null>(null);
watch(
  [frame, thumb],
  ([f, c]) => {
    if (!f || !c) return;
    const k = Math.min(1, 480 / Math.max(f.width, f.height));
    c.width = Math.round(f.width * k);
    c.height = Math.round(f.height * k);
    c.getContext("2d")!.drawImage(f, 0, 0, c.width, c.height);
  },
  { flush: "post" },
);

const pictures = (c: Character) => c.setIds.slice(0, STUDIO_LIMITS.references);
const picked = computed(() => characters.value?.find((c) => c.id === model.value.character?.id) ?? null);
const pick = (c: Character) => (model.value = { ...model.value, character: model.value.character?.id === c.id ? null : { id: c.id, name: c.name, images: pictures(c).length } });

const onCharacters = computed(() => model.value.source === "character");
const line = computed(() => {
  const r = referenceToSend(model.value);
  if (onFrame.value) {
    if (problem.value) return "Without a frame, the AI invents someone who fits the movie.";
    return r ? "This frame goes with your prompt. The AI keeps its people, clothes and place, and makes the picture cinematic." : "The frame goes with your prompt once it has loaded.";
  }
  if (onCharacters.value) {
    if (r) return `${r.images} photo${r.images === 1 ? " goes" : "s go"} with your prompt: ${model.value.character!.name}. Clothes and place follow the movie.`;
    return model.value.character ? `${model.value.character.name} has no pictures yet, so nothing is sent.` : "";
  }
  return r ? "1 photo goes with your prompt. The face and hair stay the same; clothes and place follow the movie." : "";
});
const CONSENT = "Use a photo of you or of someone who agreed to it.";
const SKIP = "Skip it and the AI invents someone who fits the movie.";
</script>

<template>
  <div class="ref" role="group" aria-label="Reference">
    <div class="ref-head">
      <div class="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <span class="label mb-0">Reference <span class="ml-1 font-normal text-fg-3">Optional</span></span>
        <div v-if="sources.length > 1" class="flex rounded-md bg-hover/40 p-0.5 max-md:w-full" role="radiogroup" aria-label="Where the reference comes from">
          <button
            v-for="s in sources"
            :key="s"
            type="button"
            role="radio"
            :aria-checked="model.source === s"
            class="h-7 rounded px-3 text-small font-medium disabled:opacity-50 max-md:h-[44px] max-md:flex-1"
            :class="model.source === s ? 'bg-hover text-fg' : 'text-fg-2 hover:text-fg'"
            :disabled="disabled"
            @click="show(s)"
          >
            {{ SOURCES[s] }}
          </button>
        </div>
      </div>
      <div v-if="onCharacters && characters" class="mt-2 flex flex-wrap gap-2" role="group" aria-label="Character">
        <button
          v-for="c in characters"
          :key="c.id"
          type="button"
          :aria-pressed="picked?.id === c.id"
          class="flex h-9 max-w-full items-center gap-2 rounded-full border py-1 pr-3 pl-1 text-small font-medium disabled:opacity-50 max-md:h-[44px]"
          :class="picked?.id === c.id ? 'border-accent bg-accent-soft text-fg' : 'border-line text-fg-2 hover:border-line-strong hover:text-fg'"
          :disabled="disabled"
          @click="pick(c)"
        >
          <img v-if="c.setIds[0]" :src="aiImageUrl(c.setIds[0])" alt="" class="size-7 rounded-full object-cover" />
          <span v-else class="grid size-7 place-items-center rounded-full bg-hover"><Icon name="user" :size="14" /></span>
          <span class="truncate">{{ c.name }}</span>
        </button>
        <p v-if="!characters.length" class="text-small text-fg-3">
          This Page has no characters yet. <RouterLink :to="{ name: 'characters' }" class="text-accent underline underline-offset-2">Create a character</RouterLink>
        </p>
      </div>
    </div>

    <div v-if="onFrame && problem" role="alert" class="ref-strip rounded-md border border-line p-3">
      <p class="text-small text-fg">{{ problem === "failed" ? "The video didn't load." : "This browser can't show this video, so there are no frames to pick. Try Chrome or Safari, or upload a photo." }}</p>
      <div class="mt-3 flex flex-wrap gap-2">
        <button v-if="problem === 'failed'" type="button" class="btn btn-secondary" :disabled="disabled" @click="startVideo">Try again</button>
        <button type="button" class="btn" :class="problem === 'failed' ? 'btn-ghost' : 'btn-secondary'" :disabled="disabled" @click="show('upload')">Upload a photo</button>
      </div>
    </div>
    <div v-else-if="onFrame" class="ref-frame rounded-md border border-line">
      <div class="ref-photo ref-thumb" :style="{ '--fr': String(ratio) }">
        <canvas v-show="frame" ref="thumb" role="img" :aria-label="`Video frame at ${clock(time)}`" class="block size-full rounded-md bg-black transition-opacity motion-reduce:transition-none" :class="{ 'opacity-60': disabled || slow }" />
        <span v-if="!frame" class="bone block size-full rounded-md" />
      </div>
      <div class="ref-strip min-w-0 flex-1">
        <FrameStrip v-if="duration" v-model="time" :duration="duration" :stills="stills" :count="STILLS" :disabled="disabled" />
        <span v-else class="bone block h-[48px] rounded-sm" />
        <p class="tnum mt-2 text-small text-fg-2">{{ !frame || slow ? "Loading frames…" : `Frame at ${clock(time)}` }}</p>
      </div>
    </div>
    <div v-else class="ref-photo">
      <template v-if="onCharacters">
        <ul v-if="picked && pictures(picked).length" class="flex gap-2 max-md:grid max-md:grid-cols-2" :aria-label="`Pictures of ${picked.name} that go with your prompt`">
          <li v-for="p in pictures(picked)" :key="p"><img :src="aiImageUrl(p)" alt="" class="aspect-[4/5] w-20 rounded-md bg-black object-cover max-md:w-full" /></li>
        </ul>
        <div v-else-if="!characters && !error" class="flex gap-2" role="status" aria-label="Loading characters"><span v-for="i in 2" :key="i" class="bone h-9 w-24 rounded-full" /></div>
      </template>

      <template v-else>
        <input ref="input" type="file" accept="image/jpeg,image/png,image/webp" class="sr-only" tabindex="-1" aria-hidden="true" @change="add(($event.target as HTMLInputElement).files?.[0])" />
        <div
          class="ref-tile rounded-md border"
          :class="[model.photo ? 'has-photo border-line' : 'border-dashed border-line-strong', { 'border-accent bg-accent/10': dragging }]"
          @dragover.prevent="dragging = !disabled"
          @dragleave="dragging = false"
          @drop.prevent="add($event.dataTransfer?.files[0])"
        >
          <template v-if="model.photo">
            <img :src="model.photo.src" alt="Your reference photo" class="ref-img rounded-md bg-black object-cover" :class="{ 'opacity-60': disabled }" />
            <div class="min-w-0 flex-1">
              <p class="truncate text-body font-medium text-fg max-md:hidden" :title="model.photo.name">{{ model.photo.name }}</p>
              <p v-if="model.photo.detail" class="tnum text-cap text-fg-3 max-md:hidden">{{ model.photo.detail }}</p>
              <div class="ref-actions">
                <button type="button" class="btn btn-secondary" :disabled="disabled || reading" @click="input?.click()">Replace</button>
                <button type="button" class="btn btn-ghost" :disabled="disabled || reading" @click="setPhoto(null)">Remove</button>
              </div>
            </div>
          </template>
          <template v-else>
            <Icon name="image" :size="20" class="shrink-0 text-fg-2 max-md:hidden" />
            <div class="min-w-0 flex-1 max-md:hidden">
              <p class="text-body font-medium text-fg">Add the person or character to show</p>
              <p class="text-cap text-fg-3">JPEG, PNG or WebP. {{ CONSENT }}</p>
            </div>
            <!-- On phones the tile itself is the button, and opens the photo library or camera. -->
            <button type="button" class="ref-add md:hidden disabled:opacity-50" :disabled="disabled || reading" @click="input?.click()">
              <span aria-hidden="true" class="text-[22px] leading-none text-fg-2">+</span>
              <span class="text-small font-medium text-fg">{{ reading ? "Opening…" : "Add a photo" }}</span>
            </button>
            <div class="flex shrink-0 gap-2 max-md:hidden">
              <button v-if="full" type="button" class="btn btn-secondary" :disabled="disabled || reading" @click="assetsOpen = true">From Assets</button>
              <button type="button" class="btn btn-secondary" :disabled="disabled || reading" @click="input?.click()">{{ reading ? "Opening…" : "Browse" }}</button>
            </div>
          </template>
        </div>
        <button v-if="full && !model.photo" type="button" class="btn btn-secondary mt-2 w-full md:hidden" :disabled="disabled || reading" @click="assetsOpen = true">From Assets</button>
      </template>
    </div>

    <div class="ref-note">
      <p v-if="error" role="alert" class="text-small text-bad">
        {{ error }} <button v-if="onCharacters" type="button" class="underline underline-offset-2 hover:text-fg" @click="loadCharacters">Try again</button>
      </p>
      <p v-else-if="warning" role="status" class="notice notice-warn">{{ warning }}</p>
      <p v-else-if="line" class="text-cap text-fg-3">{{ line }}</p>
      <p v-else class="text-cap text-fg-3"><span v-if="!onCharacters" class="md:hidden">{{ `${CONSENT} ` }}</span>{{ SKIP }}</p>
    </div>

    <PhotoPicker v-if="full" :open="assetsOpen" :page-id="pageId!" title="Choose a reference photo" note="One photo, sent with your prompt." action="Use photo" @close="assetsOpen = false" @pick="fromAssets" />
  </div>
</template>

<style scoped>
.ref {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.ref-tile {
  display: flex;
  align-items: center;
  gap: 16px;
  padding: 12px 20px;
  min-height: 96px;
}
.ref-tile.has-photo {
  padding: 12px;
}
.ref-img {
  width: 112px;
  aspect-ratio: 4 / 5;
  flex: none;
}
.ref-actions {
  display: flex;
  gap: 8px;
  margin-top: 12px;
}
.ref-frame {
  display: flex;
  align-items: center;
  gap: 16px;
  padding: 12px;
}
.ref-thumb {
  flex: none;
  width: min(196px, calc(140px * var(--fr)));
  aspect-ratio: var(--fr);
}
@media (width < 48rem) {
  /* The parent's grid places the three parts (see ArtworkDrawer). */
  .ref,
  .ref-frame {
    display: contents;
  }
  .ref-strip {
    grid-area: strip;
    min-width: 0;
  }
  .ref-thumb {
    width: min(100%, calc(120px * var(--fr)));
  }
  .ref-head {
    grid-area: head;
  }
  .ref-photo {
    grid-area: photo;
    min-width: 0;
  }
  .ref-note {
    grid-area: note;
  }
  .ref-tile,
  .ref-tile.has-photo {
    min-height: 0;
    padding: 0;
  }
  .ref-tile.has-photo {
    border: 0;
    gap: 12px;
  }
  .ref-add {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 8px;
    width: 100%;
    min-height: 90px;
  }
  .ref-img {
    width: 72px;
  }
  .ref-actions {
    margin-top: 0;
  }
  .ref-actions .btn {
    flex: 1;
  }
}
</style>

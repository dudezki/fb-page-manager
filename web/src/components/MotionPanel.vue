<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import {
  aiImageUrl,
  api,
  motionVideoUrl,
  type Character,
  type MotionBudget,
  type MotionPicture,
  type MotionVideo,
  type PostFormat,
} from "../api";
import { bytes, duration } from "../format";
import { useAppStore } from "../stores/app";
import { canCutClips, clipFrames, cutClip } from "../lib/clipCut";
import { putBytes, readVideoMeta, type VideoMeta } from "../upload";
import AiStatus from "./AiStatus.vue";
import ClipTrim from "./ClipTrim.vue";
import AiKeyNotice from "./AiKeyNotice.vue";
import { useAiReady } from "../lib/aiReady";
import Icon from "./Icon.vue";

/**
 * Upload → Motion (super admin): one of the Page's characters, moved like a clip of a real person, by Kling motion
 * control through AI Gateway. The clip goes straight to private storage; Kling works in the background and the
 * finished video becomes a normal upload with "Save as upload". Limits mirror server/src/motion/rules.ts.
 */
const store = useAppStore();
const router = useRouter();

const CLIP_MAX_BYTES = 100 * 1024 ** 2;
/** The clip picked may be bigger: only the kept part is uploaded. */
const SOURCE_MAX_BYTES = 500 * 1024 ** 2;
const MIN_SEC = 3;
const PROMPT_MAX = 2500;
const POLL_MS = 10_000;

const pageId = ref<string | null>(store.selectedPage?.id ?? null);
const aiReady = useAiReady("pictures", pageId);
const budget = ref<MotionBudget | null>(null);
const characters = ref<Character[] | null>(null);
const characterId = ref<string | null>(null);
const pictures = ref<MotionPicture[] | null>(null);
const imageId = ref<string | null>(null);

// ---- Picture: a character's, or one uploaded for this video only (Figma 30e) -------------
const PICTURE_MAX_BYTES = 10 * 1024 ** 2;
const source = ref<"character" | "upload">("character");
const own = ref<{ file: File; url: string; width: number; height: number } | null>(null);
const ownInput = ref<HTMLInputElement | null>(null);
const ownDragging = ref(false);

/** Kling's picture limits, the same ones the server checks again. */
const ownProblem = computed(() => {
  const o = own.value;
  if (!o) return null;
  if (o.file.type !== "image/jpeg" && o.file.type !== "image/png")
    return "Kling takes JPEG or PNG. Save it as one of those, or choose another picture.";
  if (o.file.size > PICTURE_MAX_BYTES) return "The picture must be under 10 MB.";
  if (!o.width || !o.height) return "Couldn't read that picture. Choose another.";
  if (Math.min(o.width, o.height) < 300) return "The picture must be at least 300 pixels on each side.";
  const r = o.width / o.height;
  if (r < 0.4 || r > 2.5) return "The picture is too tall or too wide. Keep it between 2:5 and 5:2.";
  return null;
});

function clearOwn() {
  if (own.value) URL.revokeObjectURL(own.value.url);
  own.value = null;
}

async function pickOwn(file: File | undefined) {
  ownDragging.value = false;
  if (!file) return;
  clearOwn();
  const url = URL.createObjectURL(file);
  const img = new Image();
  img.src = url;
  let width = 0;
  let height = 0;
  try {
    await img.decode();
    width = img.naturalWidth;
    height = img.naturalHeight;
  } catch {
    /* ownProblem reports it */
  }
  own.value = { file, url, width, height };
  if (ownInput.value) ownInput.value.value = "";
}
onBeforeUnmount(clearOwn);
const clip = ref<File | null>(null);
const meta = ref<VideoMeta>({ durationSec: null, width: null, height: null });
const orientation = ref<"video" | "image">("video");
const keepSound = ref(true);
const prompt = ref("");
const title = ref("");
const format = ref<PostFormat>("reel");
const dragging = ref(false);
// The part of the clip to keep (Figma 30d). Kling makes a video as long as the clip it gets.
const trimStart = ref(0);
const trimEnd = ref(0);
const frames = ref<string[]>([]);
const cutting = ref(false);
const cutPct = ref(0);
const canCut = canCutClips();

const job = ref<MotionVideo | null>(null);
const uploading = ref(false);
const uploadPct = ref(0);
const error = ref<string | null>(null);
const loadError = ref<string | null>(null);
const busy = ref(false);

const maxSec = computed(() => (orientation.value === "video" ? 15 : 10));
const keptSec = computed(() =>
  meta.value.durationSec ? trimEnd.value - trimStart.value : null,
);
/** True when the kept part is less than the whole clip, so it must be cut before upload. */
const needsCut = computed(
  () =>
    !!meta.value.durationSec &&
    (trimStart.value > 0.05 || trimEnd.value < meta.value.durationSec - 0.05),
);
const billedSec = computed(() =>
  keptSec.value ? Math.ceil(keptSec.value - 1e-9) : null,
);
// Picture mode allows less: shorten the kept part rather than refuse the clip.
watch(maxSec, (m) => {
  if (trimEnd.value - trimStart.value > m)
    trimEnd.value = Math.round((trimStart.value + m) * 10) / 10;
});
const estimate = computed(() =>
  billedSec.value && budget.value
    ? billedSec.value * budget.value.prices.std
    : null,
);
const usd = (n: number) => `$${n.toFixed(2)}`;

/** What is wrong with the clip before anything is sent (the server checks again). */
const clipProblem = computed(() => {
  const f = clip.value;
  if (!f) return null;
  const s = meta.value.durationSec;
  if (s == null)
    return "Couldn't read this clip's length here. MP4 works in every browser.";
  if (s < MIN_SEC)
    return `The clip is ${duration(s)}. Kling needs at least 3 seconds.`;
  if (needsCut.value && !canCut)
    return `This browser can't cut clips. Use Chrome, Edge or Safari 17+, or trim it to ${maxSec.value} s on your phone first.`;
  if (!needsCut.value && f.size > CLIP_MAX_BYTES)
    return `This clip is ${bytes(f.size)}. Kling takes up to 100 MB: keep a shorter part.`;
  const { width: w, height: h } = meta.value;
  if (w && h && Math.min(w, h) < 340)
    return `The clip is ${w}×${h}. Kling needs at least 340 pixels on each side.`;
  if (w && h && Math.max(w, h) > 3850)
    return `The clip is ${w}×${h}. Kling takes at most 3850 pixels on a side.`;
  return null;
});
const capProblem = computed(() => {
  const b = budget.value;
  if (!b) return null;
  if (b.capUsd <= 0)
    return "Motion videos are turned off: the monthly limit in Settings is $0.";
  if (estimate.value != null && b.spentUsd + estimate.value > b.capUsd)
    return `This video would pass this month's limit: ${usd(b.spentUsd)} of ${usd(b.capUsd)} used. Raise it in Settings.`;
  return null;
});

const working = computed(
  () => cutting.value || uploading.value || job.value?.status === "running",
);
const checklist = computed(() => [
  {
    label: "Picture",
    ok: source.value === "character" ? !!imageId.value : !!own.value && !ownProblem.value,
  },
  { label: "Clip", ok: !!clip.value && !clipProblem.value },
  { label: "Title", ok: title.value.trim().length > 0 },
]);
const canMake = computed(
  () =>
    !!pageId.value &&
    aiReady.value &&
    checklist.value.every((c) => c.ok) &&
    !capProblem.value &&
    !working.value &&
    !busy.value,
);

// ---- Loading -----------------------------------------------------------------------------

async function loadPage(id: string | null) {
  characters.value = null;
  characterId.value = null;
  budget.value = null;
  loadError.value = null;
  if (!id) return;
  try {
    const [m, c] = await Promise.all([api.motion(id), api.characters(id)]);
    budget.value = m.budget;
    characters.value = c.characters;
    if (m.open && !job.value) restore(m.open);
    if (!characterId.value && c.characters.length === 1)
      characterId.value = c.characters[0]!.id;
  } catch (e) {
    loadError.value = e instanceof Error ? e.message : String(e);
  }
}

/** Picks up an attempt still running or waiting for a decision (after a reload or a visit elsewhere). */
function restore(m: MotionVideo) {
  job.value = m;
  title.value = m.title;
  format.value = m.format;
  prompt.value = m.prompt;
  orientation.value = m.orientation;
  keepSound.value = m.keepSound;
  if (m.characterId) characterId.value = m.characterId;
  imageId.value = m.imageId;
  source.value = m.imageId ? "character" : "upload";
}

watch(pageId, (id) => {
  job.value = null;
  source.value = "character";
  clearOwn();
  void loadPage(id);
});

watch(characterId, async (id) => {
  pictures.value = null;
  const keep = imageId.value;
  if (!id) return;
  try {
    pictures.value = (await api.motionPictures(id)).pictures;
    const usable = pictures.value.filter((p) => p.usable);
    imageId.value = usable.some((p) => p.id === keep)
      ? keep
      : (usable[0]?.id ?? null);
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  }
});

onMounted(() => void loadPage(pageId.value));

// Assets → "Use in Motion" (Figma 34 D/E): the library image arrives as ?asset=<id> and becomes the uploaded picture,
// so it goes through the same checks as one picked from disk. The query is dropped once read.
const route = useRoute();
onMounted(async () => {
  const id = typeof route.query.asset === "string" ? route.query.asset : null;
  if (!id) return;
  void router.replace({ query: { tab: "motion" } });
  try {
    const res = await fetch(aiImageUrl(id), { credentials: "same-origin" });
    if (!res.ok) throw new Error();
    const blob = await res.blob();
    source.value = "upload";
    await pickOwn(new File([blob], "From Assets", { type: blob.type || "image/jpeg" }));
  } catch {
    error.value = "Couldn't load that image from Assets. Choose a picture instead.";
  }
});

// ---- Clip --------------------------------------------------------------------------------

async function pickClip(file: File | undefined) {
  error.value = null;
  if (!file) return;
  const ok =
    file.type === "video/mp4" ||
    file.type === "video/quicktime" ||
    /\.(mp4|mov)$/i.test(file.name);
  if (!ok) {
    error.value = "Choose an MP4 or MOV clip.";
    return;
  }
  if (file.size > SOURCE_MAX_BYTES) {
    error.value = `This clip is ${bytes(file.size)}. Choose one up to 500 MB.`;
    return;
  }
  clip.value = file;
  frames.value = [];
  meta.value = await readVideoMeta(file);
  const d = meta.value.durationSec ?? 0;
  trimStart.value = 0;
  trimEnd.value = Math.round(Math.min(d, maxSec.value) * 10) / 10;
  if (d >= MIN_SEC)
    void clipFrames(file, 12).then((f) => {
      if (clip.value === file) frames.value = f;
    });
  if (meta.value.width && meta.value.height)
    format.value = meta.value.height > meta.value.width ? "reel" : "video";
}

function onDrop(e: DragEvent) {
  dragging.value = false;
  void pickClip(e.dataTransfer?.files?.[0]);
}

// ---- Make, poll, stop, save, delete ------------------------------------------------------

let poll: ReturnType<typeof setTimeout> | undefined;
function schedulePoll() {
  clearTimeout(poll);
  if (job.value?.status !== "running") return;
  poll = setTimeout(async () => {
    try {
      if (job.value) job.value = (await api.motionGet(job.value.id)).motion;
    } catch {
      // A dropped connection: try again on the next tick.
    }
    if (job.value?.status !== "running" && pageId.value)
      budget.value =
        (await api.motion(pageId.value).catch(() => null))?.budget ??
        budget.value;
    schedulePoll();
  }, POLL_MS);
}
watch(() => job.value?.status, schedulePoll, { immediate: true });
onBeforeUnmount(() => clearTimeout(poll));

const startedAt = computed(() =>
  job.value?.startedAt ? Date.parse(job.value.startedAt) : Date.now(),
);

async function make() {
  if (
    !canMake.value ||
    !clip.value ||
    !pageId.value ||
    (source.value === "character" ? !characterId.value || !imageId.value : !own.value)
  )
    return;
  const picture = source.value === "upload" ? own.value : null;
  error.value = null;
  let file = clip.value;
  let sent = meta.value;
  if (needsCut.value) {
    cutting.value = true;
    cutPct.value = 0;
    try {
      file = await cutClip(
        file,
        trimStart.value,
        trimEnd.value,
        (p) => (cutPct.value = p * 100),
      );
      sent = await readVideoMeta(file);
    } catch (e) {
      error.value = e instanceof Error ? e.message : String(e);
      return;
    } finally {
      cutting.value = false;
    }
    if (file.size > CLIP_MAX_BYTES) {
      error.value = `The kept part is ${bytes(file.size)}. Kling takes up to 100 MB: keep a shorter part.`;
      return;
    }
    if (!sent.durationSec || !sent.width) {
      error.value =
        "The cut clip came out without video. Try Chrome or Safari, or trim it on your phone first.";
      return;
    }
  }
  uploading.value = true;
  uploadPct.value = 0;
  const contentType =
    file.type === "video/quicktime" || /\.mov$/i.test(file.name)
      ? "video/quicktime"
      : "video/mp4";
  try {
    const draft = await api.motionDraft({
      pageId: pageId.value,
      name: file.name,
      size: file.size,
      contentType,
    });
    await putBytes(
      draft.url,
      file,
      contentType,
      (sent) => (uploadPct.value = Math.min(100, (sent / file.size) * 100)),
    );
    if (picture) {
      const type = picture.file.type as "image/jpeg" | "image/png";
      const { url } = await api.motionPicture(draft.id, { size: picture.file.size, contentType: type });
      await putBytes(url, picture.file, type, () => {});
    }
    uploading.value = false;
    job.value = (
      await api.motionStart(draft.id, {
        source: picture ? "upload" : "character",
        characterId: picture ? null : characterId.value,
        imageId: picture ? null : imageId.value,
        title: title.value.trim(),
        format: format.value,
        prompt: prompt.value.trim(),
        orientation: orientation.value,
        keepSound: keepSound.value,
        mode: "std",
        clipSec: sent.durationSec!,
        clipWidth: sent.width,
        clipHeight: sent.height,
      })
    ).motion;
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    uploading.value = false;
  }
}

async function stop() {
  if (!job.value) return;
  busy.value = true;
  try {
    job.value = (await api.motionStop(job.value.id)).motion;
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    busy.value = false;
  }
}

async function save() {
  if (job.value?.status !== "done") return;
  busy.value = true;
  try {
    const { batchId } = await api.motionSave(job.value.id);
    void store.refresh();
    if (pageId.value) store.selectPage(pageId.value); // Uploads lists the current Page only: go where the movie is
    await router.push({ name: "batch", params: { id: batchId } });
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    busy.value = false;
  }
}

/** Clears the result (deleting it unless it was saved) and keeps the form for another try. */
async function again(remove: boolean) {
  if (!job.value) return;
  busy.value = true;
  try {
    if (remove && job.value.status !== "saved")
      await api.motionDelete(job.value.id);
    job.value = null;
    if (remove) {
      clip.value = null;
      frames.value = [];
    }
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    busy.value = false;
  }
}

async function chooseAnotherClip() {
  await again(true);
  clip.value = null;
  meta.value = { durationSec: null, width: null, height: null };
}

const resultLine = computed(() => {
  const j = job.value;
  if (!j) return "";
  const cost = j.costUsd ?? j.estCostUsd;
  return [
    "Kling 3.0 Motion Control",
    j.clipSec
      ? `${Math.ceil(Math.min(j.clipSec, j.orientation === "video" ? 15 : 10) - 1e-9)} s`
      : null,
    "720p",
    cost != null ? `${j.costUsd == null ? "about " : ""}${usd(cost)}` : null,
  ]
    .filter(Boolean)
    .join(" · ");
});

const steps = [
  "Sending the clip to Kling…",
  "Kling is reading the motion…",
  "Kling is moving the character…",
  "Rendering the video…",
  "Still rendering…",
];
</script>

<template>
  <!-- Header actions live in the Upload header (see NewBatchView). -->
  <Teleport to="#upload-actions" defer>
    <div class="flex items-center gap-1.5">
      <RouterLink :to="{ name: 'batches' }" class="btn btn-ghost">Cancel</RouterLink>
      <button
        type="button"
        class="btn btn-primary"
        :disabled="job?.status !== 'done' || busy"
        @click="save"
      >
        <Icon name="upload" /> Save as upload
      </button>
    </div>
    <ul v-if="!job" class="flex gap-3 text-cap" aria-label="Ready to make">
      <li
        v-for="c in checklist"
        :key="c.label"
        class="flex items-center gap-1"
        :class="c.ok ? 'text-fg-2' : 'text-fg-3'"
      >
        <Icon v-if="c.ok" name="check" :size="13" class="text-ok" />
        <span
          v-else
          class="mx-[3.5px] size-1.5 rounded-full bg-line-strong"
          aria-hidden="true"
        />
        {{ c.label
        }}<span class="sr-only">{{ c.ok ? ", done" : ", still needed" }}</span>
      </li>
    </ul>
  </Teleport>

  <p
    v-if="error"
    role="alert"
    class="notice notice-bad mb-4 max-w-[1120px]"
  >
    {{ error }}
  </p>
  <p
    v-if="loadError"
    role="alert"
    class="notice notice-bad mb-4 max-w-[1120px]"
  >
    Couldn't load Motion: {{ loadError }}
  </p>

  <div
    class="grid max-w-[1120px] grid-cols-[minmax(0,1fr)] gap-6 md:grid-cols-[minmax(0,1fr)_300px]"
  >
    <form
      id="motion-form"
      class="min-w-0 space-y-5 transition-opacity"
      :class="(working || job) && 'pointer-events-none opacity-55'"
      :inert="working || !!job || undefined"
      @submit.prevent="make"
    >
      <!-- Model, quality and the action: one group. -->
      <AiKeyNotice v-if="!aiReady" to="make motion videos" />
      <div
        v-else
        class="flex h-11 items-stretch overflow-hidden rounded-md border border-line-strong max-md:hidden"
      >
        <span
          class="flex min-w-0 items-center gap-2 px-3 text-small font-medium"
          ><Icon name="sparkles" :size="16" class="shrink-0 text-accent" /><span
            class="truncate"
            >Kling 3.0 Motion Control</span
          ></span
        >
        <span
          class="flex items-center border-l border-line-strong px-3 text-small whitespace-nowrap text-fg-2"
          >Standard 720p</span
        >
        <button
          type="submit"
          class="btn btn-primary ml-auto rounded-none"
          :disabled="!canMake"
        >
          <Icon name="film" /> Make video<template v-if="estimate != null">
            · about {{ usd(estimate) }}</template
          >
        </button>
      </div>

      <label class="block">
        <span class="label">Page</span>
        <select v-model="pageId" class="field mt-1.5 w-full" required>
          <option v-for="p in store.pages" :key="p.id" :value="p.id">
            {{ p.name }}
          </option>
        </select>
      </label>

      <!-- Picture: one of a character's, or your own (Figma 30e) -->
      <fieldset>
        <legend class="sr-only">Picture</legend>
        <div class="flex items-center justify-between gap-3">
          <span class="label mb-0" aria-hidden="true">Picture</span>
          <div class="flex rounded-md bg-raised p-0.5" role="radiogroup" aria-label="Picture source">
            <button
              v-for="m in ['character', 'upload'] as const"
              :key="m"
              type="button"
              role="radio"
              :aria-checked="source === m"
              class="h-7 rounded px-3 text-small font-medium capitalize max-md:h-10"
              :class="source === m ? 'bg-hover text-fg' : 'text-fg-2 hover:text-fg'"
              @click="source = m"
            >
              {{ m }}
            </button>
          </div>
        </div>
        <template v-if="source === 'character'">
          <p
            v-if="characters && !characters.length"
            class="mt-1.5 text-small text-fg-3"
          >
            This Page has no characters yet.
            <RouterLink
              :to="{ name: 'characters' }"
              class="text-accent underline underline-offset-2"
              >Create a character</RouterLink
            >
          </p>
          <div v-else class="mt-1.5 flex flex-wrap gap-2">
            <label
              v-for="c in characters ?? []"
              :key="c.id"
              class="flex h-9 cursor-pointer items-center rounded-full border px-3.5 text-small"
              :class="
                characterId === c.id
                  ? 'border-accent bg-accent-soft/40 font-medium'
                  : 'border-line hover:bg-raised/60'
              "
            >
              <input
                v-model="characterId"
                type="radio"
                name="character"
                :value="c.id"
                class="sr-only"
              />{{ c.name }}
            </label>
            <span v-if="!characters" class="text-small text-fg-3"
              >Loading characters…</span
            >
          </div>
          <template v-if="characterId">
            <p
              v-if="pictures && !pictures.some((p) => p.usable)"
              class="mt-3 text-small text-warn"
            >
              None of this character's pictures can go to Kling: it takes JPEG or
              PNG. Add a picture in Assets, under Characters.
            </p>
            <div
              v-else
              class="mt-3 flex flex-wrap gap-2"
              role="radiogroup"
              aria-label="Picture to move"
            >
              <label
                v-for="p in pictures ?? []"
                :key="p.id"
                class="relative block h-24 w-[72px] overflow-hidden rounded-md border-2"
                :class="[
                  imageId === p.id ? 'border-accent' : 'border-transparent',
                  p.usable ? 'cursor-pointer' : 'cursor-not-allowed opacity-40',
                ]"
                :title="p.why ?? undefined"
              >
                <input
                  v-model="imageId"
                  type="radio"
                  name="picture"
                  :value="p.id"
                  :disabled="!p.usable"
                  class="sr-only"
                  :aria-label="p.why ?? 'Picture'"
                />
                <img
                  :src="aiImageUrl(p.id)"
                  alt=""
                  loading="lazy"
                  class="size-full object-cover"
                />
              </label>
            </div>
          </template>
        </template>
        <template v-else>
          <input
            ref="ownInput"
            type="file"
            accept="image/jpeg,image/png,image/*"
            class="sr-only"
            tabindex="-1"
            aria-hidden="true"
            @change="pickOwn(($event.target as HTMLInputElement).files?.[0])"
          />
          <div
            v-if="!own"
            class="mt-2 flex items-center gap-4 rounded-md border border-dashed px-5 py-5 transition-colors max-sm:flex-wrap"
            :class="ownDragging ? 'border-accent bg-accent-soft/40' : 'border-line-strong'"
            @dragover.prevent="ownDragging = true"
            @dragleave="ownDragging = false"
            @drop.prevent="pickOwn($event.dataTransfer?.files[0])"
          >
            <Icon name="image" :size="22" class="shrink-0 text-fg-3" />
            <div class="min-w-0 flex-1">
              <p class="text-body font-medium">Choose a picture of the person to move</p>
              <p class="text-cap text-fg-3">
                JPEG or PNG, at least 300 px, up to 10 MB. Use a picture of you or of someone who agreed to it.
              </p>
            </div>
            <button type="button" class="btn" @click="ownInput?.click()">Browse</button>
          </div>
          <template v-else>
            <div
              class="mt-2 flex items-center gap-4 rounded-md border border-line px-4 py-4"
              @dragover.prevent
              @drop.prevent="pickOwn($event.dataTransfer?.files[0])"
            >
              <img
                :src="own.url"
                alt=""
                class="h-24 w-[72px] shrink-0 rounded-md border-2 object-cover"
                :class="ownProblem ? 'border-transparent opacity-60' : 'border-accent'"
              />
              <div class="min-w-0 flex-1">
                <p class="truncate text-body font-medium">{{ own.file.name }}</p>
                <p class="tnum text-cap text-fg-3">
                  <template v-if="own.width">{{ own.width }}×{{ own.height }} · </template>{{ bytes(own.file.size) }}
                </p>
              </div>
              <button type="button" class="btn" @click="ownInput?.click()">Change</button>
            </div>
            <p v-if="ownProblem" role="alert" class="mt-2 text-small text-warn">{{ ownProblem }}</p>
          </template>
        </template>
      </fieldset>

      <!-- Motion clip, and the part of it to keep (Figma 30d) -->
      <div>
        <span class="label">Motion clip</span>
        <div
          class="panel mt-1.5 px-5 py-5 transition-colors"
          :class="[
            clip ? '' : 'border-dashed',
            dragging ? 'border-accent bg-accent-soft/40' : '',
          ]"
          @dragover.prevent="dragging = true"
          @dragleave="dragging = false"
          @drop.prevent="onDrop"
        >
          <label
            class="flex items-center gap-4"
            :class="working ? 'pointer-events-none' : 'cursor-pointer'"
          >
            <span
              class="grid size-11 shrink-0 place-items-center rounded-lg bg-raised text-fg-2"
              ><Icon name="film" :size="20"
            /></span>
            <span class="min-w-0 flex-1">
              <span class="block truncate text-body font-medium">{{
                clip ? clip.name : "Choose the clip to copy"
              }}</span>
              <span class="tnum block text-small text-fg-3">
                <template v-if="clip">
                  {{ bytes(clip.size)
                  }}<template v-if="meta.durationSec">
                    · {{ duration(meta.durationSec) }}</template
                  ><template v-if="meta.width">
                    · {{ meta.width }}×{{ meta.height }}</template
                  >
                </template>
                <template v-else
                  >MP4 or MOV, at least 3 seconds. You keep up to 15 seconds of
                  it. Use footage of you or of someone who agreed to
                  it.</template
                >
              </span>
            </span>
            <span class="btn btn-secondary pointer-events-none">{{
              clip ? "Change" : "Browse"
            }}</span>
            <input
              type="file"
              accept="video/mp4,video/quicktime,.mp4,.mov"
              class="sr-only"
              :disabled="working"
              @change="pickClip(($event.target as HTMLInputElement).files?.[0])"
            />
          </label>

          <template
            v-if="
              clip &&
              meta.durationSec &&
              meta.durationSec >= 3 &&
              (canCut || !needsCut)
            "
          >
            <ClipTrim
              v-if="canCut"
              v-model:start="trimStart"
              v-model:end="trimEnd"
              :clip-sec="meta.durationSec"
              :min="3"
              :max="maxSec"
              :frames="frames"
              :disabled="working"
            />
            <p class="tnum mt-3 text-small font-medium">
              Keeps {{ duration(trimStart) }}–{{ duration(trimEnd) }} ·
              {{ billedSec }} s<template v-if="estimate != null">
                · about {{ usd(estimate) }}</template
              >
            </p>
            <p v-if="canCut && !cutting" class="mt-1 text-cap text-fg-3">
              <template v-if="orientation === 'image'"
                >When the pose follows the picture, Kling takes up to 10
                s.</template
              >
              <template v-else
                >Drag either end to change the length (3 to 15 s), or drag the
                middle to move it.</template
              >
            </p>
            <div v-if="cutting" class="mt-3" role="status">
              <p class="tnum mb-1.5 text-cap text-fg-2">
                Cutting the clip… {{ Math.floor(cutPct) }}%
              </p>
              <div class="h-1 overflow-hidden rounded-full bg-line">
                <div
                  class="h-full bg-accent transition-[width] duration-200 motion-reduce:transition-none"
                  :style="{ width: `${cutPct}%` }"
                />
              </div>
            </div>
          </template>
        </div>
        <p v-if="clipProblem" class="mt-2 text-cap text-warn">
          {{ clipProblem }}
        </p>
      </div>

      <!-- Options: one group -->
      <div
        class="grid grid-cols-[minmax(0,1fr)] divide-y divide-line rounded-md border border-line-strong sm:grid-cols-2 sm:divide-x sm:divide-y-0"
      >
        <fieldset class="px-3 py-2.5">
          <legend class="sr-only">Pose and length follow</legend>
          <span class="block text-cap text-fg-3" aria-hidden="true"
            >Pose and length follow</span
          >
          <div class="mt-1.5 flex gap-1">
            <label
              v-for="o in [
                { v: 'video', t: 'Clip' },
                { v: 'image', t: 'Picture' },
              ] as const"
              :key="o.v"
              class="flex h-8 flex-1 cursor-pointer items-center justify-center rounded text-small"
              :class="
                orientation === o.v
                  ? 'bg-accent-soft font-medium text-accent'
                  : 'text-fg-2 hover:bg-raised/60'
              "
            >
              <input
                v-model="orientation"
                type="radio"
                name="orientation"
                :value="o.v"
                class="sr-only"
              />{{ o.t }}
            </label>
          </div>
        </fieldset>
        <fieldset class="px-3 py-2.5">
          <legend class="sr-only">Sound</legend>
          <span class="block text-cap text-fg-3" aria-hidden="true">Sound</span>
          <div class="mt-1.5 flex gap-1">
            <label
              v-for="o in [
                { v: true, t: 'Keep clip sound' },
                { v: false, t: 'Silent' },
              ] as const"
              :key="String(o.v)"
              class="flex h-8 flex-1 cursor-pointer items-center justify-center rounded text-small"
              :class="
                keepSound === o.v
                  ? 'bg-accent-soft font-medium text-accent'
                  : 'text-fg-2 hover:bg-raised/60'
              "
            >
              <input
                v-model="keepSound"
                type="radio"
                name="sound"
                :value="o.v"
                class="sr-only"
              />{{ o.t }}
            </label>
          </div>
        </fieldset>
      </div>

      <label class="block">
        <span class="label"
          >Describe the scene
          <span class="font-normal text-fg-3">(optional)</span></span
        >
        <textarea
          v-model="prompt"
          rows="3"
          :maxlength="PROMPT_MAX"
          class="field mt-1.5 w-full resize-y"
          placeholder="Moonlit castle courtyard, light rain, slow push-in"
        />
      </label>

      <label class="block">
        <span class="label">Title</span>
        <input
          v-model="title"
          type="text"
          required
          maxlength="200"
          class="field mt-1.5 w-full"
          placeholder="The dragon queen dances"
        />
      </label>

      <fieldset>
        <legend class="label">Post as</legend>
        <div class="mt-1.5 grid grid-cols-2 gap-2">
          <label
            v-for="f in [
              { v: 'reel', t: 'Reel', d: 'Vertical, 3 to 90 seconds' },
              { v: 'video', t: 'Video', d: 'Any shape or length' },
            ] as const"
            :key="f.v"
            class="flex cursor-pointer items-start gap-2.5 rounded-md border px-3 py-2.5"
            :class="
              format === f.v
                ? 'border-accent bg-accent-soft/40'
                : 'border-line hover:bg-raised/60'
            "
          >
            <input
              v-model="format"
              type="radio"
              name="motion-format"
              :value="f.v"
              class="mt-1 accent-[var(--color-accent)]"
            />
            <span>
              <span class="block text-small font-medium">{{ f.t }}</span>
              <span class="block text-cap text-fg-3">{{ f.d }}</span>
            </span>
          </label>
        </div>
      </fieldset>
    </form>

    <!-- Result -->
    <section aria-labelledby="motion-result-h" aria-live="polite">
      <h2 id="motion-result-h" class="label">Result</h2>
      <div
        class="mt-1.5 grid aspect-[9/16] w-full place-items-center overflow-hidden rounded-lg border border-line-strong bg-raised/40"
      >
        <video
          v-if="
            job?.hasResult && (job.status === 'done' || job.status === 'saved')
          "
          :src="motionVideoUrl(job.id)"
          controls
          playsinline
          class="size-full bg-black object-contain"
        />
        <div v-else-if="uploading" class="w-full px-5">
          <p class="tnum mb-2 text-small font-medium">
            Uploading the clip {{ Math.floor(uploadPct) }}%
          </p>
          <div class="h-1 overflow-hidden rounded-full bg-line">
            <div
              class="h-full bg-accent transition-[width] duration-300 motion-reduce:transition-none"
              :style="{ width: `${uploadPct}%` }"
            />
          </div>
        </div>
        <div
          v-else-if="job?.status === 'running'"
          class="w-full space-y-3 px-5"
        >
          <AiStatus state="working" :steps="steps" :started-at="startedAt" />
          <p class="text-cap text-fg-3">
            Kling usually takes a few minutes. You can leave this page; it keeps
            going.
          </p>
        </div>
        <div
          v-else-if="job?.status === 'stopped'"
          class="space-y-1 px-5 text-center"
        >
          <p class="text-small font-medium">Stopped · nothing saved</p>
          <p class="text-cap text-fg-3">
            Kling may still charge for the part it had already made.
          </p>
        </div>
        <div
          v-else-if="job?.status === 'failed'"
          class="space-y-3 px-5 text-center"
        >
          <Icon name="alert" class="mx-auto text-bad" />
          <p class="text-small text-bad">
            {{ job.error ?? "Kling couldn't make the video." }}
          </p>
        </div>
        <div v-else class="space-y-1 px-5 text-center">
          <Icon name="film" :size="22" class="mx-auto mb-2 text-fg-3" />
          <template v-if="estimate != null">
            <p class="tnum text-body font-medium">About {{ usd(estimate) }}</p>
            <p class="tnum text-cap text-fg-3">
              {{ billedSec }} s × ${{ budget!.prices.std }} · Standard 720p
            </p>
          </template>
          <p v-else class="text-small text-fg-3">Your video shows here.</p>
          <p class="text-cap text-fg-3">
            Charged by Kling through AI Gateway credit.
          </p>
        </div>
      </div>

      <!-- What goes with the result -->
      <div v-if="job?.status === 'running'" class="mt-3">
        <button
          type="button"
          class="btn w-full bg-bad text-app"
          :disabled="busy"
          @click="stop"
        >
          Stop
        </button>
      </div>
      <div v-else-if="job?.status === 'done'" class="mt-3 space-y-2">
        <p class="tnum text-cap text-fg-3">{{ resultLine }}</p>
        <div class="flex gap-2">
          <button
            type="button"
            class="btn btn-secondary flex-1"
            :disabled="busy"
            @click="again(false)"
          >
            Make another
          </button>
          <button
            type="button"
            class="btn btn-ghost text-bad"
            :disabled="busy"
            @click="again(true)"
          >
            Delete video
          </button>
        </div>
      </div>
      <div v-else-if="job?.status === 'stopped'" class="mt-3">
        <button
          type="button"
          class="btn btn-secondary w-full"
          :disabled="busy"
          @click="again(true)"
        >
          Start over
        </button>
      </div>
      <div v-else-if="job?.status === 'failed'" class="mt-3">
        <button
          type="button"
          class="btn btn-secondary w-full"
          :disabled="busy"
          @click="chooseAnotherClip"
        >
          Choose another clip
        </button>
      </div>

      <p v-if="capProblem && !job" class="mt-3 text-cap text-warn">
        {{ capProblem }}
      </p>
      <p v-else-if="budget && !job" class="tnum mt-3 text-cap text-fg-3">
        {{ usd(budget.spentUsd) }} of {{ usd(budget.capUsd) }} used this month.
      </p>
    </section>
  </div>

  <!-- Phones: the action sits in a sticky bar at the thumb. -->
  <div
    v-if="!job && !uploading && aiReady"
    class="sticky bottom-0 z-20 -mx-4 mt-6 -mb-6 border-t border-line bg-sidebar/95 px-4 pt-2.5 pb-[max(0.75rem,env(safe-area-inset-bottom))] backdrop-blur md:hidden"
  >
    <button
      type="submit"
      form="motion-form"
      class="btn btn-primary h-12 w-full"
      :disabled="!canMake"
    >
      <Icon name="film" :size="18" /> Make video<template
        v-if="estimate != null"
      >
        · about {{ usd(estimate) }}</template
      >
    </button>
  </div>
  <div
    v-else-if="job?.status === 'done'"
    class="sticky bottom-0 z-20 -mx-4 mt-6 -mb-6 border-t border-line bg-sidebar/95 px-4 pt-2.5 pb-[max(0.75rem,env(safe-area-inset-bottom))] backdrop-blur md:hidden"
  >
    <button
      type="button"
      class="btn btn-primary h-12 w-full"
      :disabled="busy"
      @click="save"
    >
      <Icon name="upload" :size="18" /> Save as upload
    </button>
  </div>
</template>

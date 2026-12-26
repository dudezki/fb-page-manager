<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { api, type PostFormat } from "../api";
import Icon from "../components/Icon.vue";
import MotionPanel from "../components/MotionPanel.vue";
import ThumbnailMaker from "../components/ThumbnailMaker.vue";
import { bytes, duration } from "../format";
import { useAppStore } from "../stores/app";
import { useUploadsStore } from "../stores/uploads";
import { readVideoMeta, titleFromFile, type VideoMeta } from "../upload";
import NoPage from "../components/NoPage.vue";

const store = useAppStore();
const uploads = useUploadsStore();
const router = useRouter();
const route = useRoute();

// File: upload a finished movie. Motion (super admin): make one with Kling motion control. The tab is in the URL.
const tab = computed<"file" | "motion">(() =>
  store.isOwner && route.query.tab === "motion" && !from ? "motion" : "file",
);
const setTab = (t: "file" | "motion") =>
  router.replace({ query: t === "motion" ? { tab: "motion" } : {} });

// Posting a video of the Page's YouTube channel to the Page (super admin). YouTube gives apps no file, so the person
// chooses it here; the list passed along what it knew. Without that (a typed address) only the tie to the video is kept.
interface FromYouTube {
  id: string;
  pageId: string | null;
  title: string;
  short: boolean;
  durationSec: number | null;
  thumbnail: string | null;
}
const from: FromYouTube | null = (() => {
  const id = typeof route.query.youtube === "string" ? route.query.youtube : null;
  if (!id || !store.isOwner) return null;
  const known = (history.state as { youtube?: FromYouTube } | null)?.youtube;
  return known?.id === id ? known : { id, pageId: store.selectedPage?.id ?? null, title: "", short: true, durationSec: null, thumbnail: null };
})();

const video = ref<File | null>(null);
const thumb = ref<File | null>(null);
const thumbPreview = ref<string | null>(null);
const thumbFrom = ref<"frame" | "upload" | null>(null);
const videoSrc = ref<string | null>(null); // the chosen file, for taking frames; nothing is uploaded
const reading = ref(false);
const maker = ref<InstanceType<typeof ThumbnailMaker> | null>(null);
const makerOpen = ref(false);
const meta = ref<VideoMeta>({ durationSec: null, width: null, height: null });
const title = ref(from?.title.slice(0, 200) ?? "");
const format = ref<PostFormat>(from && !from.short ? "video" : "reel");
const pageId = ref<string | null>(from ? from.pageId : (store.selectedPage?.id ?? null));
const dragging = ref<"video" | "thumb" | null>(null);

const step = ref<"form" | "uploading">("form");
const jobBatchId = ref<string | null>(null);
const progress = computed(() =>
  jobBatchId.value ? (uploads.jobFor(jobBatchId.value)?.pct ?? 100) : 0,
);
const error = ref<string | null>(null);

const limitReached = computed(
  () =>
    !store.isOwner &&
    !!store.me &&
    store.me.usage.uploads >= store.me.user.uploadsPerDay,
);
const noPages = computed(() => !store.isOwner && store.pages.length === 0);
const portrait = computed(
  () =>
    !!meta.value.width &&
    !!meta.value.height &&
    meta.value.height > meta.value.width,
);
const reelProblem = computed(() => {
  if (format.value !== "reel" || !video.value) return null;
  const d = meta.value.durationSec;
  if (d !== null && (d < 3 || d > 90))
    return `Reels must be 3 to 90 seconds; this one is ${duration(d)}. Choose Video instead.`;
  if (meta.value.width && !portrait.value)
    return "This video is landscape. Reels should be vertical 9:16, so Video may suit it better.";
  return null;
});
// The chosen file should be the YouTube video: its length is the one thing that can be compared.
const lengthProblem = computed(() => {
  const a = meta.value.durationSec;
  const b = from?.durationSec ?? null;
  if (!video.value || a === null || b === null || Math.abs(a - b) <= 2) return null;
  return `This file is ${duration(a)} long and the YouTube video is ${duration(b)}. Check that it is the same video.`;
});
// What the Upload button still waits for. Owners may leave the Page for later, so it's only listed for contributors.
const checklist = computed(() => [
  { label: "Video", ok: !!video.value },
  { label: "Title", ok: title.value.trim().length > 0 },
  ...(store.isOwner && !from ? [] : [{ label: "Page", ok: !!pageId.value }]),
]);
const missing = computed(() =>
  checklist.value.filter((c) => !c.ok).map((c) => c.label.toLowerCase()),
);

// Bytes sent and a rough time left, from the percentage the upload store reports.
const totalBytes = computed(
  () => (video.value?.size ?? 0) + (thumb.value?.size ?? 0),
);
const startedAt = ref(0);
const now = ref(0);
let tick: ReturnType<typeof setInterval> | undefined;
watch(
  () => step.value,
  (s) => {
    clearInterval(tick);
    if (s !== "uploading") return;
    startedAt.value = now.value = Date.now();
    tick = setInterval(() => (now.value = Date.now()), 1000);
  },
);
onBeforeUnmount(() => clearInterval(tick));
const timeLeft = computed(() => {
  const pct = progress.value ?? 0;
  const elapsed = (now.value - startedAt.value) / 1000;
  if (pct < 2 || pct >= 100 || elapsed < 5) return null; // too early to guess
  const sec = (elapsed / pct) * (100 - pct);
  return sec < 60
    ? "less than a minute left"
    : `about ${Math.round(sec / 60)} min left`;
});
const canSubmit = computed(
  () =>
    !!video.value &&
    title.value.trim().length > 0 &&
    ((store.isOwner && !from) || !!pageId.value) &&
    !limitReached.value,
);

async function pickVideo(file: File | undefined) {
  error.value = null;
  if (!file) return;
  if (file.type !== "video/mp4" && !file.name.toLowerCase().endsWith(".mp4")) {
    error.value = "Choose an .mp4 file.";
    return;
  }
  if (file.size > 10 * 1024 ** 3) {
    error.value = `This file is ${(file.size / 1024 ** 3).toFixed(1)} GB; the app takes up to 10 GB. Nothing was uploaded. Export it as H.264 MP4 at 1080p to make it much smaller.`;
    return;
  }
  video.value = file;
  if (videoSrc.value) URL.revokeObjectURL(videoSrc.value);
  videoSrc.value = URL.createObjectURL(file);
  if (thumbFrom.value === "frame") removeThumb(); // it shows the other video
  if (!title.value) title.value = titleFromFile(file.name);
  reading.value = true;
  const read = await readVideoMeta(file);
  if (video.value !== file) return; // another video was chosen meanwhile
  reading.value = false;
  meta.value = read;
  const d = meta.value.durationSec;
  // Reels are capped at 512 MB (sent to Facebook in one piece); bigger files go as a regular Video.
  format.value =
    portrait.value && (d === null || d <= 90) && file.size <= 512 * 1024 ** 2
      ? "reel"
      : "video";
}

// The browser gave no picture size: it can't show this video, so no frame can be taken.
const canTakeFrame = computed(() => !!video.value && (reading.value || !!meta.value.width));

function setThumb(file: File, from: "frame" | "upload") {
  if (thumbPreview.value) URL.revokeObjectURL(thumbPreview.value);
  thumb.value = file;
  thumbFrom.value = from;
  thumbPreview.value = URL.createObjectURL(file);
}
function removeThumb() {
  if (thumbPreview.value) URL.revokeObjectURL(thumbPreview.value);
  thumb.value = thumbPreview.value = thumbFrom.value = null;
  maker.value?.clear();
}
onBeforeUnmount(() => {
  if (thumbPreview.value) URL.revokeObjectURL(thumbPreview.value);
  if (videoSrc.value) URL.revokeObjectURL(videoSrc.value);
});

// The YouTube video's picture becomes the thumbnail to start with. YouTube lets a page read its pictures, so it is
// loaded as an image and drawn again as a JPEG; where that fails the thumbnail is simply left to the person.
onMounted(async () => {
  if (from) document.title = document.title.replace("Upload a movie", "Post to Facebook");
  if (!from?.thumbnail) return;
  const img = new Image();
  img.crossOrigin = "anonymous";
  img.referrerPolicy = "no-referrer";
  img.src = from.thumbnail;
  try {
    await img.decode();
    const canvas = document.createElement("canvas");
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    canvas.getContext("2d")!.drawImage(img, 0, 0);
    const jpeg = await new Promise<Blob | null>((done) => canvas.toBlob(done, "image/jpeg", 0.92));
    if (!jpeg || thumb.value) return; // the person chose one meanwhile
    const file = new File([jpeg], "youtube-thumbnail.jpg", { type: "image/jpeg" });
    if (await maker.value?.setImage(file)) setThumb(file, "upload");
  } catch {
    /* no picture: the person adds one */
  }
});

async function pickThumb(file: File | undefined) {
  error.value = null;
  if (!file) return;
  if (video.value) return maker.value?.openImage(file);
  // No video yet: the image is used as it is, and Edit can add words later.
  if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) {
    error.value = "Thumbnails can be JPG, PNG or WebP.";
    return;
  }
  if (file.size > 10 * 1024 ** 2) {
    error.value = "Thumbnails must be 10 MB or smaller.";
    return;
  }
  if (!(await maker.value?.setImage(file))) {
    maker.value?.clear();
    error.value = "That file couldn't be opened as an image.";
    return;
  }
  setThumb(file, "upload");
}
function chooseThumb(e: Event) {
  const input = e.target as HTMLInputElement;
  void pickThumb(input.files?.[0]);
  input.value = ""; // so the same file can be picked again
}
function useMade(jpeg: Blob, from: "frame" | "upload") {
  setThumb(new File([jpeg], "thumbnail.jpg", { type: "image/jpeg" }), from);
  makerOpen.value = false;
}

function onDrop(e: DragEvent, kind: "video" | "thumb") {
  dragging.value = null;
  const f = e.dataTransfer?.files?.[0];
  if (kind === "video") void pickVideo(f);
  else void pickThumb(f);
}

async function submit() {
  if (!canSubmit.value || !video.value) return;
  step.value = "uploading";
  error.value = null;
  let batch;
  try {
    batch = await api.createBatch({
      title: title.value.trim(),
      format: format.value,
      pageId: pageId.value,
      ...(from ? { youtubeId: from.id } : {}),
      ...meta.value,
    });
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
    step.value = "form";
    return;
  }
  jobBatchId.value = batch.id;
  // The upload runs in the shared store, so it keeps going if you leave this page (the ring tracks it).
  try {
    await uploads.uploadMovie(batch, video.value, meta.value, thumb.value);
    if (router.currentRoute.value.name === "new-batch") {
      if (batch.pageId) store.selectPage(batch.pageId); // Content lists the current Page only: go where the movie is
      await router.replace({ name: "batch", params: { id: batch.id } });
    }
  } catch (e) {
    if (router.currentRoute.value.name !== "new-batch") return;
    error.value = e instanceof Error ? e.message : String(e);
    step.value = "form";
    jobBatchId.value = null;
  }
}
</script>

<template>
  <header class="mb-6 max-w-[1120px] border-b border-line bg-app max-md:mb-4">
    <div class="flex flex-wrap items-end gap-x-6 gap-y-3 pb-4">
      <div class="min-w-[240px] flex-1">
        <RouterLink
          to="/content"
          class="-ml-1 mb-1 inline-flex h-11 items-center gap-1 text-body text-accent md:hidden"
          ><Icon name="chevron-left" :size="18" /> Content</RouterLink
        >
        <h1 class="text-page font-semibold">{{ from ? "Post to Facebook" : "Upload a movie" }}</h1>
        <div
          v-if="store.isOwner && !from"
          class="mt-2 inline-flex rounded-md border border-line-strong p-0.5"
          role="tablist"
          aria-label="How to add the movie"
        >
          <button
            v-for="t in [
              { v: 'file', l: 'File' },
              { v: 'motion', l: 'Motion' },
            ] as const"
            :key="t.v"
            type="button"
            role="tab"
            :aria-selected="tab === t.v"
            :disabled="step === 'uploading'"
            class="h-8 rounded px-3.5 text-small max-md:h-10"
            :class="
              tab === t.v
                ? 'bg-raised font-medium text-fg'
                : 'text-fg-3 hover:text-fg'
            "
            @click="setTab(t.v)"
          >
            {{ t.l }}
            <span
              v-if="t.v === 'motion'"
              class="ml-1 rounded border border-line-strong px-1 text-cap font-medium uppercase tracking-wide text-fg-3"
              >Beta</span
            >
          </button>
        </div>
        <p class="mt-2 text-small text-fg-3">
          <template v-if="tab === 'motion'"
            >Move one of your characters like a person in a short clip. The
            result becomes a normal upload.</template
          >
          <template v-else-if="from"
            >YouTube doesn't give the video file to apps, so choose the .mp4{{
              from.title ? ` of “${from.title}”` : ""
            }}
            from your computer. Nothing is posted until you say so on the next
            screen.</template
          >
          <template v-else
            >One movie: the .mp4 and its thumbnail. You can write the caption on
            the next screen.</template
          >
        </p>
      </div>

      <div
        v-if="tab === 'motion'"
        id="upload-actions"
        class="ml-auto flex flex-col items-end gap-1.5 max-md:hidden"
      />

      <div
        v-else-if="step === 'uploading'"
        class="ml-auto flex flex-col items-end gap-1.5 max-md:hidden"
        aria-live="polite"
      >
        <p
          class="tnum flex items-center gap-2.5 rounded-lg border border-line-strong bg-raised px-3.5 py-2 text-small font-medium"
        >
          <svg
            class="size-[18px] -rotate-90"
            viewBox="0 0 18 18"
            aria-hidden="true"
          >
            <circle
              cx="9"
              cy="9"
              r="7"
              fill="none"
              stroke="var(--color-line-strong)"
              stroke-width="2.5"
            />
            <circle
              cx="9"
              cy="9"
              r="7"
              fill="none"
              stroke="var(--color-accent)"
              stroke-width="2.5"
              stroke-linecap="round"
              pathLength="100"
              :stroke-dasharray="`${progress ?? 0} 100`"
              class="transition-[stroke-dasharray] duration-300 motion-reduce:transition-none"
            />
          </svg>
          Uploading<span class="font-mono text-accent"
            >{{ Math.floor(progress ?? 0) }}%</span
          >
        </p>
        <p class="tnum text-cap text-fg-3">
          {{ bytes((totalBytes * (progress ?? 0)) / 100) }} of
          {{ bytes(totalBytes)
          }}<template v-if="timeLeft"> · {{ timeLeft }}</template>
        </p>
      </div>
      <div v-else class="ml-auto flex flex-col items-end gap-1.5 max-md:hidden">
        <div class="flex items-center gap-1.5">
          <RouterLink to="/content" class="btn btn-ghost">Cancel</RouterLink>
          <button
            type="submit"
            form="upload-form"
            class="btn btn-primary"
            :disabled="!canSubmit"
            :aria-describedby="missing.length ? 'upload-missing' : undefined"
          >
            <Icon name="upload" /> Upload movie
          </button>
        </div>
        <ul class="flex gap-3 text-cap" aria-label="Ready to upload">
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
            }}<span class="sr-only">{{
              c.ok ? ", done" : ", still needed"
            }}</span>
          </li>
        </ul>
        <p v-if="missing.length" id="upload-missing" class="sr-only">
          Still needed: {{ missing.join(", ") }}.
        </p>
      </div>
    </div>
    <!-- The divider doubles as the progress line while uploading. -->
    <div
      v-if="step === 'uploading'"
      class="-mb-px h-0.5 bg-accent transition-[width] duration-300 ease-out-expo motion-reduce:transition-none"
      :style="{ width: `${progress ?? 0}%` }"
    />
  </header>

  <NoPage v-if="noPages" />
  <MotionPanel v-else-if="tab === 'motion'" />
  <template v-else>
    <p
      v-if="error"
      role="alert"
      class="notice notice-bad mb-4 max-w-[1120px]"
    >
      {{ error }}
    </p>
    <p
      v-if="limitReached"
      role="alert"
      class="notice notice-warn mb-4"
    >
      You've used all {{ store.me?.user.uploadsPerDay }} uploads for the last 24
      hours. Try again later.
    </p>
    <p
      v-if="store.me && !store.me.app.storageConfigured"
      role="alert"
      class="notice notice-warn mb-4"
    >
      File storage isn't connected yet, so uploads will fail. The super admin
      needs to add the R2 storage settings.
    </p>

    <form
      id="upload-form"
      class="grid max-w-[1120px] grid-cols-[minmax(0,1fr)] gap-6 transition-opacity md:grid-cols-[minmax(0,1fr)_300px]"
      :class="step === 'uploading' && 'pointer-events-none opacity-55'"
      :inert="step === 'uploading' || undefined"
      @submit.prevent="submit"
    >
      <div class="space-y-5">
        <!-- Video -->
        <label
          class="panel flex cursor-pointer items-center gap-4 border-dashed px-5 py-6 transition-colors"
          :class="
            dragging === 'video'
              ? 'border-accent bg-accent-soft/40'
              : 'hover:bg-raised/60'
          "
          @dragover.prevent="dragging = 'video'"
          @dragleave="dragging = null"
          @drop.prevent="onDrop($event, 'video')"
        >
          <span
            class="grid size-11 shrink-0 place-items-center rounded-lg bg-raised text-fg-2"
            ><Icon name="film" :size="20"
          /></span>
          <span class="min-w-0 flex-1">
            <span class="block text-body font-medium">{{
              video ? video.name : "Choose the .mp4"
            }}</span>
            <span class="tnum block text-small text-fg-3">
              <template v-if="video">
                {{ bytes(video.size)
                }}<template v-if="meta.durationSec">
                  · {{ duration(meta.durationSec) }}</template
                ><template v-if="meta.width">
                  · {{ meta.width }}×{{ meta.height }}</template
                >
              </template>
              <template v-else
                ><span class="max-md:hidden"
                  >Drop it here or click to browse.</span
                ><span class="md:hidden"
                  >Tap to choose from Photos or Files.</span
                >
                Up to 10 GB (Reels up to 512 MB).</template
              >
            </span>
          </span>
          <span class="btn btn-secondary pointer-events-none">{{
            video ? "Change" : "Browse"
          }}</span>
          <input
            type="file"
            accept="video/mp4,.mp4"
            class="sr-only"
            :disabled="step === 'uploading'"
            @change="pickVideo(($event.target as HTMLInputElement).files?.[0])"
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
            placeholder="The Ember Dragon"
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
                name="format"
                :value="f.v"
                class="mt-1 accent-[var(--color-accent)]"
              />
              <span>
                <span class="block text-small font-medium">{{ f.t }}</span>
                <span class="block text-cap text-fg-3">{{ f.d }}</span>
              </span>
            </label>
          </div>
          <p v-if="reelProblem" class="mt-2 text-cap text-warn">
            {{ reelProblem }}
          </p>
          <p v-if="lengthProblem" class="mt-2 text-cap text-warn">
            {{ lengthProblem }}
          </p>
        </fieldset>

        <label v-if="!from" class="block">
          <span class="label">Page</span>
          <select
            v-model="pageId"
            class="field mt-1.5 w-full"
            :required="!store.isOwner"
          >
            <option v-if="store.isOwner" :value="null">Decide later</option>
            <option v-for="p in store.pages" :key="p.id" :value="p.id">
              {{ p.name }}
            </option>
          </select>
        </label>
      </div>

      <!-- Thumbnail -->
      <div>
        <span class="label">Thumbnail</span>
        <template v-if="thumbPreview">
          <img
            :src="thumbPreview"
            alt="Thumbnail"
            class="mt-1.5 block max-h-[533px] max-w-full rounded-lg"
          />
          <div class="mt-3 flex gap-2">
            <button
              type="button"
              class="btn btn-secondary max-md:flex-1"
              aria-haspopup="dialog"
              @click="makerOpen = true"
            >
              Edit
            </button>
            <button
              type="button"
              class="btn btn-ghost max-md:flex-1"
              @click="removeThumb"
            >
              Remove
            </button>
          </div>
        </template>
        <template v-else>
          <div
            class="relative mt-1.5 grid w-full place-items-center overflow-hidden rounded-lg border border-dashed transition-colors"
            :class="[
              dragging === 'thumb'
                ? 'border-accent bg-accent-soft/40'
                : 'border-line-strong',
              portrait || !meta.width ? 'aspect-[9/16]' : 'aspect-video',
              !video && 'hover:bg-raised/60',
            ]"
            @dragover.prevent="dragging = 'thumb'"
            @dragleave="dragging = null"
            @drop.prevent="onDrop($event, 'thumb')"
          >
            <div v-if="video" class="flex flex-col items-center gap-2">
              <button
                v-if="canTakeFrame"
                type="button"
                class="btn btn-secondary"
                aria-haspopup="dialog"
                :disabled="reading"
                @click="maker?.openFrame()"
              >
                Take a frame
              </button>
              <label
                class="btn cursor-pointer focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-accent"
                :class="canTakeFrame ? 'btn-ghost' : 'btn-secondary'"
              >
                Upload an image
                <input
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  class="sr-only"
                  @change="chooseThumb"
                />
              </label>
            </div>
            <label
              v-else
              class="absolute inset-0 grid cursor-pointer place-items-center rounded-lg focus-within:outline-2 focus-within:-outline-offset-2 focus-within:outline-accent"
            >
              <span class="px-4 text-center text-small text-fg-3">
                <Icon name="image" :size="22" class="mx-auto mb-2" />
                Drop an image or click.<br />JPG, PNG or WebP.
              </span>
              <input
                type="file"
                accept="image/jpeg,image/png,image/webp"
                class="sr-only"
                @change="chooseThumb"
              />
            </label>
          </div>
          <p v-if="video && !canTakeFrame" class="mt-2 text-cap text-warn">
            This browser can't show frames from this video. Use an image, or try
            Chrome or Safari.
          </p>
          <p v-else class="mt-2 text-cap text-fg-3">
            {{
              video
                ? "Optional. Without one, Facebook picks a frame."
                : "Choose the video to take a frame from it."
            }}
          </p>
        </template>
      </div>

      <p v-if="step === 'uploading'" class="text-cap text-fg-3 md:col-span-2">
        You can switch pages; the ring at the top right keeps track. Don't close
        or reload this tab until it's done.
      </p>
    </form>

    <!-- Phones: the upload action lives in a sticky bar at the thumb, with what is still missing above it. -->
    <div
      class="sticky bottom-0 z-20 -mx-4 mt-6 -mb-6 border-t border-line bg-sidebar/95 px-4 pt-2.5 pb-[max(0.75rem,env(safe-area-inset-bottom))] backdrop-blur md:hidden"
      aria-live="polite"
    >
      <template v-if="step === 'uploading'">
        <p class="tnum mb-2 flex justify-between text-cap text-fg-3">
          <span
            >{{ bytes((totalBytes * (progress ?? 0)) / 100) }} of
            {{ bytes(totalBytes) }}</span
          ><span v-if="timeLeft">{{ timeLeft }}</span>
        </p>
        <div
          class="relative h-12 overflow-hidden rounded-[10px] bg-raised"
          role="progressbar"
          aria-label="Upload"
          :aria-valuenow="Math.floor(progress ?? 0)"
          aria-valuemin="0"
          aria-valuemax="100"
        >
          <span
            class="absolute inset-y-0 left-0 bg-accent-soft transition-[width] duration-300 motion-reduce:transition-none"
            :style="{ width: `${progress ?? 0}%` }"
          />
          <span
            class="tnum relative grid h-full place-items-center text-body font-medium"
            >Uploading {{ Math.floor(progress ?? 0) }}%</span
          >
        </div>
      </template>
      <template v-else>
        <ul
          v-if="missing.length"
          class="mb-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-cap text-fg-3"
          aria-label="Still needed"
        >
          <li aria-hidden="true">Still needed:</li>
          <li
            v-for="m in missing"
            :key="m"
            class="flex items-center gap-1.5 font-medium text-fg-2 capitalize"
          >
            <span class="size-1.5 rounded-full bg-warn" aria-hidden="true" />{{
              m
            }}
          </li>
        </ul>
        <button
          type="submit"
          form="upload-form"
          class="btn btn-primary h-12 w-full"
          :disabled="!canSubmit"
        >
          <Icon name="upload" :size="18" /> Upload movie
        </button>
      </template>
    </div>
  </template>

  <!-- Outside the tabs, so it keeps its picture and settings while someone looks at Motion. -->
  <ThumbnailMaker
    ref="maker"
    v-model:open="makerOpen"
    :video-src="videoSrc"
    :video-size="meta"
    :format="format"
    :title="title"
    :page="store.pages.find((p) => p.id === pageId)"
    @use="useMade"
  />
</template>

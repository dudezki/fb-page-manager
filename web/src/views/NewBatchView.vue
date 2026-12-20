<script setup lang="ts">
import { computed, ref } from "vue";
import { useRouter } from "vue-router";
import { api, type PostFormat } from "../api";
import Icon from "../components/Icon.vue";
import { bytes, duration } from "../format";
import { useAppStore } from "../stores/app";
import { useUploadsStore } from "../stores/uploads";
import { readVideoMeta, titleFromFile, type VideoMeta } from "../upload";

const store = useAppStore();
const uploads = useUploadsStore();
const router = useRouter();

const video = ref<File | null>(null);
const thumb = ref<File | null>(null);
const thumbPreview = ref<string | null>(null);
const meta = ref<VideoMeta>({ durationSec: null, width: null, height: null });
const title = ref("");
const format = ref<PostFormat>("reel");
const pageId = ref<string | null>(store.selectedPage?.id ?? null);
const dragging = ref<"video" | "thumb" | null>(null);

const step = ref<"form" | "uploading">("form");
const jobBatchId = ref<string | null>(null);
const progress = computed(() => (jobBatchId.value ? uploads.jobFor(jobBatchId.value)?.pct ?? 100 : 0));
const error = ref<string | null>(null);

const limitReached = computed(() => !store.isOwner && !!store.me && store.me.usage.uploads >= store.me.user.uploadsPerDay);
const noPages = computed(() => !store.isOwner && store.pages.length === 0);
const portrait = computed(() => !!meta.value.width && !!meta.value.height && meta.value.height > meta.value.width);
const reelProblem = computed(() => {
  if (format.value !== "reel" || !video.value) return null;
  const d = meta.value.durationSec;
  if (d !== null && (d < 3 || d > 90)) return `Reels must be 3 to 90 seconds; this one is ${duration(d)}. Choose Video instead.`;
  if (meta.value.width && !portrait.value) return "This video is landscape. Reels should be vertical 9:16, so Video may suit it better.";
  return null;
});
const canSubmit = computed(() => !!video.value && title.value.trim().length > 0 && (store.isOwner || !!pageId.value) && !limitReached.value);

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
  if (!title.value) title.value = titleFromFile(file.name);
  meta.value = await readVideoMeta(file);
  const d = meta.value.durationSec;
  // Reels are capped at 512 MB (sent to Facebook in one piece); bigger files go as a regular Video.
  format.value = portrait.value && (d === null || d <= 90) && file.size <= 512 * 1024 ** 2 ? "reel" : "video";
}

function pickThumb(file: File | undefined) {
  error.value = null;
  if (!file) return;
  if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) {
    error.value = "Thumbnails can be JPG, PNG or WebP.";
    return;
  }
  if (file.size > 10 * 1024 ** 2) {
    error.value = "Thumbnails must be 10 MB or smaller.";
    return;
  }
  if (thumbPreview.value) URL.revokeObjectURL(thumbPreview.value);
  thumb.value = file;
  thumbPreview.value = URL.createObjectURL(file);
}

function onDrop(e: DragEvent, kind: "video" | "thumb") {
  dragging.value = null;
  const f = e.dataTransfer?.files?.[0];
  if (kind === "video") void pickVideo(f);
  else pickThumb(f);
}

async function submit() {
  if (!canSubmit.value || !video.value) return;
  step.value = "uploading";
  error.value = null;
  let batch;
  try {
    batch = await api.createBatch({ title: title.value.trim(), format: format.value, pageId: pageId.value, ...meta.value });
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
    step.value = "form";
    return;
  }
  jobBatchId.value = batch.id;
  // The upload runs in the shared store, so it keeps going if you leave this page (the ring tracks it).
  try {
    await uploads.uploadMovie(batch, video.value, meta.value, thumb.value);
    if (router.currentRoute.value.name === "new-batch") await router.replace({ name: "batch", params: { id: batch.id } });
  } catch (e) {
    if (router.currentRoute.value.name !== "new-batch") return;
    error.value = e instanceof Error ? e.message : String(e);
    step.value = "form";
    jobBatchId.value = null;
  }
}
</script>

<template>
  <header class="mb-6">
    <h1 class="text-page font-semibold">Upload a movie</h1>
    <p class="mt-1 text-small text-fg-3">One movie: the .mp4 and its thumbnail. You can write the caption on the next screen.</p>
  </header>

  <p v-if="noPages" role="alert" class="mb-4 rounded-md bg-warn-soft px-3 py-2 text-small text-warn">
    You haven't been assigned to a Page yet. Ask the super admin to add you to one.
  </p>
  <p v-else-if="limitReached" role="alert" class="mb-4 rounded-md bg-warn-soft px-3 py-2 text-small text-warn">
    You've used all {{ store.me?.user.uploadsPerDay }} uploads for the last 24 hours. Try again later.
  </p>
  <p v-if="store.me && !store.me.app.storageConfigured" role="alert" class="mb-4 rounded-md bg-warn-soft px-3 py-2 text-small text-warn">
    File storage isn't connected yet, so uploads will fail. The super admin needs to add the R2 storage settings.
  </p>

  <form class="grid max-w-[920px] gap-5 md:grid-cols-[1fr_260px]" @submit.prevent="submit">
    <div class="space-y-5">
      <!-- Video -->
      <label
        class="panel flex cursor-pointer items-center gap-4 border-dashed px-5 py-6 transition-colors"
        :class="dragging === 'video' ? 'border-accent bg-accent-soft/40' : 'hover:bg-raised/60'"
        @dragover.prevent="dragging = 'video'"
        @dragleave="dragging = null"
        @drop.prevent="onDrop($event, 'video')"
      >
        <span class="grid size-11 shrink-0 place-items-center rounded-lg bg-raised text-fg-2"><Icon name="film" :size="20" /></span>
        <span class="min-w-0 flex-1">
          <span class="block text-body font-medium">{{ video ? video.name : "Choose the .mp4" }}</span>
          <span class="tnum block text-small text-fg-3">
            <template v-if="video">
              {{ bytes(video.size) }}<template v-if="meta.durationSec"> · {{ duration(meta.durationSec) }}</template
              ><template v-if="meta.width"> · {{ meta.width }}×{{ meta.height }}</template>
            </template>
            <template v-else>Drop it here or click to browse. Up to 10 GB (Reels up to 512 MB).</template>
          </span>
        </span>
        <span class="btn btn-secondary pointer-events-none">{{ video ? "Change" : "Browse" }}</span>
        <input type="file" accept="video/mp4,.mp4" class="sr-only" :disabled="step === 'uploading'" @change="pickVideo(($event.target as HTMLInputElement).files?.[0])" />
      </label>

      <label class="block">
        <span class="label">Title</span>
        <input v-model="title" type="text" required maxlength="200" class="field mt-1.5 w-full" placeholder="The Ember Dragon" />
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
            :class="format === f.v ? 'border-accent bg-accent-soft/40' : 'border-line hover:bg-raised/60'"
          >
            <input v-model="format" type="radio" name="format" :value="f.v" class="mt-1 accent-[var(--color-accent)]" />
            <span>
              <span class="block text-small font-medium">{{ f.t }}</span>
              <span class="block text-cap text-fg-3">{{ f.d }}</span>
            </span>
          </label>
        </div>
        <p v-if="reelProblem" class="mt-2 text-cap text-warn">{{ reelProblem }}</p>
      </fieldset>

      <label class="block">
        <span class="label">Page</span>
        <select v-model="pageId" class="field mt-1.5 w-full" :required="!store.isOwner">
          <option v-if="store.isOwner" :value="null">Decide later</option>
          <option v-for="p in store.pages" :key="p.id" :value="p.id">{{ p.name }}</option>
        </select>
      </label>
    </div>

    <!-- Thumbnail -->
    <div>
      <span class="label">Thumbnail</span>
      <label
        class="mt-1.5 grid aspect-[9/16] w-full cursor-pointer place-items-center overflow-hidden rounded-lg border border-dashed transition-colors"
        :class="dragging === 'thumb' ? 'border-accent bg-accent-soft/40' : 'border-line-strong hover:bg-raised/60'"
        @dragover.prevent="dragging = 'thumb'"
        @dragleave="dragging = null"
        @drop.prevent="onDrop($event, 'thumb')"
      >
        <img v-if="thumbPreview" :src="thumbPreview" alt="Thumbnail preview" class="size-full object-cover" />
        <span v-else class="px-4 text-center text-small text-fg-3">
          <Icon name="image" :size="22" class="mx-auto mb-2" />
          Drop an image or click.<br />JPG, PNG or WebP.
        </span>
        <input type="file" accept="image/jpeg,image/png,image/webp" class="sr-only" :disabled="step === 'uploading'" @change="pickThumb(($event.target as HTMLInputElement).files?.[0])" />
      </label>
      <p class="mt-2 text-cap text-fg-3">Optional. Without one, Facebook picks a frame.</p>
    </div>

    <div class="md:col-span-2">
      <p v-if="error" role="alert" class="mb-3 rounded-md bg-bad-soft px-3 py-2 text-small text-bad">{{ error }}</p>
      <div v-if="step === 'uploading'" class="mb-3" aria-live="polite">
        <p class="tnum mb-1 flex justify-between text-small text-fg-2">
          <span>Uploading{{ thumb ? " video and thumbnail" : " video" }}</span><span>{{ Math.floor(progress ?? 0) }}%</span>
        </p>
        <div class="h-1.5 overflow-hidden rounded-full bg-raised">
          <div class="h-full rounded-full bg-accent transition-[width] duration-300 ease-out-expo motion-reduce:transition-none" :style="{ width: `${progress ?? 0}%` }" />
        </div>
        <p class="mt-1.5 text-cap text-fg-3">You can switch pages; the ring at the top right keeps track. Don't close or reload this tab until it's done.</p>
      </div>
      <div class="flex gap-2">
        <button class="btn btn-primary" :disabled="!canSubmit || step === 'uploading'">
          <Icon name="upload" /> {{ step === "uploading" ? "Uploading…" : "Upload movie" }}
        </button>
        <RouterLink to="/batches" class="btn btn-ghost">Cancel</RouterLink>
      </div>
    </div>
  </form>
</template>

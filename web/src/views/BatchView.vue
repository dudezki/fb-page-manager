<script setup lang="ts">
import AiLabelSwitch from "../components/AiLabelSwitch.vue";
import CaptionRating from "../components/CaptionRating.vue";
import CaptionTools from "../components/CaptionTools.vue";
import { styledInHook } from "../lib/fancyText";
import { computed, nextTick, onUnmounted, reactive, ref, watch } from "vue";
import { RouterLink, useRouter } from "vue-router";
import { type AiRequestRef, api, mediaUrl, type Batch, type FacebookStatus, type Preflight, type Slots } from "../api";
import Icon from "../components/Icon.vue";
import StatusBar from "../components/StatusBar.vue";
import AiStatus from "../components/AiStatus.vue";
import { useAiJob } from "../composables/useAiJob";
import MovieSkeleton from "../components/skeletons/MovieSkeleton.vue";
import { useSkeleton } from "../composables/useSkeleton";
import MovieThumbnailDrawer from "../components/MovieThumbnailDrawer.vue";
import ThumbnailMaker from "../components/ThumbnailMaker.vue";
import { blobBase64 } from "../lib/cropImage";
import VideoPlayer from "../components/VideoPlayer.vue";
import StatusBadge from "../components/StatusBadge.vue";
import { bytes, duration, toLocalInput, when } from "../format";
import { useAppStore } from "../stores/app";
import { useUploadsStore } from "../stores/uploads";
import AiKeyNotice from "../components/AiKeyNotice.vue";
import { useAiReady } from "../lib/aiReady";
import { uploadFile } from "../upload";

const props = defineProps<{ id: string }>();
const store = useAppStore();
const uploads = useUploadsStore();
const router = useRouter();

const batch = ref<Batch | null>(null);
const aiReady = useAiReady("text", () => batch.value?.pageId);
const preflight = ref<Preflight>({ errors: [], warnings: [] });
const slots = ref<Slots | null>(null);
const notFound = ref(false);
const skeleton = useSkeleton(() => !batch.value && !notFound.value);
const error = ref<string | null>(null);
const saving = ref(false);
const savedAt = ref<number | null>(null);
const generating = ref<null | "new" | "shorter" | "stronger_hook">(null);
const publishing = ref(false);
const confirmOpen = ref(false);
const pickedTime = ref<string>(""); // datetime-local value
const mode = ref<"schedule" | "now">("schedule");

// Editable fields
const form = ref({ title: "", description: "", format: "reel" as "reel" | "video", pageId: null as string | null, caption: "", hashtagText: "" });

function fill(b: Batch) {
  form.value = {
    title: b.title,
    description: b.description,
    format: b.format,
    pageId: b.pageId ?? (store.pages.length === 1 ? store.pages[0]!.id : (store.selectedPage?.id ?? null)),
    caption: b.caption,
    hashtagText: b.hashtags.join(" "),
  };
  if (b.scheduledFor) pickedTime.value = toLocalInput(b.scheduledFor);
}

async function load() {
  try {
    const r = await api.batch(props.id);
    batch.value = r.batch;
    preflight.value = r.preflight;
    fill(r.batch);
    notFound.value = false;
    loadSlots();
    // Reopened mid-upload: pick the regular-video upload back up where it stopped.
    if (store.isOwner) uploads.resume([r.batch]);
  } catch (e) {
    notFound.value = true;
    error.value = e instanceof Error ? e.message : String(e);
  }
}
watch(() => props.id, load, { immediate: true });

// After posting, Facebook still encodes the video (long movies can take a while) and may reject it.
// Ask Facebook directly, and keep asking every 30 s while it is processing.
const fbStatus = ref<FacebookStatus | null>(null);
const fbChecking = ref(false);
let fbTimer: ReturnType<typeof setTimeout> | undefined;
async function checkFacebook() {
  clearTimeout(fbTimer);
  const b = batch.value;
  if (!b?.fbVideoId || !["published", "scheduled"].includes(b.status)) return void (fbStatus.value = null);
  fbChecking.value = true;
  try {
    fbStatus.value = (await api.facebookStatus(b.id)).status;
    if (fbStatus.value.permalink && batch.value) batch.value.fbPermalink = fbStatus.value.permalink;
  } catch (e) {
    fbStatus.value = { state: "unknown", progress: null, message: e instanceof Error ? e.message : String(e), permalink: null };
  } finally {
    fbChecking.value = false;
  }
  if (fbStatus.value?.state === "processing") fbTimer = setTimeout(checkFacebook, 30_000);
}
watch(() => [batch.value?.id, batch.value?.status, batch.value?.fbVideoId], checkFacebook);
onUnmounted(() => clearTimeout(fbTimer));

async function loadSlots() {
  if (!batch.value || !store.isOwner) return;
  slots.value = await api.slots(batch.value.id).catch(() => null);
  if (!pickedTime.value && slots.value?.slots[0]) pickedTime.value = toLocalInput(slots.value.slots[0].at);
}

// Suggestions follow the app's time zone setting; while it is still the UTC default, offer the browser's zone.
const browserZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
const zoneMismatch = computed(() => slots.value?.timezone === "UTC" && browserZone !== "UTC");
const zoneSaving = ref(false);
async function useBrowserZone() {
  zoneSaving.value = true;
  try {
    await api.saveSettings({ timezone: browserZone });
    pickedTime.value = "";
    await loadSlots();
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    zoneSaving.value = false;
  }
}

const captionEl = ref<HTMLTextAreaElement | null>(null);
// Facebook no longer has the video: found by a sync, or by the check this page just made.
const goneFromFacebook = computed(() => batch.value?.status === "removed" || fbStatus.value?.state === "missing");
// Only the super admin may play a Page's videos from Facebook (DEPLOY.md, roles); others keep the link.
const playsFromFacebook = computed(() => {
  const b = batch.value;
  return !!b?.videoRemovedAt && !!b.fbVideoId && !!b.pageId && !goneFromFacebook.value && store.isOwner;
});
const facebookRatio = computed(() => {
  const { width, height, format } = batch.value!;
  return width && height ? width / height : format === "reel" ? 9 / 16 : 16 / 9;
});
const locked = computed(() => !!batch.value && ["uploading", "scheduled", "published", "removed"].includes(batch.value.status));
const hashtags = computed(() =>
  form.value.hashtagText
    .split(/[\s,]+/)
    .map((t) => t.trim())
    .filter(Boolean)
    .map((t) => (t.startsWith("#") ? t : `#${t}`)),
);
/** The AI label is #AIGenerated in the hashtags; the switch adds or removes it and saves. */
const isAiTag = (t: string) => t.toLowerCase() === "#aigenerated";
const aiLabel = computed({
  get: () => hashtags.value.some(isAiTag),
  set: (on: boolean) => {
    const rest = hashtags.value.filter((t) => !isAiTag(t));
    form.value.hashtagText = (on ? [...rest, "#AIGenerated"] : rest).join(" ");
    void save();
  },
});
const badTags = computed(() => hashtags.value.filter((t) => !/^#[\p{L}\p{N}_]+$/u.test(t)));
const dirty = computed(() => {
  const b = batch.value;
  if (!b) return false;
  return (
    b.title !== form.value.title ||
    b.description !== form.value.description ||
    b.format !== form.value.format ||
    b.pageId !== form.value.pageId ||
    b.caption !== form.value.caption ||
    b.hashtags.join(" ") !== hashtags.value.join(" ")
  );
});

async function save(): Promise<boolean> {
  if (!batch.value || locked.value) return true;
  if (badTags.value.length) {
    error.value = `Fix these hashtags: ${badTags.value.join(", ")}`;
    return false;
  }
  if (!dirty.value) return true;
  saving.value = true;
  try {
    const r = await api.patchBatch(batch.value.id, {
      title: form.value.title,
      description: form.value.description,
      format: form.value.format,
      pageId: form.value.pageId,
      caption: form.value.caption,
      hashtags: hashtags.value,
    });
    batch.value = r.batch;
    preflight.value = r.preflight;
    store.upsertBatch(r.batch);
    savedAt.value = Date.now();
    error.value = null;
    return true;
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
    return false;
  } finally {
    saving.value = false;
  }
}

// The AI-at-work chip for the caption, and a key that replays the reveal when a new caption lands.
const captionJob = reactive(useAiJob());
const captionReveal = ref(0);
/** The request behind the caption just written on this movie, to rate it. */
const captionRequest = ref<(AiRequestRef & { batchId: string }) | null>(null);
let lastRefinement: "shorter" | "stronger_hook" | undefined;
// Steps in the order the request does the work; the last one holds until the answer arrives.
const jobSteps = {
  new: ["Reading your description…", "Thinking of a hook…", "Writing the caption…", "Picking hashtags…"],
  shorter: ["Reading the caption…", "Trimming it down…", "Keeping the hook…"],
  stronger_hook: ["Reading the caption…", "Trying sharper openings…", "Rewriting the first line…"],
} as const;

async function generate(refinement?: "shorter" | "stronger_hook") {
  if (!batch.value) return;
  if (!(await save())) return;
  lastRefinement = refinement;
  generating.value = refinement ?? "new";
  captionJob.start([...jobSteps[generating.value]]);
  error.value = null;
  try {
    captionRequest.value = null;
    const r = await api.caption(batch.value.id, refinement);
    captionRequest.value = r.request && { ...r.request, batchId: r.batch.id };
    batch.value = r.batch;
    preflight.value = r.preflight;
    store.upsertBatch(r.batch);
    form.value.caption = r.batch.caption;
    form.value.hashtagText = r.batch.hashtags.join(" ");
    captionReveal.value++;
    captionJob.done("Caption ready");
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
    captionJob.fail("Couldn't write it");
  } finally {
    generating.value = null;
  }
}

watch(
  () => form.value.pageId,
  async (n, o) => {
    if (batch.value && o !== undefined && n !== batch.value.pageId) {
      await save();
      pickedTime.value = "";
      loadSlots();
    }
  },
);

const scheduledIso = computed(() => (pickedTime.value ? new Date(pickedTime.value).toISOString() : null));

async function openConfirm() {
  if (!(await save())) return;
  // Re-check with the chosen time so the dialog shows real blockers.
  if (batch.value) {
    const r = await api.batch(batch.value.id);
    preflight.value = r.preflight;
  }
  confirmOpen.value = true;
}

const dialogEl = ref<HTMLElement | null>(null);
const backdropEl = ref<HTMLElement | null>(null);

/** Shrinks the confirm dialog into the upload ring (top right), genie-style, so it's clear where the upload went. */
async function flyToRing() {
  const dlg = dialogEl.value;
  if (!dlg || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  await nextTick();
  const ring = document.querySelector<HTMLElement>("[data-upload-ring]");
  const from = dlg.getBoundingClientRect();
  const to = ring?.getBoundingClientRect() ?? new DOMRect(window.innerWidth - 64, 12, 48, 48);
  const dx = to.left + to.width / 2 - (from.left + from.width / 2);
  const dy = to.top + to.height / 2 - (from.top + from.height / 2);
  const sx = to.width / from.width;
  const sy = to.height / from.height;
  const fly = dlg.animate(
    [
      { transform: "translate(0, 0) scale(1)", clipPath: "polygon(0 0, 100% 0, 100% 100%, 0 100%)", opacity: 1 },
      {
        offset: 0.35,
        transform: `translate(${dx * 0.12}px, ${dy * 0.08}px) scale(0.78, 0.92)`,
        clipPath: "polygon(4% 0, 100% 0, 100% 100%, 38% 100%)",
        opacity: 1,
      },
      { transform: `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})`, clipPath: "polygon(30% 0, 100% 0, 100% 70%, 70% 100%)", opacity: 0.15 },
    ],
    { duration: 560, easing: "cubic-bezier(0.55, 0, 0.8, 0.35)", fill: "forwards" },
  );
  backdropEl.value?.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 420, easing: "ease-out", fill: "forwards" });
  await fly.finished.catch(() => undefined);
  ring?.animate([{ transform: "scale(1)" }, { transform: "scale(1.16)" }, { transform: "scale(1)" }], { duration: 260, easing: "ease-out" });
}

async function publish() {
  if (!batch.value || publishing.value) return;
  publishing.value = true;
  error.value = null;
  // Runs in the shared store: the upload job (and the ring) appear at once, and a regular video
  // keeps sending in rounds while you move around the app.
  const started = uploads.publish(batch.value, mode.value, mode.value === "schedule" ? (scheduledIso.value ?? undefined) : undefined);
  started.catch(() => undefined); // handled below, after the animation
  await flyToRing();
  confirmOpen.value = false;
  try {
    batch.value = await started;
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    publishing.value = false;
  }
}

// Keep this screen in step with the store's copy while a round updates it.
watch(
  () => store.batches.find((b) => b.id === props.id),
  (b) => {
    if (b && batch.value && b.updatedAt !== batch.value.updatedAt && ["uploading", "published", "scheduled", "failed"].includes(b.status)) batch.value = b;
  },
);
const storageJob = computed(() => {
  const j = uploads.jobFor(props.id);
  return j?.stage === "storage" && j.status === "running" ? j : null;
});

// Replace the video or thumbnail after upload.
const fileBusy = ref<null | "video" | "thumbnail">(null);
const fileProgress = ref(0);
async function replaceFile(kind: "video" | "thumbnail", file: File | undefined) {
  if (!batch.value || !file) return;
  fileBusy.value = kind;
  fileProgress.value = 0;
  error.value = null;
  try {
    const meta = kind === "video" ? await import("../upload").then((m) => m.readVideoMeta(file)) : {};
    const r = await uploadFile(batch.value, kind, file, meta, (p) => (fileProgress.value = p));
    batch.value = r.batch;
    preflight.value = r.preflight;
    store.upsertBatch(r.batch);
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    fileBusy.value = null;
  }
}

const artworkOpen = ref(false);
function thumbSaved(r: { batch: Batch; preflight: Preflight }) {
  batch.value = r.batch;
  preflight.value = r.preflight;
  store.upsertBatch(r.batch);
  uploads.forgetThumb(r.batch.id);
}

const maker = ref<InstanceType<typeof ThumbnailMaker> | null>(null);
const makerOpen = ref(false);
// The media address changes with every save to the movie; the maker only starts over when the video itself does.
const makerSrc = ref<string | null>(null);
watch(
  () => batch.value?.videoPath && `${batch.value.id} ${batch.value.videoPath}`,
  (file) => (makerSrc.value = file ? mediaUrl(batch.value!, "video") : null),
  { immediate: true },
);
const makerSaving = ref(false);
const makerError = ref<string | null>(null);
watch(makerOpen, () => (makerError.value = null));
async function saveMade(jpeg: Blob, source: "frame" | "upload") {
  if (!batch.value) return;
  makerSaving.value = true;
  makerError.value = null;
  try {
    thumbSaved(await api.setMovieThumbnail(batch.value.id, { jpeg: await blobBase64(jpeg), source }));
    makerOpen.value = false;
  } catch (e) {
    makerError.value = e instanceof Error ? e.message : String(e);
  } finally {
    makerSaving.value = false;
  }
}
function chooseThumbImage(e: Event) {
  const input = e.target as HTMLInputElement;
  void maker.value?.openImage(input.files?.[0]);
  input.value = ""; // so the same file can be picked again
}

// The movie arrived but its thumbnail didn't: it is still here to send again.
const failedThumb = computed(() => uploads.failedThumbs[props.id] ?? null);
async function retryThumb() {
  if (!failedThumb.value) return;
  await replaceFile("thumbnail", failedThumb.value);
  if (!error.value) uploads.forgetThumb(props.id);
}

const canEdit = computed(() => !!batch.value && (store.isOwner || batch.value.uploadedBy === store.me?.user.id));
async function remove() {
  if (!batch.value || !confirm(`Delete "${batch.value.title}" and its files? This can't be undone.`)) return;
  try {
    await api.deleteBatch(batch.value.id);
    store.removeBatch(batch.value.id);
    await router.replace("/content");
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  }
}

const charCount = computed(() => form.value.caption.length);
const foldPreview = computed(() => form.value.caption.slice(0, 125));
const pageName = computed(() => store.pages.find((p) => p.id === form.value.pageId)?.name ?? "No Page");
</script>

<template>
  <div v-if="notFound" class="py-16 text-center">
    <h1 class="text-page font-semibold">Movie not found</h1>
    <p class="mt-2 text-body text-fg-2">{{ error }}</p>
    <RouterLink to="/content" class="btn btn-secondary mt-6">Back to Content</RouterLink>
  </div>

  <template v-else-if="batch">
    <nav class="mb-3 text-small text-fg-3" aria-label="Breadcrumb">
      <RouterLink to="/content" class="inline-flex items-center gap-1 hover:text-fg max-md:-ml-1 max-md:h-11 max-md:text-body max-md:text-accent"
        ><Icon name="chevron-left" :size="18" /> Content</RouterLink
      >
    </nav>
    <!-- Phones: the status sits above a title that wraps instead of truncating. -->
    <header class="mb-6 flex flex-wrap items-center gap-3 max-md:mb-4 max-md:gap-x-2 max-md:gap-y-1.5">
      <h1 class="min-w-0 flex-1 truncate text-page font-semibold max-md:order-2 max-md:basis-full max-md:whitespace-normal">{{ batch.title }}</h1>
      <StatusBadge :status="batch.status" />
      <span v-if="batch.uploadedByName" class="text-cap text-fg-3 max-md:order-3 max-md:basis-full">Uploaded by {{ batch.uploadedByName }}</span>
    </header>

    <p v-if="error" role="alert" class="notice notice-bad mb-4">
      {{ error }}
    </p>
    <div v-if="storageJob" class="mb-4 rounded-md bg-raised px-4 py-3 text-small" aria-live="polite">
      <p class="tnum flex justify-between">
        <span>Uploading the files, {{ Math.floor(storageJob.pct ?? 0) }}%</span>
      </p>
      <span class="mt-2 block h-1.5 overflow-hidden rounded-full bg-hover">
        <span
          class="block h-full rounded-full bg-accent transition-[width] duration-500 motion-reduce:transition-none"
          :style="{ width: `${storageJob.pct ?? 0}%` }"
        />
      </span>
    </div>
    <p v-if="batch.status === 'failed' && batch.error" role="alert" class="notice notice-bad mb-4">
      Last attempt failed: {{ batch.error }}
    </p>
    <div v-if="locked" class="mb-4 flex items-center gap-3 rounded-md bg-raised px-4 py-3 text-small">
      <Icon :name="batch.status === 'uploading' ? 'upload' : batch.status === 'scheduled' ? 'clock' : 'check'" class="text-accent" />
      <span class="flex-1">
        <template v-if="batch.status === 'uploading' && batch.format === 'video'">
          Sending to Facebook<template v-if="batch.uploadProgress !== null">, {{ Math.floor(batch.uploadProgress * 100) }}%</template>. You can switch pages;
          keep the tab open. If you close it, reopen the app within 20 minutes to resume.
          <span
            class="mt-2 block h-1.5 overflow-hidden rounded-full bg-hover"
            role="progressbar"
            aria-label="Upload to Facebook"
            :aria-valuenow="Math.round((batch.uploadProgress ?? 0) * 100)"
            aria-valuemin="0"
            aria-valuemax="100"
          >
            <span
              class="block h-full rounded-full bg-accent transition-[width] duration-500 motion-reduce:transition-none"
              :style="{ width: `${(batch.uploadProgress ?? 0) * 100}%` }"
            />
          </span>
        </template>
        <template v-else-if="batch.status === 'uploading'">Uploading the Reel to Facebook.</template>
        <template v-else-if="batch.status === 'scheduled'"
          >Scheduled on Facebook for {{ when(batch.scheduledFor) }}. Change or cancel it in Meta Business Suite.</template
        >
        <template v-else-if="batch.status === 'removed'">Facebook no longer has this video. It was deleted or taken down after posting.</template>
        <template v-else>Sent to Facebook.</template>
        <span v-if="fbStatus || fbChecking" class="mt-1 block text-cap" aria-live="polite">
          <template v-if="!fbStatus">Checking with Facebook…</template>
          <span v-else-if="fbStatus.state === 'ready'" class="result-ok"
            >Facebook has finished processing it{{ batch.status === "published" ? " and it is live" : "" }}.</span
          >
          <template v-else-if="fbStatus.state === 'processing'">
            <span class="text-fg-2"
              >Facebook is still processing the video{{ fbStatus.progress !== null ? `, ${fbStatus.progress}%` : "" }}. Long movies can take an hour or more; it
              appears on the Page when done. Checking every 30 seconds.</span
            >
          </template>
          <span v-else-if="fbStatus.state === 'error' || fbStatus.state === 'missing'" class="text-bad">{{ fbStatus.message }}</span>
          <span v-else class="text-fg-3">{{ fbStatus.message }}</span>
          <span v-if="fbStatus?.message && fbStatus.state === 'ready'" class="mt-0.5 block text-warn">{{ fbStatus.message }}</span>
          <button v-if="fbStatus && !fbChecking" type="button" class="ml-1 font-medium text-accent hover:underline" @click="checkFacebook">Check again</button>
        </span>
      </span>
      <a v-if="batch.fbPermalink" :href="batch.fbPermalink" target="_blank" rel="noopener noreferrer" class="btn btn-ghost"
        >Open <Icon name="arrow-up-right"
      /></a>
    </div>
    <ul v-if="batch.warnings.length" class="notice notice-warn mb-4 space-y-1">
      <li v-for="w in batch.warnings" :key="w">{{ w }}</li>
    </ul>

    <!-- One column below lg, capped at the screen: a long file name truncates instead of widening the page. -->
    <div class="grid grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-[minmax(0,1fr)_320px]">
      <!-- Composer -->
      <form class="min-w-0 space-y-5" @submit.prevent>
        <fieldset :disabled="locked" class="panel min-w-0 space-y-5 p-5">
          <div class="grid gap-4 sm:grid-cols-[minmax(0,1fr)_auto]">
            <div>
              <label for="title" class="label">Title</label>
              <input id="title" v-model="form.title" class="field" maxlength="200" @blur="save" />
              <p class="mt-1 text-cap text-fg-3">Edit freely.</p>
            </div>
            <div>
              <span class="label" id="fmt-l">Post as</span>
              <div
                role="radiogroup"
                aria-labelledby="fmt-l"
                class="flex h-[38px] rounded-md bg-app p-1 ring-1 ring-line-strong max-md:h-12 max-md:rounded-[10px]"
              >
                <button
                  v-for="f in ['reel', 'video'] as const"
                  :key="f"
                  type="button"
                  role="radio"
                  :aria-checked="form.format === f"
                  class="rounded px-3 text-small max-md:flex-1 max-md:rounded-lg max-md:text-body"
                  :class="form.format === f ? 'bg-raised font-medium text-fg' : 'text-fg-2 hover:text-fg'"
                  @click="
                    form.format = f;
                    save();
                  "
                >
                  {{ f === "reel" ? "Reel" : "Video" }}
                </button>
              </div>
            </div>
          </div>

          <div>
            <label for="page" class="label">Facebook Page</label>
            <select id="page" v-model="form.pageId" class="field">
              <option :value="null" disabled>Choose a Page</option>
              <option v-for="p in store.pages" :key="p.id" :value="p.id">{{ p.name }}</option>
            </select>
            <p v-if="!store.pages.length" class="mt-1 text-cap text-warn">
              No Page connected. <RouterLink to="/settings" class="underline">Connect one in Settings</RouterLink> to publish.
            </p>
          </div>

          <div>
            <label for="desc" class="label">Your description</label>
            <textarea
              id="desc"
              v-model="form.description"
              class="field min-h-[96px] resize-y"
              placeholder="What happens, who's in it, the mood. A few plain sentences are enough."
              maxlength="5000"
              @blur="save"
            />
            <AiKeyNotice v-if="!aiReady" to="write captions with AI" class="mt-2" />
            <div v-else class="mt-2 flex flex-wrap items-center gap-2">
              <button type="button" class="btn btn-primary" :disabled="!!generating" @click="generate()">
                <Icon name="sparkles" />
                {{ batch.caption ? "Generate again" : "Generate caption" }}
              </button>
              <span class="text-cap text-fg-3">
                Uses your Facebook system instruction ·
                <RouterLink to="/settings" class="text-fg-2 underline hover:text-fg">Edit</RouterLink>
              </span>
            </div>
          </div>
        </fieldset>

        <fieldset :disabled="locked" class="panel min-w-0 space-y-4 p-5">
          <div class="flex flex-wrap items-center gap-2">
            <label for="caption" class="label mb-0 flex-1">Caption</label>
            <CaptionTools :target="captionEl" :disabled="!!generating || locked" />
            <template v-if="aiReady">
            <span class="mx-1 h-5 w-px bg-line-strong" aria-hidden="true" />
            <button type="button" class="btn btn-ghost" :disabled="!batch.caption || !!generating" @click="generate('shorter')">Shorter</button>
            <button type="button" class="btn btn-ghost" :disabled="!batch.caption || !!generating" @click="generate('stronger_hook')">Stronger hook</button>
            </template>
          </div>
          <!-- While the AI writes, ghost lines fill the box; the new caption fades in from a slight blur. -->
          <div v-if="generating" class="field min-h-[200px] space-y-3 py-4" aria-hidden="true">
            <span
              v-for="(w, i) in ['w-[94%]', 'w-[86%]', 'w-[60%]', '', 'w-[90%]', 'w-[72%]', 'w-[40%]']"
              :key="i"
              :class="w ? ['ai-ghost', w] : 'block h-1'"
            />
          </div>
          <textarea
            v-else
            id="caption"
            ref="captionEl"
            :key="captionReveal"
            v-model="form.caption"
            class="field min-h-[200px] resize-y leading-relaxed"
            :class="{ 'ai-reveal': captionReveal > 0 }"
            maxlength="10000"
            @blur="save"
          />
          <p v-if="!generating && styledInHook(form.caption)" class="-mt-2 text-cap text-warn">
            Styled letters in the first 125 characters aren't found by Facebook search. Keep names and search words plain there.
          </p>
          <AiStatus
            v-if="captionJob.state"
            class="-mt-2"
            :state="captionJob.state"
            :steps="captionJob.steps"
            :label="captionJob.label"
            :started-at="captionJob.startedAt"
            @retry="generate(lastRefinement)"
          />
          <p v-else class="tnum -mt-2 text-cap text-fg-3">
            {{ charCount }} characters
            <template v-if="batch.captionProvider"> · draft {{ batch.captionDraft }} by {{ batch.captionProvider }}</template>
          </p>
          <CaptionRating v-if="captionRequest?.batchId === batch.id && !generating" :request="captionRequest" class="-mt-2" />

          <div>
            <label for="tags" class="label">Hashtags</label>
            <input id="tags" v-model="form.hashtagText" class="field font-mono text-small" placeholder="#AIFilm #FantasyShort" @blur="save" />
            <p v-if="badTags.length" class="mt-1 text-cap text-bad">Hashtags can't contain spaces or punctuation: {{ badTags.join(", ") }}</p>
          </div>
          <AiLabelSwitch v-model="aiLabel" what="video" :disabled="locked" />

          <div v-if="batch.checks.length">
            <p class="label">Checks</p>
            <ul class="space-y-1.5">
              <li v-for="c in batch.checks" :key="c.label" class="flex items-start gap-2 text-small">
                <Icon :name="c.passed ? 'check' : 'alert'" class="mt-0.5" :class="c.passed ? 'text-ok' : 'text-warn'" />
                <span
                  ><span class="font-medium">{{ c.label }}.</span> <span class="text-fg-2">{{ c.note }}</span></span
                >
              </li>
            </ul>
            <p class="mt-2 text-cap text-fg-3">The AI's self-review. Read the caption yourself before posting.</p>
          </div>
        </fieldset>
      </form>

      <!-- Side column -->
      <aside class="min-w-0 space-y-5">
        <section class="panel p-4" aria-labelledby="files-h">
          <h2 id="files-h" class="mb-3 text-section font-semibold">Files</h2>
          <video
            v-if="batch.videoPath"
            :key="batch.videoPath"
            :src="mediaUrl(batch, 'video')"
            :poster="batch.thumbPath ? mediaUrl(batch, 'thumbnail') : undefined"
            controls
            preload="metadata"
            class="mx-auto max-h-[360px] w-full rounded-md bg-black object-contain"
          />
          <!-- Facebook has the only copy: it plays from there, in the video's own shape. -->
          <template v-else-if="playsFromFacebook">
            <div class="relative mx-auto overflow-hidden rounded-md bg-black" :style="{ aspectRatio: facebookRatio, width: `min(100%, ${Math.round(480 * facebookRatio)}px)` }">
              <img v-if="batch.thumbPath" :src="mediaUrl(batch, 'thumbnail')" alt="" class="absolute inset-0 size-full object-cover" />
              <VideoPlayer
                :key="batch.fbVideoId!"
                :page-id="batch.pageId!"
                :video-id="batch.fbVideoId!"
                :label="batch.title || 'the video'"
                :length-sec="batch.durationSec"
                current
              />
            </div>
            <p class="mt-2 text-cap text-fg-3">Plays from Facebook. The stored copy was deleted on {{ when(batch.videoRemovedAt) }}.</p>
          </template>
          <div v-else-if="batch.videoRemovedAt" class="rounded-md bg-raised px-3 py-3 text-small">
            <p v-if="!goneFromFacebook" class="text-fg">The video is on Facebook.</p>
            <p class="mt-0.5 text-cap text-fg-3">Its stored copy was deleted on {{ when(batch.videoRemovedAt) }} to save storage.</p>
            <a v-if="batch.fbPermalink" :href="batch.fbPermalink" target="_blank" rel="noopener noreferrer" class="btn btn-secondary mt-2.5 h-8 text-small">
              View on Facebook <Icon name="arrow-up-right" />
            </a>
          </div>
          <ul class="mt-3 space-y-1.5 text-small">
            <li class="flex items-center gap-2">
              <Icon name="film" class="text-fg-3" />
              <span class="min-w-0 flex-1 truncate font-mono text-cap">{{ batch.videoName ?? "no video" }}</span>
              <span v-if="batch.videoRemovedAt" class="sr-only">(on Facebook; stored copy deleted)</span>
              <span class="tnum text-cap text-fg-3">{{ duration(batch.durationSec) }} · {{ bytes(batch.videoBytes) }}</span>
            </li>
            <li class="flex items-center gap-2">
              <Icon name="image" class="text-fg-3" />
              <span class="min-w-0 flex-1 truncate font-mono text-cap">{{ batch.thumbName ?? "no thumbnail" }}</span>
              <span v-if="batch.width" class="tnum text-cap text-fg-3">{{ batch.width }}×{{ batch.height }}</span>
            </li>
          </ul>
          <div v-if="canEdit && !locked" class="mt-3 flex flex-wrap gap-1.5">
            <label class="btn btn-secondary h-8 cursor-pointer text-small" :class="{ 'pointer-events-none opacity-60': fileBusy }">
              <Icon name="film" /> {{ batch.videoPath ? "Replace video" : "Upload video" }}
              <input type="file" accept="video/mp4,.mp4" class="sr-only" @change="replaceFile('video', ($event.target as HTMLInputElement).files?.[0])" />
            </label>
          </div>
          <div v-if="failedThumb && canEdit && !locked" role="alert" class="mt-3 text-small">
            <p class="result-bad">The movie uploaded, but its thumbnail didn't.</p>
            <button type="button" class="btn btn-secondary mt-2 h-8 text-small" :disabled="!!fileBusy" @click="retryThumb">{{ fileBusy === "thumbnail" ? "Sending…" : "Try again" }}</button>
          </div>
          <div v-if="canEdit && !locked" class="mt-3">
            <p class="label mb-1.5">{{ batch.thumbPath ? "Change thumbnail" : "Add a thumbnail" }}</p>
            <div class="grid grid-cols-3 gap-1.5">
              <label
                class="btn btn-secondary h-8 cursor-pointer justify-center px-2 text-small whitespace-nowrap focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-accent"
                :class="{ 'pointer-events-none opacity-60': fileBusy }"
                title="Upload an image"
              >
                <Icon name="upload" /> Upload
                <input type="file" accept="image/jpeg,image/png,image/webp" class="sr-only" aria-label="Upload an image" :disabled="!!fileBusy" @change="chooseThumbImage" />
              </label>
              <button
                type="button"
                class="btn btn-secondary h-8 justify-center px-2 text-small whitespace-nowrap"
                aria-haspopup="dialog"
                aria-label="Take a frame from the movie"
                title="Take a frame from the movie"
                :disabled="!!fileBusy || !batch.videoPath"
                @click="maker?.openFrame()"
              >
                <Icon name="film" /> Frame
              </button>
              <button
                type="button"
                class="btn h-8 justify-center px-2 text-small whitespace-nowrap"
                :class="batch.thumbPath ? 'btn-secondary' : 'btn-primary'"
                aria-haspopup="dialog"
                aria-label="Generate AI artwork"
                title="Generate AI artwork"
                :disabled="!!fileBusy"
                @click="artworkOpen = true"
              >
                <Icon name="sparkles" /> AI art
              </button>
            </div>
          </div>
          <p v-if="fileBusy" class="tnum mt-2 text-cap text-fg-2" aria-live="polite">Uploading {{ fileBusy }}… {{ Math.round(fileProgress) }}%</p>
          <ul v-if="batch.issues.length" class="mt-3 space-y-1 text-cap">
            <li v-for="i in batch.issues" :key="i.message" :class="i.level === 'error' ? 'text-bad' : 'text-warn'">{{ i.message }}</li>
          </ul>
        </section>

        <section v-if="!locked && store.isOwner" class="panel p-4" aria-labelledby="sched-h">
          <h2 id="sched-h" class="text-section font-semibold">When to post</h2>
          <div role="radiogroup" aria-label="When to post" class="mt-3 grid grid-cols-2 gap-1 rounded-md bg-raised p-1">
            <button
              v-for="m in ['schedule', 'now'] as const"
              :key="m"
              type="button"
              role="radio"
              :aria-checked="mode === m"
              class="h-8 rounded text-small font-medium max-md:h-10 max-md:text-body"
              :class="mode === m ? 'bg-accent-soft text-fg' : 'text-fg-3 hover:text-fg-2'"
              @click="mode = m"
            >
              {{ m === "schedule" ? "Schedule" : "Post now" }}
            </button>
          </div>

          <p v-if="mode === 'now'" class="mt-3 text-cap text-fg-3">Goes to Facebook as soon as you confirm.</p>
          <template v-else>
            <p v-if="zoneMismatch" class="notice notice-warn mt-3">
              Suggestions use UTC, not your time zone.
              <button type="button" class="font-medium underline" :disabled="zoneSaving" @click="useBrowserZone">Use {{ browserZone }}</button>
            </p>
            <p class="mt-3 mb-1.5 text-cap text-fg-3">
              {{ slots?.basis === "history" ? `Best times from ${slots.postCount} past posts` : "Suggested times (general defaults)" }}
            </p>
            <div v-if="slots?.slots.length" class="space-y-1.5">
              <button
                v-for="s in slots.slots"
                :key="s.at"
                type="button"
                class="w-full rounded-md border px-3 py-1.5 text-left"
                :class="pickedTime === toLocalInput(s.at) ? 'border-accent bg-accent-soft' : 'border-line-strong hover:bg-hover'"
                :aria-pressed="pickedTime === toLocalInput(s.at)"
                @click="pickedTime = toLocalInput(s.at)"
              >
                <span class="tnum block text-small font-medium">{{ when(s.at) }}</span>
                <span v-if="s.basis === 'history'" class="block text-cap text-fg-3">{{ s.reason }}</span>
              </button>
            </div>
            <label for="when" class="label mt-3">Or pick a time</label>
            <input id="when" v-model="pickedTime" type="datetime-local" class="field tnum" />
          </template>
        </section>

        <p v-if="!store.isOwner && !locked" class="rounded-md bg-raised px-3 py-2 text-small text-fg-2">
          When the caption is ready, save it. The Page owner reviews it and schedules the post.
        </p>
        <button v-if="canEdit && !locked" type="button" class="btn btn-ghost h-8 text-small text-bad" @click="remove">Delete this movie</button>
      </aside>
    </div>

    <StatusBar v-if="!locked" above="nothing">
      <span class="flex-1 max-md:basis-full" aria-live="polite">
        <template v-if="saving">Saving…</template>
        <template v-else-if="dirty">Unsaved changes</template>
        <template v-else-if="savedAt">Draft saved</template>
      </span>
      <button type="button" class="btn btn-secondary max-md:flex-1" :disabled="saving || !dirty" @click="save">Save draft</button>
      <button
        v-if="store.isOwner"
        type="button"
        class="btn btn-primary max-md:flex-[1.4]"
        :disabled="publishing || !!generating || !form.caption.trim()"
        @click="openConfirm"
      >
        <Icon :name="mode === 'now' ? 'upload' : 'calendar'" /> {{ mode === "now" ? "Review and post" : "Review and schedule" }}
      </button>
    </StatusBar>

    <!-- Confirmation: publishing is never automatic -->
    <!-- Phones: a bottom sheet with a grab handle; larger screens keep the centred dialog. -->
    <div
      v-if="confirmOpen"
      class="fixed inset-0 z-40 grid place-items-center p-4 max-md:place-items-end max-md:p-0"
      @click.self="!publishing && (confirmOpen = false)"
    >
      <div ref="backdropEl" class="pointer-events-none absolute inset-0 bg-black/60" aria-hidden="true"></div>
      <div
        ref="dialogEl"
        role="dialog"
        aria-modal="true"
        aria-labelledby="confirm-h"
        class="panel relative max-h-[92dvh] w-full max-w-[520px] overflow-y-auto bg-raised p-5 shadow-2xl max-md:max-w-none max-md:rounded-b-none max-md:rounded-t-[20px] max-md:pt-3 max-md:pb-[max(1.25rem,env(safe-area-inset-bottom))]"
        @keydown.esc="confirmOpen = false"
      >
        <span class="mx-auto mb-3 block h-[5px] w-9 rounded-full bg-line-strong md:hidden" aria-hidden="true" />
        <h2 id="confirm-h" class="text-section font-semibold">Post to {{ pageName }}?</h2>
        <dl class="mt-4 grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-small">
          <dt class="text-fg-3">Movie</dt>
          <dd>{{ form.title }}</dd>
          <dt class="text-fg-3">Format</dt>
          <dd>{{ form.format === "reel" ? "Reel" : "Video" }} · {{ duration(batch.durationSec) }}</dd>
          <dt class="text-fg-3">When</dt>
          <dd>
            <template v-if="mode === 'now'">Now</template>
            <template v-else-if="pickedTime">{{ when(scheduledIso) }}</template>
            <span v-else class="text-bad">Pick a time first</span>
          </dd>
          <dt class="text-fg-3">Caption</dt>
          <dd class="text-fg-2">
            {{ foldPreview }}<template v-if="form.caption.length > 125">… <span class="text-fg-3">(See more)</span></template>
          </dd>
        </dl>
        <ul v-if="preflight.errors.length" class="notice notice-bad mt-4 space-y-1">
          <li v-for="e in preflight.errors" :key="e">{{ e }}</li>
        </ul>
        <ul v-if="preflight.warnings.length" class="notice notice-warn mt-3 space-y-1">
          <li v-for="w in preflight.warnings" :key="w">{{ w }}</li>
        </ul>
        <p class="mt-4 text-cap text-fg-3">
          Posts are public. The server sends the video and thumbnail to Facebook; keep this tab open until it finishes (up to a few minutes).
        </p>
        <div class="mt-5 flex justify-end gap-2 max-md:flex-col-reverse">
          <button type="button" class="btn btn-ghost" @click="confirmOpen = false">Cancel</button>
          <button
            type="button"
            class="btn btn-primary"
            :disabled="
              publishing || (mode === 'schedule' && !pickedTime) || preflight.errors.some((e) => !e.startsWith('Schedule') && !e.includes('scheduled'))
            "
            @click="publish"
          >
            {{ publishing ? "Uploading to Facebook…" : mode === "now" ? "Publish now" : "Schedule post" }}
          </button>
        </div>
      </div>
    </div>
    <MovieThumbnailDrawer :batch="batch" :open="artworkOpen" @close="artworkOpen = false" @saved="thumbSaved" />
    <ThumbnailMaker
      ref="maker"
      v-model:open="makerOpen"
      :key="batch.id"
      :video-src="makerSrc"
      :video-size="{ width: batch.width, height: batch.height }"
      :format="batch.format"
      :title="batch.title"
      :saving="makerSaving"
      :error="makerError"
      @use="saveMade"
    />
  </template>

  <MovieSkeleton v-else-if="skeleton" />
</template>

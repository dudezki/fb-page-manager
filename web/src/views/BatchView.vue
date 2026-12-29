<script setup lang="ts">
import AiLabelSwitch from "../components/AiLabelSwitch.vue";
import CaptionRating from "../components/CaptionRating.vue";
import CaptionTools from "../components/CaptionTools.vue";
import WordsAi from "../components/WordsAi.vue";
import { styledInHook } from "../lib/fancyText";
import { computed, nextTick, onUnmounted, ref, watch } from "vue";
import { RouterLink, useRouter } from "vue-router";
import { api, mediaUrl, type Batch, type FacebookStatus, type Preflight, type Slots } from "../api";
import Icon from "../components/Icon.vue";
import StatusBar from "../components/StatusBar.vue";
import { rewriteDiff } from "../lib/wordDiff";
import { useMovieWords } from "../composables/useMovieWords";
import MovieSkeleton from "../components/skeletons/MovieSkeleton.vue";
import { useSkeleton } from "../composables/useSkeleton";
import MovieThumbnailDrawer from "../components/MovieThumbnailDrawer.vue";
import ThumbnailMaker from "../components/ThumbnailMaker.vue";
import { blobBase64 } from "../lib/cropImage";
import PostedMovie from "../components/PostedMovie.vue";
import PostedMovieSkeleton from "../components/skeletons/PostedMovieSkeleton.vue";
import StatusBadge from "../components/StatusBadge.vue";
import { bytes, duration, toLocalInput, when, whenShort } from "../format";
import { useAppStore } from "../stores/app";
import { useUploadsStore } from "../stores/uploads";
import ChipsField from "../components/ChipsField.vue";
import InstagramCopyStatus from "../components/InstagramCopyStatus.vue";
import PostToInstagramDrawer from "../components/PostToInstagramDrawer.vue";
import InstagramIcon from "../components/InstagramIcon.vue";
import PostTo from "../components/PostTo.vue";
import WordsPlatforms from "../components/WordsPlatforms.vue";
import YouTubeIcon from "../components/YouTubeIcon.vue";
import YouTubeNotice from "../components/YouTubeNotice.vue";
import { useInstagramCopy } from "../composables/useInstagramCopy";
import { useYouTubeCopy } from "../composables/useYouTubeCopy";
import { captionProblem } from "../lib/instagramApi";
import { cleanHashtag, TITLE_MAX, visibilityName } from "../lib/youtubeApi";
import { useAiReady } from "../lib/aiReady";
import { uploadFile } from "../upload";
import { isAway, onBack } from "../lib/attention";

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
  if (fbStatus.value?.state === "processing") fbTimer = setTimeout(() => !isAway() && void checkFacebook(), 30_000);
}
const stopOnBack = onBack(() => fbStatus.value?.state === "processing" && void checkFacebook());
watch(() => [batch.value?.id, batch.value?.status, batch.value?.fbVideoId], checkFacebook);
onUnmounted(() => {
  clearTimeout(fbTimer);
  stopOnBack();
});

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
/** Facebook has it, or is being sent it: shown read-only (PostedMovie). */
const isLocked = (b: Batch | null | undefined) => !!b && ["uploading", "scheduled", "published", "removed"].includes(b.status);
const locked = computed(() => isLocked(batch.value));
/** The list may already know the movie is posted, so the skeleton takes that shape. */
const known = computed(() => store.batches.find((b) => b.id === props.id));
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

// A key that replays the reveal when a new caption lands.
const captionReveal = ref(0);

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

// The Page's YouTube twin: this movie can go there too, once Facebook has it.
const youtube = useYouTubeCopy(
  () => (store.isOwner && store.me?.app.youtube && batch.value && !locked.value ? form.value.pageId : null),
  () => ({
    id: batch.value?.id ?? "",
    failed: batch.value?.status === "failed",
    title: form.value.title,
    text: [form.value.caption.trim(), hashtags.value.join(" ")].filter(Boolean).join("\n\n"),
    savedFor: batch.value?.pageId ?? null,
    readable: !!(form.value.caption.trim() || batch.value?.description.trim()),
    settled: !!(batch.value?.caption.trim() || batch.value?.description.trim()),
  }),
);
const { ask: youtubeAsk, problem: youtubeProblem, twin: youtubeTwin } = youtube;

// A Reel an AI app sent to Instagram alone (Figma 108). It has a section of its own, and no second one is offered meanwhile.
const reelPanel = ref<InstanceType<typeof InstagramCopyStatus> | null>(null);
const reel = computed(() => (reelPanel.value?.copy?.alone ? reelPanel.value.copy : null));
const changingReel = ref(false);
/** What stops with the video: nothing once it is up, or when it can't be stopped any more. */
const reelToStop = computed(() => (reel.value?.canStop ? `the Reel set for Instagram${reel.value.publishAt ? ` on ${whenShort(reel.value.publishAt)}` : ""}` : null));
const asReel = computed(() => ({
  title: form.value.title,
  text: [form.value.caption.trim(), hashtags.value.join(" ")].filter(Boolean).join("\n\n"),
  about: ["Reel", batch.value?.durationSec != null ? duration(batch.value.durationSec) : "", "Instagram only"].filter(Boolean).join(" · "),
  thumbnail: batch.value?.thumbPath ? mediaUrl(batch.value, "thumbnail") : null,
}));

// The Page's Instagram account: this movie can go there too, as a Reel, once Facebook has it (Figma 95 B).
const instagram = useInstagramCopy(
  () => (store.isOwner && store.me?.app.instagram && batch.value && !locked.value && (!reel.value || reel.value.canSend) ? (store.pages.find((p) => p.id === form.value.pageId)?.instagram ?? null) : null),
  () => ({
    id: batch.value?.id ?? "",
    failed: batch.value?.status === "failed",
    title: form.value.title,
    text: [form.value.caption.trim(), hashtags.value.join(" ")].filter(Boolean).join("\n\n"),
    readable: !!(form.value.caption.trim() || batch.value?.description.trim()),
    savedFor: batch.value?.pageId ?? null,
    durationSec: batch.value?.durationSec ?? null,
    videoBytes: batch.value?.videoBytes ?? null,
    hasThumbnail: !!batch.value?.thumbPath,
  }),
  () => form.value.pageId,
);
const { ask: instagramAsk, problem: instagramProblem } = instagram;
// One set of words for every place the movie goes (Figma 107). A place is named at a field only where the words don't fit it.
const TITLE_LIMIT = 200;
const HASHTAGS_LIMIT = 12;
const youtubeOn = computed(() => youtube.on.value && !!youtubeTwin.value && !youtubeTwin.value.needsReconnect);
/** YouTube and Instagram take the movie's own words, unless they were given their own. */
const youtubeFollows = computed(() => youtubeOn.value && !youtube.words.own.value);
const instagramFollows = computed(() => instagram.active.value && !instagram.ownWords.value);
const titleLength = computed(() => [...form.value.title.trim()].length);
const titleLimit = computed(() => (youtubeFollows.value ? TITLE_MAX : TITLE_LIMIT));
// The words by AI, in one go (Figma 107): caption, hashtags, checks and titles, and YouTube's tags while it takes these words.
const movieWords = useMovieWords({
  id: () => batch.value?.id ?? null,
  current: () => ({ caption: form.value.caption, hashtags: hashtags.value }),
  tags: () => youtubeFollows.value,
  before: save,
  took(r) {
    batch.value = r.batch;
    preflight.value = r.preflight;
    store.upsertBatch(r.batch);
    form.value.caption = r.batch.caption;
    form.value.hashtagText = r.batch.hashtags.join(" ");
    captionReveal.value++;
    if (r.youtube) youtube.words.take(r.youtube);
  },
});
const writing = computed(() => movieWords.state.value === "writing");
/** A rewrite that waits for Keep or Undo. */
const nextWords = computed(() => movieWords.next.value);
/** Who wrote the words that are there, for the AI line. Older captions only kept who. */
const wordsMade = computed(() => batch.value?.wordsAi ?? (batch.value?.captionGeneratedAt && batch.value.captionProvider ? { by: batch.value.captionProvider } : null));
/** Titles AI wrote, to swap in for every place. The one swapped out takes the other's place, for this visit. */
const titleChoices = ref<string[]>([]);
watch(
  () => `${batch.value?.id}\n${batch.value?.wordsAi?.titles.join("\n") ?? ""}`,
  () => (titleChoices.value = [...(batch.value?.wordsAi?.titles ?? [])]),
  { immediate: true },
);
const otherTitles = computed(() => (titleChoices.value.length ? titleChoices.value : youtubeFollows.value ? youtube.words.titles.value : []).filter((t) => t !== form.value.title.trim()));
function useTitle(t: string) {
  const was = form.value.title.trim();
  if (titleChoices.value.length) titleChoices.value = titleChoices.value.map((x) => (x === t ? was : x)).filter(Boolean);
  else youtube.words.swapTitle(t, was);
  form.value.title = t;
  void save();
}
const captionForYouTube = computed(() => youtubeFollows.value && youtube.words.tooLong.value.description);
const captionForInstagram = computed(() => (instagramFollows.value ? captionProblem([form.value.caption.trim(), hashtags.value.join(" ")].filter(Boolean).join("\n\n")) : null));
const hashtagList = computed({
  get: () => hashtags.value,
  set: (list: string[]) => {
    form.value.hashtagText = list.join(" ");
    void save();
  },
});
/** YouTube gets a title of its own: the one AI wrote for it when there is one, else this one to shorten there. */
async function shortenForYouTube() {
  youtube.words.setOwn(true);
  await nextTick();
  document.querySelector<HTMLElement>("[data-youtube-title]")?.focus();
}
/** Every place the video goes, for the dialog's title and button. */
const places = computed(() => {
  const all = ["Facebook", youtubeAsk.value && "YouTube", instagramAsk.value && "Instagram"].filter((p): p is string => !!p);
  return all.length > 1 ? `${all.slice(0, -1).join(", ")} and ${all.at(-1)}` : all[0]!;
});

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
  const started = uploads.publish(batch.value, mode.value, mode.value === "schedule" ? (scheduledIso.value ?? undefined) : undefined, youtubeAsk.value, instagramAsk.value);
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
function chooseVideo(e: Event) {
  const input = e.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = ""; // so the same file can be picked again
  if (file && reelToStop.value && !confirm(`Replace the video? This stops ${reelToStop.value}.`)) return;
  void replaceFile("video", file);
}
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
    if (kind === "video") void reelPanel.value?.load();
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
  if (!batch.value || !confirm(`Delete "${batch.value.title}" and its files? ${reelToStop.value ? `This also stops ${reelToStop.value}, and` : "This"} can't be undone.`)) return;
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
    <PostedMovie v-if="locked" :batch="batch" :status="fbStatus" :checking="fbChecking" :error="error" @check="checkFacebook" />
    <template v-else>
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
    <ul v-if="batch.warnings.length" class="notice notice-warn mb-4 space-y-1">
      <li v-for="w in batch.warnings" :key="w">{{ w }}</li>
    </ul>

    <!-- One column below lg, capped at the screen: a long file name truncates instead of widening the page. -->
    <div class="grid grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-[minmax(0,1fr)_320px]" :class="{ 'lg:grid-rows-[auto_1fr] lg:gap-y-5': reelPanel?.visible }">
      <!-- First on phones; the top of the side column otherwise. -->
      <InstagramCopyStatus
        v-if="store.isOwner && store.me?.app.instagram"
        ref="reelPanel"
        only
        class="min-w-0 lg:col-start-2 lg:row-start-1"
        :batch-id="batch.id"
        :batch-status="batch.status"
        :page-id="batch.pageId"
        :title="batch.title"
        @change="changingReel = true"
      />
      <!-- Composer -->
      <form class="min-w-0 space-y-5 lg:col-start-1 lg:row-start-1" :class="{ 'lg:row-span-2': reelPanel?.visible }" @submit.prevent>
        <fieldset class="panel min-w-0 space-y-5 p-5">
          <div class="grid gap-4 sm:grid-cols-[minmax(0,1fr)_auto]">
            <div class="min-w-0">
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
            <label for="desc" class="label">Your description</label>
            <textarea
              id="desc"
              v-model="form.description"
              class="field min-h-[96px] resize-y"
              placeholder="What happens, who's in it, the mood. A few plain sentences are enough."
              maxlength="5000"
              @blur="save"
            />
            <p class="mt-2 text-cap text-fg-3">
              AI writes the words from this, with your Facebook system instruction ·
              <RouterLink to="/settings" class="text-fg-2 underline hover:text-fg">Edit</RouterLink>
            </p>
          </div>
        </fieldset>

        <fieldset class="panel min-w-0 space-y-4 p-5" aria-labelledby="words-h">
          <div>
            <h2 id="words-h" class="text-section font-semibold">Words</h2>
            <p v-if="youtubeOn || instagram.active.value" class="text-cap text-fg-3">Written once for every place it is posted</p>
          </div>
          <PostTo v-if="store.isOwner && form.pageId" :youtube="youtube" :instagram="instagram" :page-id="form.pageId" />
          <WordsAi
            :words="movieWords"
            :movie="batch.id"
            :ready="aiReady"
            :described="!!form.description.trim()"
            :captioned="!!form.caption.trim()"
            :made="wordsMade"
            :tags="youtubeFollows"
            :prompt="store.isOwner"
          />

          <div class="min-w-0">
            <div class="mb-1.5 flex items-baseline justify-between gap-3">
              <label for="title" class="label mb-0">Title</label>
              <span class="tnum text-cap" :class="titleLength > titleLimit ? 'text-bad' : 'text-fg-3'">{{ titleLength }} / {{ titleLimit }}</span>
            </div>
            <input id="title" v-model="form.title" class="field" :class="{ '[border-color:var(--color-bad)]': titleLength > titleLimit }" :maxlength="TITLE_LIMIT" :aria-describedby="titleLength > titleLimit ? 'title-fit' : undefined" @blur="save" />
            <p v-if="youtubeFollows && titleLength > TITLE_MAX" id="title-fit" class="mt-1.5 flex min-w-0 flex-wrap items-center gap-x-2 text-cap">
              <YouTubeIcon :width="14" /><span class="text-bad">Too long for YouTube</span>
              <button type="button" class="ml-auto font-medium text-accent hover:underline max-md:min-h-[44px]" @click="shortenForYouTube">Shorten for YouTube</button>
            </p>
            <div v-if="otherTitles.length" class="mt-1.5 grid grid-cols-[minmax(0,1fr)] gap-1">
              <p id="title-or" class="text-cap text-fg-3">Or use</p>
              <button v-for="t in otherTitles" :key="t" type="button" class="min-h-7 rounded-md bg-hover px-2 py-1 text-left text-small wrap-anywhere hover:text-accent max-md:min-h-[44px]" aria-describedby="title-or" @click="useTitle(t)">{{ t }}</button>
            </div>
          </div>

          <div class="flex flex-wrap items-center gap-2">
            <label for="caption" class="label mb-0 flex-1">Caption</label>
            <CaptionTools :target="captionEl" :disabled="writing || !!nextWords" />
          </div>
          <!-- While the AI writes, ghost lines fill the box; the new caption fades in from a slight blur. -->
          <div v-if="writing" class="field min-h-[200px] space-y-3 py-4" aria-hidden="true">
            <span
              v-for="(w, i) in ['w-[94%]', 'w-[86%]', 'w-[60%]', '', 'w-[90%]', 'w-[72%]', 'w-[40%]']"
              :key="i"
              :class="w ? ['ai-ghost', w] : 'block h-1'"
            />
          </div>
          <!-- A rewrite shows what changed before it takes the caption's place. -->
          <p v-else-if="nextWords" class="field ai-reveal min-h-[200px] leading-relaxed whitespace-pre-wrap wrap-anywhere [border-color:var(--color-accent)]" tabindex="0" role="region" aria-label="New caption, with changes marked">
            <template v-for="(r, i) in rewriteDiff(form.caption, nextWords.caption)" :key="i"><del v-if="r.removed" class="text-fg-3">{{ r.text }}</del><ins v-else-if="r.added" class="text-accent no-underline">{{ r.text }}</ins><template v-else>{{ r.text }}</template></template>
          </p>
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
          <p v-if="!writing && !nextWords && styledInHook(form.caption)" class="-mt-2 text-cap text-warn">
            Styled letters in the first 125 characters aren't found by Facebook search. Keep names and search words plain there.
          </p>
          <p class="tnum -mt-2 text-cap text-fg-3">
            {{ nextWords ? nextWords.caption.length : charCount }} characters
            <template v-if="batch.captionProvider"> · draft {{ batch.captionDraft }} by {{ batch.captionProvider }}</template>
          </p>
          <CaptionRating v-if="movieWords.request.value?.batchId === batch.id && !writing" :request="movieWords.request.value" class="-mt-2" />
          <p v-if="captionForYouTube" class="-mt-2 flex min-w-0 flex-wrap items-center gap-x-2 text-cap">
            <YouTubeIcon :width="14" /><span class="text-bad">Too long for YouTube</span>
            <button type="button" class="ml-auto font-medium text-accent hover:underline max-md:min-h-[44px]" @click="youtube.words.setOwn(true)">Own words</button>
          </p>
          <p v-if="captionForInstagram" class="-mt-2 flex min-w-0 flex-wrap items-center gap-x-2 text-cap">
            <InstagramIcon :size="13" /><span class="min-w-0 text-bad">{{ captionForInstagram }}</span>
            <button type="button" class="ml-auto font-medium text-accent hover:underline max-md:min-h-[44px]" @click="instagram.setOwn(true)">Own words</button>
          </p>

          <div v-if="nextWords">
            <p class="label">Hashtags</p>
            <p class="field ai-reveal wrap-anywhere [border-color:var(--color-accent)]" tabindex="0" role="region" aria-label="New hashtags">{{ nextWords.hashtags.join(" ") || "None" }}</p>
          </div>
          <div v-else>
            <ChipsField
              v-model="hashtagList"
              label="Hashtags"
              noun="hashtag"
              :hint="youtubeFollows ? 'Added under the caption everywhere. YouTube shows up to three.' : youtubeOn || instagram.active.value ? 'Added under the caption.' : undefined"
              :clean="cleanHashtag"
              :split="/[\s,]+/"
              :max="HASHTAGS_LIMIT"
              :disabled="writing"
            />
            <p v-if="badTags.length" class="mt-1 text-cap text-bad">Hashtags can't contain spaces or punctuation: {{ badTags.join(", ") }}</p>
          </div>
          <AiLabelSwitch v-model="aiLabel" what="video" />
          <WordsPlatforms v-if="store.isOwner && form.pageId" :youtube="youtube" :instagram="instagram" :writing="writing && youtubeFollows" />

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
      <aside class="min-w-0 space-y-5 lg:col-start-2" :class="reelPanel?.visible ? 'lg:row-start-2' : 'lg:row-start-1'">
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
          <ul class="mt-3 space-y-1.5 text-small">
            <li class="flex items-center gap-2">
              <Icon name="film" class="text-fg-3" />
              <span class="min-w-0 flex-1 truncate font-mono text-cap">{{ batch.videoName ?? "no video" }}</span>
              <span class="tnum text-cap text-fg-3">{{ duration(batch.durationSec) }} · {{ bytes(batch.videoBytes) }}</span>
            </li>
            <li class="flex items-center gap-2">
              <Icon name="image" class="text-fg-3" />
              <span class="min-w-0 flex-1 truncate font-mono text-cap">{{ batch.thumbName ?? "no thumbnail" }}</span>
              <span v-if="batch.width" class="tnum text-cap text-fg-3">{{ batch.width }}×{{ batch.height }}</span>
            </li>
          </ul>
          <div v-if="canEdit" class="mt-3 flex flex-wrap gap-1.5">
            <label class="btn btn-secondary h-8 cursor-pointer text-small" :class="{ 'pointer-events-none opacity-60': fileBusy }">
              <Icon name="film" /> {{ batch.videoPath ? "Replace video" : "Upload video" }}
              <input type="file" accept="video/mp4,.mp4" class="sr-only" @change="chooseVideo" />
            </label>
          </div>
          <div v-if="failedThumb && canEdit" role="alert" class="mt-3 text-small">
            <p class="result-bad">The movie uploaded, but its thumbnail didn't.</p>
            <button type="button" class="btn btn-secondary mt-2 h-8 text-small" :disabled="!!fileBusy" @click="retryThumb">{{ fileBusy === "thumbnail" ? "Sending…" : "Try again" }}</button>
          </div>
          <div v-if="canEdit" class="mt-3">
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

        <section v-if="store.isOwner" class="panel p-4" aria-labelledby="sched-h">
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


        <p v-if="!store.isOwner" class="rounded-md bg-raised px-3 py-2 text-small text-fg-2">
          When the caption is ready, save it. The Page owner reviews it and schedules the post.
        </p>
        <button v-if="canEdit" type="button" class="btn btn-ghost h-8 text-small text-bad" @click="remove">Delete this movie</button>
      </aside>
    </div>

    <PostToInstagramDrawer v-if="reel" only change :open="changingReel" :video="{ pageId: reel.pageId, movieId: batch.id }" :info="asReel" @close="changingReel = false" @changed="reelPanel?.load()" />

    <StatusBar above="nothing">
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
        :disabled="publishing || writing || !!nextWords || !form.caption.trim()"
        @click="openConfirm"
      >
        <Icon :name="mode === 'now' ? 'upload' : 'calendar'" /> {{ mode === "now" ? "Review and post" : "Review and schedule" }}
      </button>
    </StatusBar>
    </template>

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
        <h2 id="confirm-h" class="text-section font-semibold">Post to {{ pageName }}{{ youtubeAsk && instagramAsk ? ", YouTube and Instagram" : youtubeAsk ? " and YouTube" : instagramAsk ? " and Instagram" : "" }}?</h2>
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
          <template v-if="youtubeAsk && youtubeTwin">
            <dt class="text-fg-3">YouTube</dt>
            <dd class="min-w-0 break-words">
              {{ youtubeTwin.title }} ·
              {{ mode === "now" ? visibilityName(youtubeAsk.visibility) : youtubeAsk.visibility === "public" ? "private until the same time, then public" : `${visibilityName(youtubeAsk.visibility)}, uploaded right after you schedule` }}
              <span class="block text-fg-2">{{ youtubeAsk.title }}</span>
              <span v-if="youtubeAsk.description" class="block max-h-48 overflow-y-auto whitespace-pre-line text-fg-3">{{ youtubeAsk.description }}</span>
              <span v-if="youtubeAsk.tags.length" class="block text-fg-3">Tags: {{ youtubeAsk.tags.join(", ") }}</span>
              <span class="block text-cap text-fg-3">{{ youtubeAsk.madeForKids ? "Made for kids" : "Not made for kids" }} · {{ youtubeAsk.syntheticMedia ? "Realistic AI content" : "No realistic AI content" }}</span>
              <span v-if="mode === 'schedule' && youtubeAsk.visibility === 'public'" class="block text-cap text-fg-3">To change or cancel it later, use YouTube Studio as well.</span>
            </dd>
          </template>
          <template v-if="instagramAsk && instagram.account.value">
            <dt class="text-fg-3">Instagram</dt>
            <dd class="min-w-0 break-words">
              @{{ instagram.account.value.username }} · as a Reel ·
              {{ mode === "now" ? "once Facebook has accepted the video" : pickedTime ? `${when(scheduledIso)}, posted by Page Manager within about 5 minutes` : "at the same time" }}
              <span class="block max-h-48 overflow-y-auto whitespace-pre-line text-fg-3">{{ instagramAsk.caption || "No caption" }}</span>
              <span class="block text-cap text-fg-3">{{ instagramAsk.aiGenerated ? "AI label on" : "No AI label" }} · {{ instagram.cover.value }}</span>
            </dd>
          </template>
        </dl>
        <ul v-if="preflight.errors.length" class="notice notice-bad mt-4 space-y-1">
          <li v-for="e in preflight.errors" :key="e">{{ e }}</li>
        </ul>
        <ul v-if="preflight.warnings.length" class="notice notice-warn mt-3 space-y-1">
          <li v-for="w in preflight.warnings" :key="w">{{ w }}</li>
        </ul>
        <p v-if="youtubeProblem" role="alert" class="notice notice-warn mt-3">{{ youtubeProblem }}</p>
        <p v-if="instagramProblem" role="alert" class="notice notice-warn mt-3">{{ instagramProblem }}</p>
        <p class="mt-4 text-cap text-fg-3">
          {{ youtubeAsk ? "Facebook posts" : "Posts" }} are public. The server sends the video and thumbnail to Facebook; keep this tab open until it finishes (up to a few minutes).{{ youtubeAsk ? " YouTube gets the same video and thumbnail afterwards, by itself." : "" }}
        </p>
        <p v-if="instagramAsk" class="mt-2 text-cap text-fg-3">
          The Instagram caption and cover can't be changed after posting, and changing the Facebook post later doesn't change Instagram.{{ mode === "schedule" ? " The original file is kept until Instagram has it. Cancelling the Facebook post doesn't cancel Instagram; stop it on the movie's page." : "" }}
        </p>
        <YouTubeNotice v-if="youtubeAsk" class="mt-3" />
        <div class="mt-5 flex justify-end gap-2 max-md:flex-col-reverse">
          <button type="button" class="btn btn-ghost" @click="confirmOpen = false">Cancel</button>
          <button
            type="button"
            class="btn btn-primary"
            :disabled="
              publishing || !!youtubeProblem || !!instagramProblem || (mode === 'schedule' && !pickedTime) || preflight.errors.some((e) => !e.startsWith('Schedule') && !e.includes('scheduled'))
            "
            @click="publish"
          >
            {{ publishing ? "Uploading to Facebook…" : instagramAsk ? (mode === "now" ? `Post to ${places}` : `Schedule for ${places}`) : youtubeAsk ? (mode === "now" ? "Upload to Facebook and YouTube" : "Schedule and upload to YouTube") : mode === "now" ? "Publish now" : "Schedule post" }}
          </button>
        </div>
      </div>
    </div>
    <MovieThumbnailDrawer :batch="batch" :open="artworkOpen" :video-src="makerSrc" @close="artworkOpen = false" @saved="thumbSaved" />
    <ThumbnailMaker
      ref="maker"
      v-model:open="makerOpen"
      :key="batch.id"
      :video-src="makerSrc"
      :video-size="{ width: batch.width, height: batch.height }"
      :format="batch.format"
      :title="batch.title"
      :page="store.pages.find((p) => p.id === form.pageId)"
      :saving="makerSaving"
      :error="makerError"
      @use="saveMade"
    />
  </template>

  <PostedMovieSkeleton v-else-if="skeleton && isLocked(known)" :title="known!.title" :reel="known!.format === 'reel'" />
  <MovieSkeleton v-else-if="skeleton" />
</template>

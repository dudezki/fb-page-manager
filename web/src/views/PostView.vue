<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { onBeforeRouteLeave, onBeforeRouteUpdate, useRoute, useRouter } from "vue-router";
import { type AiRequestRef, aiImageUrl, api, MAX_PHOTOS, STUDIO_LIMITS, type AiImage, type Character, type DraftPatch, type PhotoPost, type PhotoStyle, type PostedMeta } from "../api";
import CaptionRating from "../components/CaptionRating.vue";
import AiStatus from "../components/AiStatus.vue";
import Icon from "../components/Icon.vue";
import PostSkeleton from "../components/skeletons/PostSkeleton.vue";
import { useSkeleton } from "../composables/useSkeleton";
import ModelPicker from "../components/ModelPicker.vue";
import ImagePeek from "../components/ImagePeek.vue";
import PostedDetails from "../components/PostedDetails.vue";
import ReferencePhotos from "../components/ReferencePhotos.vue";
import PresetPicker from "../components/PresetPicker.vue";
import type { CustomOutfit } from "../lib/wardrobeApi";
import ScheduleDrawer from "../components/ScheduleDrawer.vue";
import AiLabelSwitch from "../components/AiLabelSwitch.vue";
import { useReorder } from "../composables/useReorder";
import { assetsApi, type Asset } from "../lib/assetsApi";
import CaptionTools from "../components/CaptionTools.vue";
import NewPostMenu from "../components/NewPostMenu.vue";
import TextPostBox from "../components/TextPostBox.vue";
import { styledInHook } from "../lib/fancyText";
import { postHashtags } from "../lib/hashtags";
import StarRating from "../components/StarRating.vue";
import { useAiJob } from "../composables/useAiJob";
import { fileToJpegBase64, type Aspect } from "../lib/cropImage";
import { referencePlan, type ReferenceIds, type ReferenceKind } from "../lib/referencePhotos";
import { formatCost, modelById, useImageModelChoice } from "../lib/imageModels";
import { useStopGeneration } from "../lib/stopGeneration";
import { useAppStore } from "../stores/app";
import AiKeyNotice from "../components/AiKeyNotice.vue";
import { useAiReady } from "../lib/aiReady";
import { ago, when } from "../format";

/**
 * One photo post. While it's a draft, everything here (prompt, character, chosen image, caption, hashtags…)
 * saves as you work, so leaving and coming back finds it as it was. Generate the image from a prompt (with a
 * character, whose reference set keeps the same person) or upload one, have AI write the caption in the
 * character's voice, then post it now or schedule it. Nothing reaches Facebook until Post or Schedule is pressed.
 */
const props = defineProps<{ id: string }>();
const store = useAppStore();
const router = useRouter();
const route = useRoute();
const error = ref<string | null>(null);

const post = ref<PhotoPost | null>(null);
/** For a posted or scheduled post: the exact Facebook text and who made it. */
const posted = ref<PostedMeta | null>(null);
/** Facebook says the post was deleted or taken down: its links go. */
const gone = ref(false);
const loading = ref(true);
const skeleton = useSkeleton(loading);
/** On Facebook, live or scheduled: shown read-only. */
const isLocked = computed(() => !!post.value && post.value.status !== "draft");
const isScheduled = computed(() => post.value?.status === "scheduled");
/** The Page this post belongs to (not necessarily the one picked in the sidebar). */
const aiReady = useAiReady("text", () => post.value?.pageId);
const page = computed(() => (post.value ? (store.pages.find((p) => p.id === post.value!.pageId) ?? null) : null));

// ---- Fields ------------------------------------------------------------------------------
const characters = ref<Character[]>([]);
const characterId = ref<string | null>(null);
/** A text post (concept 77) has no photo half; "Add a photo" turns it into a photo post and keeps the text. */
const kind = ref<"photo" | "text">("photo");
const isText = computed(() => kind.value === "text");
const character = computed(() => characters.value.find((c) => c.id === characterId.value) ?? null);
const images = ref<AiImage[]>([]);
/** The post's photos, in order (Figma 34 B). The first is the cover; one photo posts as before. */
const chosenIds = ref<string[]>([]);
const photos = computed(() => chosenIds.value.map((id) => images.value.find((i) => i.id === id)).filter((i): i is AiImage => !!i));
const chosen = computed(() => photos.value[0] ?? null);
/** A new image replaces a single photo (pick-the-best flow); with several, it waits in the strip to be added. */
function offer(id: string) {
  if (chosenIds.value.length <= 1) chosenIds.value = [id];
}
function togglePhoto(id: string) {
  if (chosenIds.value.includes(id)) chosenIds.value = chosenIds.value.filter((x) => x !== id);
  else if (chosenIds.value.length < MAX_PHOTOS) chosenIds.value = [...chosenIds.value, id];
}
const reorder = useReorder({
  name: "photo",
  count: () => chosenIds.value.length,
  move: (from, to) => {
    const list = [...chosenIds.value];
    const [id] = list.splice(from, 1);
    list.splice(to, 0, id!);
    chosenIds.value = list;
  },
});
const { listEl: photoList, rowEls: photoRows, drag: photoDrag } = reorder;
const mode = ref<"generate" | "upload" | "assets">("generate");
const prompt = ref("");
const style = ref<PhotoStyle>("phone");
const shot = ref<string | null>(null);
const mood = ref<string | null>(null);
const outfit = ref<string | null>(null);
const outfitColour = ref<string | null>(null);
const outfitCustom = ref<CustomOutfit | null>(null);
const outfitOccasion = ref<string | null>(null);
const hair = ref<string | null>(null);
const hairColour = ref<string | null>(null);
const hairBangs = ref<string | null>(null);
const place = ref<string | null>(null);
const environment = ref<string | null>(null);
const STYLE_LABELS: Record<PhotoStyle, string> = { phone: "Phone photo", editorial: "Editorial", as_written: "As written" };
const aspect = ref<Aspect>("4:5");
const { imageModel, defaultModel, currentModel } = useImageModelChoice();
const notes = ref("");
const caption = ref("");
const tagsText = ref("");
const aiLabel = ref(false);
const captionEl = ref<HTMLTextAreaElement | null>(null);

// ---- Load and auto-save ------------------------------------------------------------------
/** What the draft holds right now, as the server stores it. */
const snapshot = computed<DraftPatch>(() => ({
  kind: kind.value,
  characterId: characterId.value,
  imageId: chosenIds.value[0] ?? null,
  imageIds: chosenIds.value,
  prompt: prompt.value,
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
  model: imageModel.value || null,
  aspect: aspect.value,
  notes: notes.value,
  caption: caption.value,
  tagsText: tagsText.value,
  aiLabel: aiLabel.value,
}));
let lastSaved = "";
let hydrating = false;
const saveState = ref<"saved" | "saving" | "unsaved" | "failed">("saved");
let saveTimer: ReturnType<typeof setTimeout> | undefined;
let saving: Promise<void> | null = null;

function fill(p: PhotoPost) {
  hydrating = true;
  post.value = p;
  kind.value = p.kind;
  characterId.value = p.characterId;
  chosenIds.value = p.imageIds.length ? [...p.imageIds] : p.imageId ? [p.imageId] : [];
  prompt.value = p.prompt;
  style.value = p.style;
  shot.value = p.shot;
  mood.value = p.mood;
  outfit.value = p.outfit;
  outfitColour.value = p.outfitColour;
  outfitCustom.value = p.outfitCustom;
  outfitOccasion.value = p.outfitOccasion;
  hair.value = p.hair;
  hairColour.value = p.hairColour;
  hairBangs.value = p.hairBangs;
  place.value = p.place;
  environment.value = p.environment;
  aspect.value = p.aspect;
  if (p.model) imageModel.value = p.model;
  notes.value = p.notes;
  caption.value = p.caption;
  tagsText.value = p.tagsText;
  aiLabel.value = p.aiLabel;
  void nextTick(() => {
    lastSaved = JSON.stringify(snapshot.value);
    hydrating = false;
    saveState.value = "saved";
  });
}

async function load(id: string) {
  loading.value = true;
  error.value = null;
  clearTimeout(saveTimer);
  try {
    const r = await api.photoPost(id);
    images.value = r.images;
    posted.value = r.posted;
    gone.value = false;
    characters.value = (await api.characters(r.post.pageId)).characters;
    fill(r.post);
  } catch (e) {
    post.value = null;
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    loading.value = false;
  }
}
onMounted(() => load(props.id));

/** Sends the current fields if they changed since the last save. Safe to call any time. */
async function save(): Promise<void> {
  clearTimeout(saveTimer);
  if (!post.value || isLocked.value || hydrating) return;
  if (saving) await saving;
  const body = JSON.stringify(snapshot.value);
  if (body === lastSaved) {
    saveState.value = "saved";
    return;
  }
  saveState.value = "saving";
  saving = api
    .saveDraft(post.value.id, snapshot.value)
    .then((r) => {
      lastSaved = body;
      post.value = r.post;
      saveState.value = JSON.stringify(snapshot.value) === lastSaved ? "saved" : "unsaved";
      if (saveState.value === "unsaved") saveTimer = setTimeout(save, 800);
    })
    .catch(() => {
      saveState.value = "failed";
    })
    .finally(() => {
      saving = null;
    });
  await saving;
}
watch(snapshot, () => {
  if (hydrating || !post.value || isLocked.value) return;
  saveState.value = "unsaved";
  clearTimeout(saveTimer);
  saveTimer = setTimeout(save, 800);
});

// Leaving saves first: another page in the app, another post, or closing the tab.
onBeforeRouteLeave(() => save());
onBeforeRouteUpdate(async (to) => {
  await save();
  await load(String(to.params.id));
});
function onUnload() {
  if (!post.value || isLocked.value || JSON.stringify(snapshot.value) === lastSaved) return;
  void fetch(`/api/photo-posts/${encodeURIComponent(post.value.id)}`, {
    method: "PATCH",
    credentials: "same-origin",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(snapshot.value),
    keepalive: true,
  });
}
onMounted(() => window.addEventListener("pagehide", onUnload));
onBeforeUnmount(() => {
  window.removeEventListener("pagehide", onUnload);
  clearTimeout(saveTimer);
});
// Picking another Page in the sidebar means leaving this one's post.
watch(
  () => store.selectedPage?.id,
  (id, before) => {
    if (before && id && post.value && id !== post.value.pageId) void router.push({ name: "batches", query: { type: "photos" } });
  },
);

async function clearAll() {
  if (!post.value) return;
  const n = images.value.length;
  if (!confirm(`Clear this draft? The description, caption and hashtags are emptied${n ? ` and its ${n} image${n > 1 ? "s are" : " is"} deleted` : ""}. This can't be undone.`)) return;
  clearTimeout(saveTimer);
  try {
    const r = await api.clearDraft(post.value.id);
    images.value = [];
    genJob.clear();
    captionJob.clear();
    fill(r.post);
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  }
}

const saveLabel = computed(() =>
  saveState.value === "saving" || saveState.value === "unsaved"
    ? "Saving…"
    : saveState.value === "failed"
      ? null
      : post.value
        ? `Saved ${ago(post.value.updatedAt)}`
        : "",
);

// ---- Image -------------------------------------------------------------------------------
const gen = useStopGeneration();
const genJob = useAiJob();
const generating = ref(false);

// ---- Your own clothes and background photo: sent after the character's images -------------
const refPhotos = computed<ReferenceIds>(() => ({ clothes: post.value?.clothesId ?? null, background: post.value?.backgroundId ?? null }));
const keepRefs = (r: PhotoPost) => {
  if (post.value?.id === r.id) post.value = { ...post.value, clothesId: r.clothesId, backgroundId: r.backgroundId };
};
async function saveRef(kind: ReferenceKind, jpeg: string) {
  keepRefs((await api.setPostReference(post.value!.id, kind, jpeg)).post);
  clearPick(kind);
}
const removeRef = async (kind: ReferenceKind) => keepRefs((await api.removePostReference(post.value!.id, kind)).post);
const dropRef = (kind: ReferenceKind) => void removeRef(kind).catch((e) => (error.value = e instanceof Error ? e.message : String(e)));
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
const noSet = computed(() =>
  character.value && !character.value.setIds.length ? `${character.value.name} has no reference set yet, so only the written look is used.` : null,
);

async function generate() {
  const p = post.value;
  if (!p || generating.value || (!shot.value && prompt.value.trim().length < 3)) return;
  generating.value = true;
  error.value = null;
  const c = character.value;
  const refs = refPlan.value.total;
  genJob.start([
    refs
      ? `Painting ${c ? `${c.name} ` : ""}with ${currentModel.value.label} and ${refs} reference${refs > 1 ? "s" : ""}…`
      : `Painting with ${currentModel.value.label}…`,
  ]);
  try {
    const { image } = await api.generatePostImage(
      p.id,
      { characterId: c?.id ?? null, prompt: prompt.value.trim(), style: style.value, shot: shot.value, mood: mood.value, outfit: outfit.value, outfitColour: outfitColour.value, outfitCustom: outfitCustom.value, outfitOccasion: outfitOccasion.value, hair: hair.value, hairColour: hairColour.value, hairBangs: hairBangs.value, place: place.value, environment: environment.value, model: imageModel.value, aspect: aspect.value },
      gen.begin(),
    );
    images.value = [image, ...images.value];
    offer(image.id);
    genJob.done(chosenIds.value.includes(image.id) ? "New image chosen" : "New image ready · add it from Images");
  } catch (e) {
    if (gen.handled(e)) genJob.fail(e instanceof Error ? e.message : "Stopped");
    else genJob.fail(e instanceof Error ? e.message : String(e));
  } finally {
    generating.value = false;
  }
}

const fileInput = ref<HTMLInputElement | null>(null);
const uploading = ref(false);
const dragging = ref(false);
async function upload(file: File | undefined) {
  const p = post.value;
  if (!p || !file) return;
  uploading.value = true;
  error.value = null;
  try {
    const { image } = await api.uploadPostImage(p.id, await fileToJpegBase64(file));
    images.value = [image, ...images.value];
    offer(image.id);
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    uploading.value = false;
    if (fileInput.value) fileInput.value.value = "";
  }
}

// ---- Assets tab: library images copied into this draft, after its photos ----
const library = ref<Asset[] | null>(null);
const libraryPicks = ref<string[]>([]);
const libraryBusy = ref(false);
const libraryError = ref<string | null>(null);
const room = computed(() => MAX_PHOTOS - chosenIds.value.length);
async function loadLibrary() {
  const p = post.value;
  if (!p) return;
  libraryPicks.value = [];
  libraryError.value = null;
  library.value = null;
  try {
    library.value = (await assetsApi.list(p.pageId, { filter: "all" })).assets;
  } catch (e) {
    libraryError.value = e instanceof Error ? e.message : String(e);
  }
}
function pickLibrary(id: string) {
  if (libraryPicks.value.includes(id)) libraryPicks.value = libraryPicks.value.filter((x) => x !== id);
  else if (libraryPicks.value.length < room.value) libraryPicks.value = [...libraryPicks.value, id];
}
async function addFromLibrary() {
  const p = post.value;
  if (!p || !libraryPicks.value.length) return;
  libraryBusy.value = true;
  libraryError.value = null;
  try {
    await save(); // the server appends after the order it has
    const r = await api.addAssetsToPost(p.id, libraryPicks.value);
    images.value = r.images;
    chosenIds.value = [...r.post.imageIds];
    lastSaved = JSON.stringify(snapshot.value);
    libraryPicks.value = [];
  } catch (e) {
    libraryError.value = e instanceof Error ? e.message : String(e);
  } finally {
    libraryBusy.value = false;
  }
}

watch(mode, (m) => {
  if (m === "assets") void loadLibrary();
});

async function removeDraft(img: AiImage) {
  if (!confirm("Delete this image? It can't be brought back.")) return;
  try {
    await api.deleteAiImage(img.id);
    images.value = images.value.filter((i) => i.id !== img.id);
    chosenIds.value = chosenIds.value.filter((id) => id !== img.id);
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  }
}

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

const usage = (i: AiImage) =>
  i.source === "upload" ? "Uploaded" : [modelById(i.model ?? "")?.label ?? i.model, i.refsUsed ? `${i.refsUsed} refs` : "", formatCost(i.costUsd)].filter(Boolean).join(" · ");
const ASPECT_CLASS: Record<Aspect, string> = { "16:9": "aspect-video", "9:16": "aspect-[9/16]", "1:1": "aspect-square", "4:5": "aspect-[4/5]" };

// ---- Caption -----------------------------------------------------------------------------
const captionJob = useAiJob();
/** The request behind the caption just written on this post, to rate it. */
const captionRequest = ref<(AiRequestRef & { postId: string }) | null>(null);
let captionCtl: AbortController | null = null;

async function writeCaption(refinement?: "shorter" | "stronger_hook") {
  const p = post.value;
  if (!p) return;
  captionCtl?.abort();
  captionCtl = new AbortController();
  captionJob.start(refinement ? ["Rewriting the caption…"] : ["Reading the photo description…", character.value ? `Writing in ${character.value.name}'s voice…` : "Writing the caption…"]);
  try {
    const r = await api.postCaption(
      p.pageId,
      {
        characterId: character.value?.id ?? null,
        scene: (chosen.value?.source === "ai" ? prompt.value || chosen.value.prompt : prompt.value).trim().slice(0, STUDIO_LIMITS.prompt),
        notes: notes.value.trim() || undefined,
        refinement,
        current: refinement ? caption.value : undefined,
      },
      captionCtl.signal,
    );
    captionRequest.value = r.request && { ...r.request, postId: p.id };
    caption.value = r.caption;
    tagsText.value = r.hashtags.join(" ");
    captionJob.done(`Written by ${r.provider}`);
  } catch (e) {
    captionJob.fail(captionCtl?.signal.aborted ? "Stopped · caption unchanged" : e instanceof Error ? e.message : String(e));
  } finally {
    captionCtl = null;
  }
}

const hashtags = computed(() => postHashtags(tagsText.value, aiLabel.value));

// ---- Post --------------------------------------------------------------------------------
const posting = ref(false);
/** An AI change to a text post waiting for Keep or Undo: nothing goes out until it's answered. */
const textReviewing = ref(false);
const ready = computed(() =>
  isText.value
    ? [{ label: "Post", ok: !!caption.value.trim() }]
    : [
        { label: "Image", ok: photos.value.length > 0 },
        { label: "Caption", ok: !!caption.value.trim() },
      ],
);
const canPost = computed(() => ready.value.every((r) => r.ok) && !posting.value && !generating.value && !textReviewing.value && !!page.value?.connected && !isLocked.value);

async function publish() {
  const p = post.value;
  if (!p || !canPost.value) return;
  posting.value = true;
  error.value = null;
  try {
    await save(); // the server posts what's saved
    if (saveState.value === "failed") throw new Error("Couldn't save the draft, so it wasn't posted. Try again.");
    const r = await api.publishPost(p.id, hashtags.value);
    fill(r.post);
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    posting.value = false;
  }
}

const scheduleOpen = ref(false);
/** Started from a day on the calendar or in a week plan: Schedule opens on that time while it is still ahead. */
const plannedAt = computed(() => {
  const at = typeof route.query.at === "string" ? route.query.at : post.value?.plannedFor;
  return at && Date.parse(at) > Date.now() ? at : null;
});
/** Hands the post to Facebook to publish later. Throws the reason, which the drawer shows. */
async function schedule(scheduledFor: string) {
  const p = post.value;
  if (!p || !canPost.value) return;
  await save(); // the server schedules what's saved
  if (saveState.value === "failed") throw new Error("Couldn't save the draft, so it wasn't scheduled. Try again.");
  const r = await api.schedulePost(p.id, hashtags.value, scheduledFor);
  error.value = null;
  posted.value = null;
  fill(r.post);
  posted.value = (await api.photoPost(p.id).catch(() => null))?.posted ?? null;
}

const cancelling = ref(false);
async function cancelSchedule() {
  const p = post.value;
  if (!p || cancelling.value) return;
  cancelling.value = true;
  error.value = null;
  try {
    const r = await api.cancelSchedule(p.id);
    posted.value = null;
    fill(r.post);
  } catch (e) {
    await load(p.id); // it may have gone live in the meantime
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    cancelling.value = false;
  }
}
/** Its time has passed, but Facebook hasn't said it is live. */
const overdue = computed(() => isScheduled.value && Date.parse(post.value!.scheduledFor ?? "") < Date.now());

/** A posted or scheduled post is titled by its caption's first line. */
const postedTitle = computed(() => {
  const first = (post.value?.caption ?? "").trim().split("\n")[0]!.trim();
  return first.length > 90 ? `${first.slice(0, 90).replace(/\s+\S*$/, "")}…` : first || "Photo post";
});
const postedWhen = computed(() =>
  post.value?.postedAt ? new Date(post.value.postedAt).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "",
);

/** Roughly how Facebook lays out 2–5+ photos in the feed; it shows up to 5 and puts "+N" on the last. */
const layout = computed(() => {
  const n = photos.value.length;
  if (n === 2) return { shown: 2, grid: "grid-cols-2", cell: () => "" };
  if (n === 3) return { shown: 3, grid: "grid-cols-2 grid-rows-2", cell: (i: number) => (i === 0 ? "row-span-2" : "") };
  if (n === 4) return { shown: 4, grid: "grid-cols-3 grid-rows-[2fr_1fr]", cell: (i: number) => (i === 0 ? "col-span-3" : "") };
  return { shown: 5, grid: "grid-cols-6 grid-rows-2", cell: (i: number) => (i < 2 ? "col-span-3" : "col-span-2") };
});

const preview = computed(() => {
  const text = caption.value.trim();
  const short = text.length > 140 ? `${text.slice(0, 140).replace(/\s+\S*$/, "")}…` : text;
  return { text: short, more: text.length > 140 };
});
</script>

<template>
  <header class="mb-3.5 border-b border-line pb-3">
    <RouterLink :to="{ name: 'batches', query: { type: 'photos' } }" class="-ml-1 mb-1 inline-flex h-8 items-center gap-1 text-small text-fg-2 hover:text-fg max-md:h-11"
      ><Icon name="chevron-left" :size="16" /> Content</RouterLink
    >
    <div class="flex flex-wrap items-end gap-x-6 gap-y-3">
      <div class="min-w-[200px] flex-1">
        <h1 class="text-page font-semibold" :class="{ 'line-clamp-2 break-words': isLocked }">{{ isLocked ? postedTitle : isText ? "Text post" : "Draft" }}</h1>
        <p v-if="isScheduled && post" class="mt-1 text-small text-fg-2">
          Scheduled on Facebook for <span class="tnum font-medium text-fg">{{ when(post.scheduledFor) }}</span><template v-if="page"> · {{ page.name }}</template>
          <span v-if="overdue" class="block text-warn">That time has passed and Facebook hasn't confirmed it is live. Open this post again in a few minutes.</span>
        </p>
        <p v-else-if="isLocked && post" class="mt-1 text-small text-fg-2">
          Posted {{ postedWhen }}<template v-if="posted?.byName"> by {{ posted.byName }}</template><template v-if="page"> · {{ page.name }}</template>
        </p>
        <p v-if="post && !isLocked" class="mt-1 h-5 text-cap text-fg-3" aria-live="polite">
          <template v-if="saveState === 'failed'">
            <span class="text-bad">Couldn't save.</span>
            <button type="button" class="ml-1 text-bad underline underline-offset-2 hover:text-fg" @click="save">Try again</button>
          </template>
          <template v-else>{{ saveLabel }}</template>
        </p>
      </div>
      <div v-if="isLocked && post" class="flex flex-wrap items-center gap-3">
        <a v-if="post.permalink && !gone" :href="post.permalink" target="_blank" rel="noopener" class="btn btn-secondary max-md:hidden">View on Facebook <Icon name="arrow-up-right" /></a>
        <NewPostMenu class="btn btn-ghost">New post</NewPostMenu>
        <button v-if="isScheduled" class="btn btn-secondary" :disabled="cancelling" @click="cancelSchedule">{{ cancelling ? "Cancelling…" : "Cancel schedule and edit" }}</button>
      </div>
      <div v-else-if="post" class="flex flex-col items-end gap-1.5">
        <div class="flex flex-wrap items-center gap-2">
          <button class="btn btn-ghost" :disabled="generating || posting" @click="clearAll">Clear draft</button>
          <button v-if="isText" class="btn btn-ghost" :disabled="posting" @click="kind = 'photo'"><Icon name="image" /> Add a photo</button>
          <NewPostMenu class="btn btn-ghost" :disabled="posting">New post</NewPostMenu>
          <button class="btn btn-secondary max-md:hidden" :disabled="!canPost" @click="scheduleOpen = true">Schedule post</button>
          <button class="btn btn-primary max-md:hidden" :disabled="!canPost" @click="publish">{{ posting ? "Posting…" : `Post to ${page?.name ?? "Page"}` }}</button>
        </div>
        <!-- Below the row, so the ticks never push a button out of line. -->
        <ul class="flex gap-3 text-cap max-md:hidden" aria-label="Ready to post">
          <li v-for="c in ready" :key="c.label" class="flex items-center gap-1" :class="c.ok ? 'text-fg-2' : 'text-fg-3'">
            <Icon v-if="c.ok" name="check" :size="13" class="text-ok" />
            <span v-else class="mx-[3.5px] size-1.5 rounded-full bg-line-strong" aria-hidden="true" />
            {{ c.label }}
          </li>
        </ul>
      </div>
    </div>
  </header>

  <PostSkeleton v-if="skeleton" />
  <p v-else-if="post && !page" class="text-small text-fg-3">This post's Page is no longer connected.</p>
  <p v-else-if="page && !page.connected && !isLocked" role="alert" class="notice notice-warn mb-4">
    {{ page.name }} has no token, so it can't be posted to. Connect it in Settings.
  </p>
  <p v-if="error" role="alert" class="notice notice-bad mb-4">{{ error }}</p>

  <template v-if="!skeleton && page && post && isLocked">
    <PostedDetails :post="post" :page="page" :images="images" :character="character" :posted="posted" @rate="rate" @gone="gone = true" />
    <template v-if="post.permalink && !gone">
      <div class="h-20 md:hidden" aria-hidden="true" />
      <div class="fixed inset-x-0 bottom-0 z-30 border-t border-line bg-sidebar/95 px-4 pt-3 pb-[calc(12px+env(safe-area-inset-bottom))] backdrop-blur md:hidden">
        <a :href="post.permalink" target="_blank" rel="noopener" class="btn btn-secondary min-h-11 w-full justify-center">View on Facebook <Icon name="arrow-up-right" /></a>
      </div>
    </template>
  </template>
  <div v-else-if="!skeleton && page" class="grid gap-x-8 gap-y-6 lg:grid-cols-[minmax(0,1fr)_320px]">
    <ImagePeek>
    <div class="flex min-w-0 flex-col gap-4">
      <!-- Image -->
      <template v-if="!isText">
      <section aria-labelledby="image-h" class="flex flex-col gap-3">
        <div class="flex items-center justify-between gap-3">
          <h2 id="image-h" class="flex-1 text-section font-semibold">Image</h2>
          <AiStatus
            v-if="mode === 'generate' && genJob.state.value"
            :state="genJob.state.value"
            :steps="genJob.steps.value"
            :label="genJob.label.value"
            :started-at="genJob.startedAt.value"
            @retry="generate"
          />
          <div class="flex rounded-md bg-raised p-0.5" role="radiogroup" aria-label="Image source">
            <button
              v-for="m in ['generate', 'upload', 'assets'] as const"
              :key="m"
              type="button"
              role="radio"
              :aria-checked="mode === m"
              class="h-7 rounded px-3 text-small font-medium capitalize max-md:h-10"
              :class="mode === m ? 'bg-hover text-fg' : 'text-fg-2 hover:text-fg'"
              @click="mode = m"
            >
              {{ m }}
            </button>
          </div>
        </div>

        <template v-if="mode === 'generate'">
          <ModelPicker
            :page-id="post?.pageId"
            v-model="imageModel"
            v-model:default="defaultModel"
            v-model:aspect="aspect"
            kind="photo"
            :needs-references="!!character?.setIds.length || !!refPhotos.clothes || !!refPhotos.background"
            :disabled="generating"
            :generate-label="`${images.length ? 'Generate another' : 'Generate'} with ${currentModel.label}`"
            :generating="generating"
            :can-generate="!generating && !!currentModel.id && (!!shot || prompt.trim().length >= 3)"
            @generate="generate"
            @stop="gen.stop()"
          />
          <PresetPicker :page-id="post?.pageId ?? null" v-model:shot="shot" v-model:mood="mood" v-model:outfit="outfit" v-model:colour="outfitColour" v-model:custom="outfitCustom" v-model:occasion="outfitOccasion" v-model:hair="hair" v-model:hair-colour="hairColour" v-model:hair-bangs="hairBangs" :person="character?.name" :photos-skipped="!!character?.setIds.length && !!currentModel.id && !currentModel.references" v-model:place="place" v-model:environment="environment" :disabled="generating" />
          <label class="block">
            <span class="label">{{ shot ? "Add details" : "Describe the photo" }}<span v-if="shot" class="font-normal text-fg-3"> (optional)</span></span>
            <textarea
              v-model="prompt"
              class="field min-h-[60px] resize-y"
              :maxlength="STUDIO_LIMITS.prompt"
              placeholder="Morning coffee at a window table in Lisbon, laughing at something off camera"
            />
          </label>

          <!-- Who and what goes with the prompt: one row, wrapping on narrow screens -->
          <div class="flex flex-wrap items-start gap-x-10 gap-y-3">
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
              <RouterLink :to="{ name: 'characters' }" class="flex h-9 items-center gap-1.5 rounded-full border border-dashed border-line px-3 text-small font-medium text-fg-2 hover:text-fg max-md:h-11">
                {{ characters.length ? "Manage characters" : "Create a character" }}
              </RouterLink>
            </div>
          </div>

          <ReferencePhotos :photos="refPhotos" :disabled="generating" :save="saveRef" :remove="removeRef" />

          <div class="flex min-w-0 flex-col gap-2">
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
          </div>
          <p v-if="refPlan.warning" role="status" class="notice notice-warn">{{ refPlan.warning }}</p>
          <p v-else-if="refPlan.line" class="text-cap text-fg-3">{{ refPlan.line }}</p>
          <p v-else-if="noSet" class="text-cap text-fg-3">{{ noSet }}</p>
          <p v-if="gen.stoppedNote.value" class="text-cap text-fg-3">If the model had already started painting, its provider may still bill that image.</p>
        </template>

        <template v-else-if="mode === 'upload'">
          <input ref="fileInput" type="file" accept="image/jpeg,image/png,image/webp" class="sr-only" tabindex="-1" aria-hidden="true" @change="upload(($event.target as HTMLInputElement).files?.[0])" />
          <button
            type="button"
            class="flex w-full flex-col items-center justify-center gap-2 rounded-md border-2 border-dashed px-6 py-10 text-center transition-colors"
            :class="dragging ? 'border-accent bg-accent/10' : 'border-line hover:border-line-strong'"
            :disabled="uploading"
            @click="fileInput?.click()"
            @dragover.prevent="dragging = true"
            @dragleave="dragging = false"
            @drop.prevent="((dragging = false), upload($event.dataTransfer?.files[0]))"
          >
            <Icon name="image" :size="24" class="text-fg-3" />
            <span class="text-body font-medium text-fg">{{ uploading ? "Uploading…" : "Choose a photo" }}</span>
            <span class="text-cap text-fg-3">or drop it here · JPEG, PNG or WebP, up to 20 MB</span>
          </button>
        </template>

        <!-- Assets: pick library images; copies join this post's photos, in the order picked. -->
        <template v-else>
          <p v-if="libraryError" role="alert" class="notice notice-bad">{{ libraryError }}</p>
          <ul v-if="!library" class="grid grid-cols-[repeat(auto-fill,minmax(88px,1fr))] gap-2" aria-hidden="true">
            <li v-for="i in 12" :key="i" class="bone aspect-[4/5] rounded-md" />
          </ul>
          <p v-else-if="!library.length" class="py-4 text-small text-fg-3">No images in Assets yet.</p>
          <template v-else>
            <ul class="grid max-h-[420px] grid-cols-[repeat(auto-fill,minmax(88px,1fr))] gap-2 overflow-y-auto p-0.5" aria-label="Images in Assets">
              <li v-for="a in library" :key="a.id" class="relative">
                <button
                  type="button"
                  class="block aspect-[4/5] w-full overflow-hidden rounded-md bg-raised disabled:opacity-40"
                  :class="libraryPicks.includes(a.id) ? 'ring-2 ring-accent' : 'hover:opacity-90'"
                  :aria-pressed="libraryPicks.includes(a.id)"
                  :aria-label="a.prompt || (a.source === 'upload' ? 'Uploaded image' : 'Image')"
                  :disabled="!libraryPicks.includes(a.id) && libraryPicks.length >= room"
                  :data-peek="aiImageUrl(a.id)"
                  @click="pickLibrary(a.id)"
                >
                  <img :src="aiImageUrl(a.id)" alt="" loading="lazy" class="size-full object-cover" />
                </button>
                <span
                  v-if="libraryPicks.includes(a.id)"
                  class="tnum pointer-events-none absolute top-1 right-1 grid size-5 place-items-center rounded-full bg-accent text-[11px] font-semibold text-accent-on"
                  aria-hidden="true"
                  >{{ libraryPicks.indexOf(a.id) + 1 }}</span
                >
              </li>
            </ul>
            <div class="flex items-center gap-3">
              <span class="flex-1 text-small text-fg-2" role="status">
                {{ room <= 0 ? `This post has ${MAX_PHOTOS} photos, the most it can hold.` : libraryPicks.length ? `${libraryPicks.length} selected` : `Pick up to ${room} to add` }}
              </span>
              <button class="btn btn-secondary" :disabled="!libraryPicks.length || libraryBusy" @click="addFromLibrary">
                {{ libraryBusy ? "Adding…" : libraryPicks.length > 1 ? `Add ${libraryPicks.length} to the post` : "Add to the post" }}
              </button>
            </div>
          </template>
        </template>

        <!-- Images made for this post -->
        <div v-if="images.length || generating">
          <div class="mb-2 flex flex-wrap items-center gap-x-4 gap-y-1">
            <p class="label mb-0">Images <span class="tnum text-fg-3">({{ images.length }})</span></p>
            <template v-if="chosen">
              <span class="tnum text-cap text-fg-3">{{ usage(chosen) }}</span>
              <StarRating v-if="chosen.source === 'ai'" :model-value="chosen.rating" label="Rate this image" @update:model-value="rate(chosen!, $event)" />
              <details v-if="chosen.prompt" class="text-cap text-fg-3 open:basis-full">
                <summary class="cursor-pointer hover:text-fg">Prompt</summary>
                <p class="mt-1 leading-relaxed whitespace-pre-line">{{ chosen.prompt }}</p>
              </details>
            </template>
          </div>
          <ul class="flex flex-wrap gap-2">
            <li v-if="generating" class="bone aspect-[4/5] w-[72px] rounded-md" aria-hidden="true" />
            <li v-for="img in images" :key="img.id" class="group relative w-[72px]">
              <button
                type="button"
                class="block w-full overflow-hidden rounded-md border-2 bg-black"
                :class="chosenIds.includes(img.id) ? 'border-accent' : 'border-transparent hover:border-line-strong'"
                :aria-pressed="chosenIds.includes(img.id)"
                :aria-label="chosenIds.includes(img.id) ? `Remove from the post: ${usage(img)}` : `Add to the post: ${usage(img)}`"
                :disabled="!chosenIds.includes(img.id) && chosenIds.length >= MAX_PHOTOS"
                :data-peek="aiImageUrl(img.id)"
                :data-peek-label="usage(img)"
                @click="togglePhoto(img.id)"
              >
                <img :src="aiImageUrl(img.id)" alt="" loading="lazy" class="aspect-[4/5] w-full object-cover" />
              </button>
              <span
                v-if="chosenIds.length > 1 && chosenIds.includes(img.id)"
                class="tnum pointer-events-none absolute top-1 left-1 grid size-5 place-items-center rounded-full bg-accent text-[11px] font-semibold text-accent-on"
                aria-hidden="true"
                >{{ chosenIds.indexOf(img.id) + 1 }}</span
              >
              <button
                type="button"
                class="absolute -top-1.5 -right-1.5 grid size-6 place-items-center rounded-full border border-line-strong bg-raised text-fg-2 shadow hover:bg-hover hover:text-fg focus-visible:opacity-100 sm:opacity-0 sm:group-hover:opacity-100"
                aria-label="Delete this image"
                @click="removeDraft(img)"
              >
                <Icon name="x" :size="12" />
              </button>
            </li>
          </ul>
        </div>

        <!-- The post's photos, in order (Figma 34 B): drag the grip, or focus it and use the arrow keys. -->
        <div v-if="!isLocked && photos.length > 1">
          <div class="mb-2 flex items-center gap-3">
            <p class="label mb-0">Photos <span class="tnum text-fg-3">· {{ photos.length }}</span></p>
          </div>
          <ul
            v-if="photos.length > 1"
            ref="photoList"
            class="rounded-md border border-line"
            :class="photoDrag ? 'cursor-grabbing select-none' : 'overflow-hidden'"
            aria-label="Photos in this post"
          >
            <li
              v-for="(img, i) in photos"
              :key="img.id"
              :ref="(el) => (photoRows[i] = el as HTMLElement)"
              class="relative flex items-center gap-3 bg-surface py-2 pr-2 pl-1"
              :class="[
                i ? 'border-t border-line' : '',
                reorder.rowMotion(i),
                photoDrag?.from === i ? 'rounded-md bg-raised shadow-[0_14px_36px_-10px_rgb(0_0_0/0.7)] ring-1 ring-line-strong' : '',
              ]"
              :style="reorder.rowStyle(i)"
            >
              <button
                type="button"
                v-bind="reorder.gripProps(i)"
                class="grid h-11 w-7 shrink-0 cursor-grab touch-none place-items-center rounded text-fg-3 hover:text-fg-2 focus-visible:text-fg active:cursor-grabbing"
                :aria-label="`Move photo ${i + 1}, ${usage(img)}, position ${i + 1} of ${photos.length}. Use the up and down arrow keys.`"
                @keydown="reorder.onGripKey($event, i)"
                @pointerdown="reorder.onGripDown($event, i)"
                @pointermove="reorder.onGripMove"
                @pointerup="reorder.onGripUp"
                @pointercancel="reorder.onGripUp"
                @dragstart.prevent
              >
                <svg width="10" height="16" viewBox="0 0 10 16" fill="currentColor" aria-hidden="true">
                  <circle cx="2.5" cy="3" r="1.3" /><circle cx="7.5" cy="3" r="1.3" /><circle cx="2.5" cy="8" r="1.3" />
                  <circle cx="7.5" cy="8" r="1.3" /><circle cx="2.5" cy="13" r="1.3" /><circle cx="7.5" cy="13" r="1.3" />
                </svg>
              </button>
              <img :src="aiImageUrl(img.id)" alt="" class="aspect-[4/5] w-9 shrink-0 rounded object-cover" draggable="false" />
              <span class="min-w-0 flex-1">
                <span class="block truncate text-small">{{ i === 0 ? "Cover" : `Photo ${i + 1}` }}</span>
                <span class="block truncate text-cap text-fg-3">{{ usage(img) }}</span>
              </span>
              <button
                type="button"
                class="grid size-9 shrink-0 place-items-center rounded text-fg-3 hover:bg-hover hover:text-fg"
                :aria-label="`Take photo ${i + 1} out of the post`"
                @click="togglePhoto(img.id)"
              >
                <Icon name="x" :size="14" />
              </button>
            </li>
          </ul>
          <p v-if="photos.length > 1" class="mt-1.5 text-cap text-fg-3">The first photo is the cover. Facebook shows the first few in the feed.</p>
        </div>
      </section>

      <hr class="border-line" />
      </template>

      <!-- Text post: the post itself, written with the wand -->
      <section v-if="isText" aria-labelledby="text-h" class="flex flex-col gap-3">
        <h2 id="text-h" class="text-section font-semibold">Post</h2>
        <AiKeyNotice v-if="!aiReady" to="write posts with AI" />
        <TextPostBox
          v-model="caption"
          :page-id="page.id"
          :page-name="page.name"
          :max-length="STUDIO_LIMITS.caption"
          :ai-ready="aiReady"
          @hashtags="(h) => (tagsText = h.join(' '))"
          @reviewing="(v) => (textReviewing = v)"
          @request="(r) => (captionRequest = r && post ? { ...r, postId: post.id } : null)"
        />
        <label class="block">
          <span class="label">Hashtags</span>
          <input v-model="tagsText" class="field" placeholder="#coffee #lisbon" />
        </label>
        <p v-if="styledInHook(caption)" class="text-cap text-warn">
          Styled letters in the first 125 characters aren't found by Facebook search. Keep names and search words plain there.
        </p>
      </section>

      <!-- Caption -->
      <section v-else aria-labelledby="caption-h" class="flex flex-col gap-3">
        <div class="flex items-center justify-between gap-3">
          <h2 id="caption-h" class="flex-1 text-section font-semibold">Caption</h2>
          <AiStatus
            v-if="captionJob.state.value"
            :state="captionJob.state.value"
            :steps="captionJob.steps.value"
            :label="captionJob.label.value"
            :started-at="captionJob.startedAt.value"
            @retry="writeCaption()"
          />
          <button v-if="aiReady && captionJob.state.value !== 'working'" type="button" class="btn btn-ai" :disabled="!prompt.trim() && !notes.trim()" @click="writeCaption()">
            <Icon name="sparkles" /> {{ caption ? "Write again" : "Write caption" }}
          </button>
          <button v-else-if="aiReady" type="button" class="btn bg-bad text-app" @click="captionCtl?.abort()">Stop</button>
        </div>
        <AiKeyNotice v-if="!aiReady" to="write captions with AI" />
        <label v-else class="block">
          <span class="label">Your instructions <span class="font-normal text-fg-3">(optional)</span></span>
          <input v-model="notes" class="field" :maxlength="STUDIO_LIMITS.notes" placeholder="Mention the new café opening. Ask where they get their coffee." />
        </label>
        <label class="block">
          <span class="sr-only">Caption</span>
          <textarea ref="captionEl" v-model="caption" class="field min-h-[112px] resize-y" :maxlength="STUDIO_LIMITS.caption" :placeholder="aiReady ? 'Write the caption, or have AI write it.' : 'Write the caption.'" />
        </label>
        <CaptionRating v-if="captionRequest && captionRequest.postId === post?.id && captionJob.state.value !== 'working'" :request="captionRequest" class="-mt-1" />
        <div class="flex flex-wrap items-center gap-2">
          <span class="tnum flex-1 text-cap text-fg-3">{{ caption.length }} characters</span>
          <CaptionTools :target="captionEl" :disabled="captionJob.state.value === 'working'" />
          <template v-if="aiReady">
          <span class="mx-1 h-5 w-px bg-line-strong" aria-hidden="true" />
          <button type="button" class="btn btn-ghost" :disabled="!caption.trim() || captionJob.state.value === 'working'" @click="writeCaption('shorter')">Shorter</button>
          <button type="button" class="btn btn-ghost" :disabled="!caption.trim() || captionJob.state.value === 'working'" @click="writeCaption('stronger_hook')">Stronger hook</button>
          </template>
        </div>
        <label class="block">
          <span class="label">Hashtags</span>
          <input v-model="tagsText" class="field" placeholder="#coffee #lisbon" />
        </label>
        <p v-if="styledInHook(caption)" class="text-cap text-warn">
          Styled letters in the first 125 characters aren't found by Facebook search. Keep names and search words plain there.
        </p>
        <AiLabelSwitch v-model="aiLabel" what="photo" />
      </section>
    </div>
    </ImagePeek>

    <!-- Preview -->
    <aside aria-label="Preview" class="min-w-0">
      <p class="label">Preview</p>
      <div class="overflow-hidden rounded-lg border border-line bg-surface lg:sticky lg:top-6">
        <div class="flex items-center gap-2.5 px-3.5 py-3">
          <img v-if="page.pictureUrl" :src="page.pictureUrl" alt="" class="size-9 rounded-full object-cover" />
          <span v-else class="size-9 rounded-full bg-raised" />
          <span class="min-w-0">
            <span class="block truncate text-small font-medium">{{ page.name }}</span>
            <span class="block text-cap text-fg-3">Just now · Public</span>
          </span>
        </div>
        <p v-if="preview.text" class="px-3.5 pb-3 text-small whitespace-pre-line">
          {{ preview.text }}<span v-if="preview.more" class="text-fg-3"> See more</span>
        </p>
        <template v-if="!isText">
        <div v-if="photos.length > 1" class="grid aspect-[4/5] gap-0.5 bg-black" :class="layout.grid">
          <div v-for="(img, i) in photos.slice(0, layout.shown)" :key="img.id" class="relative min-h-0 overflow-hidden" :class="layout.cell(i)">
            <img :src="aiImageUrl(img.id)" :alt="`Photo ${i + 1}`" class="size-full object-cover" />
            <span
              v-if="i === layout.shown - 1 && photos.length > layout.shown"
              class="absolute inset-0 grid place-items-center bg-black/55 text-section font-semibold text-white"
              >+{{ photos.length - layout.shown }}</span
            >
          </div>
        </div>
        <div v-else class="grid place-items-center bg-black" :class="chosen ? ASPECT_CLASS[chosen.aspect ?? '4:5'] : 'aspect-[4/5]'">
          <img v-if="chosen" :src="aiImageUrl(chosen.id)" alt="Chosen photo" class="size-full object-cover" />
          <span v-else class="px-6 text-center text-small text-fg-3">Your photo shows here.</span>
        </div>
        </template>
        <p v-else-if="!preview.text" class="px-3.5 pb-3 text-small text-fg-3">Your post shows here.</p>
        <div class="flex justify-between px-3.5 py-2.5 text-cap font-medium text-fg-3" aria-hidden="true"><span>Like</span><span>Comment</span><span>Share</span></div>
      </div>
    </aside>
  </div>

  <!-- Phones: the main action stays in reach; the spacer keeps the last field clear of it. -->
  <div v-if="page && post && !isLocked" class="h-20 md:hidden" aria-hidden="true" />
  <div v-if="page && post && !isLocked" class="fixed inset-x-0 bottom-0 z-30 border-t border-line bg-sidebar/95 px-4 pt-3 pb-[calc(12px+env(safe-area-inset-bottom))] backdrop-blur md:hidden">
    <div class="flex gap-2">
      <button class="btn btn-secondary shrink-0" :disabled="!canPost" @click="scheduleOpen = true">Schedule</button>
      <button class="btn btn-primary min-w-0 flex-1" :disabled="!canPost" @click="publish"><span class="truncate">{{ posting ? "Posting…" : `Post to ${page.name}` }}</span></button>
    </div>
  </div>
  <ScheduleDrawer v-if="post" :open="scheduleOpen" :post-id="post.id" :suggested="plannedAt" :submit="schedule" @close="scheduleOpen = false" />
</template>

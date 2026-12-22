<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { onBeforeRouteLeave, onBeforeRouteUpdate, useRouter } from "vue-router";
import { aiImageUrl, api, STUDIO_LIMITS, type AiImage, type Character, type DraftPatch, type PhotoPost, type PhotoStyle, type PostedMeta, type ReferenceKind } from "../api";
import AiStatus from "../components/AiStatus.vue";
import Icon from "../components/Icon.vue";
import ModelPicker from "../components/ModelPicker.vue";
import ImagePeek from "../components/ImagePeek.vue";
import PostedDetails from "../components/PostedDetails.vue";
import PresetPicker from "../components/PresetPicker.vue";
import AiLabelSwitch from "../components/AiLabelSwitch.vue";
import CaptionTools from "../components/CaptionTools.vue";
import { styledInHook } from "../lib/fancyText";
import StarRating from "../components/StarRating.vue";
import { useAiJob } from "../composables/useAiJob";
import { fileToJpegBase64, type Aspect } from "../lib/cropImage";
import { formatCost, modelById, useImageModelChoice } from "../lib/imageModels";
import { useStopGeneration } from "../lib/stopGeneration";
import { useAppStore } from "../stores/app";
import { ago } from "../format";

/**
 * One photo post. While it's a draft, everything here (prompt, character, chosen image, caption, hashtags…)
 * saves as you work, so leaving and coming back finds it as it was. Generate the image from a prompt (with a
 * character, whose reference set keeps the same person) or upload one, have AI write the caption in the
 * character's voice, then post it now. Nothing reaches Facebook until Post is pressed.
 */
const props = defineProps<{ id: string }>();
const store = useAppStore();
const router = useRouter();
const error = ref<string | null>(null);

const post = ref<PhotoPost | null>(null);
/** For a posted post: the exact Facebook text and who made it. */
const posted = ref<PostedMeta | null>(null);
/** Facebook says the post was deleted or taken down: its links go. */
const gone = ref(false);
const loading = ref(true);
const isPosted = computed(() => post.value?.status === "posted");
/** The Page this post belongs to (not necessarily the one picked in the sidebar). */
const page = computed(() => (post.value ? (store.pages.find((p) => p.id === post.value!.pageId) ?? null) : null));

// ---- Fields ------------------------------------------------------------------------------
const characters = ref<Character[]>([]);
const characterId = ref<string | null>(null);
const character = computed(() => characters.value.find((c) => c.id === characterId.value) ?? null);
const images = ref<AiImage[]>([]);
const chosenId = ref<string | null>(null);
const chosen = computed(() => images.value.find((i) => i.id === chosenId.value) ?? null);
const mode = ref<"generate" | "upload">("generate");
const prompt = ref("");
const style = ref<PhotoStyle>("phone");
const shot = ref<string | null>(null);
const mood = ref<string | null>(null);
const STYLE_LABELS: Record<PhotoStyle, string> = { phone: "Phone photo", editorial: "Editorial", as_written: "As written" };
const aspect = ref<Aspect>("4:5");
const { imageModel, defaultModel, currentModel } = useImageModelChoice();
const notes = ref("");
const caption = ref("");
const tagsText = ref("");
const aiLabel = ref(true);
const captionEl = ref<HTMLTextAreaElement | null>(null);

// ---- Load and auto-save ------------------------------------------------------------------
/** What the draft holds right now, as the server stores it. */
const snapshot = computed<DraftPatch>(() => ({
  characterId: characterId.value,
  imageId: chosenId.value,
  prompt: prompt.value,
  style: style.value,
  shot: shot.value,
  mood: mood.value,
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
  characterId.value = p.characterId;
  chosenId.value = p.imageId;
  prompt.value = p.prompt;
  style.value = p.style;
  shot.value = p.shot;
  mood.value = p.mood;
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
  if (!post.value || isPosted.value || hydrating) return;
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
  if (hydrating || !post.value || isPosted.value) return;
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
  if (!post.value || isPosted.value || JSON.stringify(snapshot.value) === lastSaved) return;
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
    if (before && id && post.value && id !== post.value.pageId) void router.push({ name: "posts" });
  },
);

async function newPost() {
  if (!post.value) return;
  await save();
  try {
    const { post: fresh } = await api.createDraft(post.value.pageId);
    await router.push({ name: "post", params: { id: fresh.id } });
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  }
}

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

// ---- Clothes and background photos: sent after the character's images ---------------------
const REF_LABELS: Record<ReferenceKind, string> = { clothes: "Clothes", background: "Background" };
const refIdOf = (kind: ReferenceKind) => (kind === "clothes" ? post.value?.clothesId : post.value?.backgroundId) ?? null;
const refInput = ref<HTMLInputElement | null>(null);
const refKind = ref<ReferenceKind>("clothes");
const refBusy = ref<ReferenceKind | null>(null);
const refError = ref<string | null>(null);
function pickRef(kind: ReferenceKind) {
  refKind.value = kind;
  refInput.value?.click();
}
async function setRef(file: File | undefined) {
  const p = post.value;
  const kind = refKind.value;
  if (refInput.value) refInput.value.value = "";
  if (!p || !file) return;
  refBusy.value = kind;
  refError.value = null;
  try {
    const r = await api.setPostReference(p.id, kind, await fileToJpegBase64(file, 1536));
    post.value = { ...p, clothesId: r.post.clothesId, backgroundId: r.post.backgroundId };
  } catch (e) {
    refError.value = e instanceof Error ? e.message : String(e);
  } finally {
    refBusy.value = null;
  }
}
async function removeRef(kind: ReferenceKind) {
  const p = post.value;
  if (!p) return;
  refError.value = null;
  try {
    const r = await api.removePostReference(p.id, kind);
    post.value = { ...p, clothesId: r.post.clothesId, backgroundId: r.post.backgroundId };
  } catch (e) {
    refError.value = e instanceof Error ? e.message : String(e);
  }
}
/** What goes with the prompt, as the model will get it; empty when the model takes no reference images. */
const refPlan = computed(() => {
  if (!currentModel.value.references) return { total: 0, line: "" };
  const c = character.value;
  const person = c ? Math.min(c.setIds.length, STUDIO_LIMITS.references) : 0;
  const parts = [person ? `${c!.name} (${person})` : "", post.value?.clothesId ? "the clothes" : "", post.value?.backgroundId ? "the background" : ""].filter(Boolean);
  const total = person + (post.value?.clothesId ? 1 : 0) + (post.value?.backgroundId ? 1 : 0);
  const list = parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}` : (parts[0] ?? "");
  const leave = [post.value?.clothesId ? "the outfit" : "", post.value?.backgroundId ? "the place" : ""].filter(Boolean).join(" and ");
  return {
    total,
    line: total ? `${total} image${total === 1 ? "" : "s"} go${total === 1 ? "es" : ""} with your prompt: ${list}.${leave ? ` Leave ${leave} out of your description.` : ""}` : "",
  };
});

const refWarning = computed(() => {
  if (!currentModel.value.id || currentModel.value.references) return null;
  const lost = [
    character.value?.setIds.length ? `${character.value.name}'s images` : "",
    post.value?.clothesId ? "your clothes photo" : "",
    post.value?.backgroundId ? "your background photo" : "",
  ].filter(Boolean);
  if (!lost.length) return null;
  const list = lost.length > 1 ? `${lost.slice(0, -1).join(", ")} and ${lost.at(-1)}` : lost[0];
  return `${currentModel.value.label} can't use reference photos, so ${list} won't be sent. Pick a model that can.`;
});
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
      { characterId: c?.id ?? null, prompt: prompt.value.trim(), style: style.value, shot: shot.value, mood: mood.value, model: imageModel.value, aspect: aspect.value },
      gen.begin(),
    );
    images.value = [image, ...images.value];
    chosenId.value = image.id;
    genJob.done("New image chosen");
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
    chosenId.value = image.id;
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    uploading.value = false;
    if (fileInput.value) fileInput.value.value = "";
  }
}

async function removeDraft(img: AiImage) {
  if (!confirm("Delete this image? It can't be brought back.")) return;
  try {
    await api.deleteAiImage(img.id);
    images.value = images.value.filter((i) => i.id !== img.id);
    if (chosenId.value === img.id) chosenId.value = null;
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
    caption.value = r.caption;
    tagsText.value = r.hashtags.join(" ");
    captionJob.done(`Written by ${r.provider}`);
  } catch (e) {
    captionJob.fail(captionCtl?.signal.aborted ? "Stopped · caption unchanged" : e instanceof Error ? e.message : String(e));
  } finally {
    captionCtl = null;
  }
}

/** Hashtags as typed, cleaned the way the server checks them; the AI label is added last when it's on. */
const hashtags = computed(() => {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of [...tagsText.value.split(/[\s,]+/), ...(aiLabel.value ? ["#AIGenerated"] : [])]) {
    const body = raw.replace(/^#+/, "").replace(/[^\p{L}\p{N}_]/gu, "");
    if (body && !seen.has(body.toLowerCase())) {
      seen.add(body.toLowerCase());
      out.push(`#${body}`);
    }
  }
  return out.slice(0, 12);
});

// ---- Post --------------------------------------------------------------------------------
const posting = ref(false);
const ready = computed(() => [
  { label: "Image", ok: !!chosen.value },
  { label: "Caption", ok: !!caption.value.trim() },
]);
const canPost = computed(() => ready.value.every((r) => r.ok) && !posting.value && !generating.value && !!page.value?.connected && !isPosted.value);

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

/** A posted post is titled by its caption's first line. */
const postedTitle = computed(() => {
  const first = (post.value?.caption ?? "").trim().split("\n")[0]!.trim();
  return first.length > 90 ? `${first.slice(0, 90).replace(/\s+\S*$/, "")}…` : first || "Photo post";
});
const postedWhen = computed(() =>
  post.value?.postedAt ? new Date(post.value.postedAt).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "",
);

const preview = computed(() => {
  const text = caption.value.trim();
  const short = text.length > 140 ? `${text.slice(0, 140).replace(/\s+\S*$/, "")}…` : text;
  return { text: short, more: text.length > 140 };
});
</script>

<template>
  <header class="mb-3.5 border-b border-line pb-3">
    <RouterLink to="/posts" class="-ml-1 mb-1 inline-flex h-8 items-center gap-1 text-small text-fg-2 hover:text-fg max-md:h-11"
      ><Icon name="chevron-left" :size="16" /> Posts</RouterLink
    >
    <div class="flex flex-wrap items-end gap-x-6 gap-y-3">
      <div class="min-w-[200px] flex-1">
        <h1 class="text-page font-semibold" :class="{ 'line-clamp-2 break-words': isPosted }">{{ isPosted ? postedTitle : "Draft" }}</h1>
        <p v-if="isPosted && post" class="mt-1 text-small text-fg-2">
          Posted {{ postedWhen }}<template v-if="posted?.byName"> by {{ posted.byName }}</template><template v-if="page"> · {{ page.name }}</template>
        </p>
        <p v-if="post && !isPosted" class="mt-1 h-5 text-cap text-fg-3" aria-live="polite">
          <template v-if="saveState === 'failed'">
            <span class="text-bad">Couldn't save.</span>
            <button type="button" class="ml-1 text-bad underline underline-offset-2 hover:text-fg" @click="save">Try again</button>
          </template>
          <template v-else>{{ saveLabel }}</template>
        </p>
      </div>
      <div v-if="isPosted && post" class="flex flex-wrap items-center gap-3">
        <a v-if="post.permalink && !gone" :href="post.permalink" target="_blank" rel="noopener" class="btn btn-secondary max-md:hidden">View on Facebook <Icon name="arrow-up-right" /></a>
        <button class="btn btn-ghost" @click="newPost">New post</button>
      </div>
      <div v-else-if="post" class="flex flex-wrap items-end gap-2">
        <button class="btn btn-ghost" :disabled="generating || posting" @click="clearAll">Clear draft</button>
        <button class="btn btn-ghost" :disabled="posting" @click="newPost">New post</button>
        <div class="flex flex-col items-end gap-1.5 max-md:hidden">
          <button class="btn btn-primary" :disabled="!canPost" @click="publish">{{ posting ? "Posting…" : `Post to ${page?.name ?? "Page"}` }}</button>
          <ul class="flex gap-3 text-cap" aria-label="Ready to post">
            <li v-for="c in ready" :key="c.label" class="flex items-center gap-1" :class="c.ok ? 'text-fg-2' : 'text-fg-3'">
              <Icon v-if="c.ok" name="check" :size="13" class="text-ok" />
              <span v-else class="mx-[3.5px] size-1.5 rounded-full bg-line-strong" aria-hidden="true" />
              {{ c.label }}
            </li>
          </ul>
        </div>
      </div>
    </div>
  </header>

  <p v-if="loading" class="text-small text-fg-3" role="status">Loading the post…</p>
  <p v-else-if="post && !page" class="text-small text-fg-3">This post's Page is no longer connected.</p>
  <p v-else-if="page && !page.connected && !isPosted" role="alert" class="mb-4 rounded-md bg-warn-soft px-3 py-2 text-small text-warn">
    {{ page.name }} has no token, so it can't be posted to. Connect it in Settings.
  </p>
  <p v-if="error" role="alert" class="mb-4 rounded-md bg-bad-soft px-3 py-2 text-small text-bad">{{ error }}</p>

  <template v-if="page && post && isPosted">
    <PostedDetails :post="post" :page="page" :images="images" :character="character" :posted="posted" @rate="rate" @gone="gone = true" />
    <template v-if="post.permalink && !gone">
      <div class="h-20 md:hidden" aria-hidden="true" />
      <div class="fixed inset-x-0 bottom-0 z-30 border-t border-line bg-sidebar/95 px-4 pt-3 pb-[calc(12px+env(safe-area-inset-bottom))] backdrop-blur md:hidden">
        <a :href="post.permalink" target="_blank" rel="noopener" class="btn btn-secondary min-h-11 w-full justify-center">View on Facebook <Icon name="arrow-up-right" /></a>
      </div>
    </template>
  </template>
  <div v-else-if="page" class="grid gap-x-8 gap-y-6 lg:grid-cols-[minmax(0,1fr)_320px]">
    <ImagePeek>
    <div class="flex min-w-0 flex-col gap-4">
      <!-- Image -->
      <section aria-labelledby="image-h" class="flex flex-col gap-3">
        <div class="flex items-center justify-between gap-3">
          <h2 id="image-h" class="text-section font-semibold">Image</h2>
          <div class="flex rounded-md bg-raised p-0.5" role="radiogroup" aria-label="Image source">
            <button
              v-for="m in ['generate', 'upload'] as const"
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
            v-model="imageModel"
            v-model:default="defaultModel"
            v-model:aspect="aspect"
            kind="photo"
            :needs-references="!!character?.setIds.length || !!post?.clothesId || !!post?.backgroundId"
            :disabled="generating"
            :generate-label="`${images.length ? 'Generate another' : 'Generate'} with ${currentModel.label}`"
            :generating="generating"
            :can-generate="!generating && !!currentModel.id && (!!shot || prompt.trim().length >= 3)"
            @generate="generate"
            @stop="gen.stop()"
          />
          <PresetPicker v-model:shot="shot" v-model:mood="mood" :disabled="generating" />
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
              <RouterLink to="/characters" class="flex h-9 items-center gap-1.5 rounded-full border border-dashed border-line px-3 text-small font-medium text-fg-2 hover:text-fg max-md:h-11">
                {{ characters.length ? "Manage characters" : "Create a character" }}
              </RouterLink>
            </div>
          </div>

          <!-- Clothes and background: only for models that take reference photos -->
          <div v-if="currentModel.references" class="flex min-w-0 flex-col gap-2">
            <span class="label mb-0">Clothes and background <span class="font-normal text-fg-3">(optional)</span></span>
            <input ref="refInput" type="file" accept="image/jpeg,image/png,image/webp" class="sr-only" tabindex="-1" aria-hidden="true" @change="setRef(($event.target as HTMLInputElement).files?.[0])" />
            <div class="flex flex-wrap gap-3">
              <div v-for="kind in (['clothes', 'background'] as const)" :key="kind" class="flex flex-col gap-1">
                <div v-if="refIdOf(kind)" class="relative w-14">
                  <img :src="aiImageUrl(refIdOf(kind)!)" :data-peek="aiImageUrl(refIdOf(kind)!)" :data-peek-label="REF_LABELS[kind]" :alt="`${REF_LABELS[kind]} photo`" class="aspect-[4/5] w-14 rounded-md bg-black object-cover" :class="{ 'opacity-50': refBusy === kind }" />
                  <button
                    type="button"
                    class="absolute -top-1.5 -right-1.5 grid size-5 place-items-center rounded-full border border-line-strong bg-raised text-fg-2 hover:bg-hover hover:text-fg max-md:size-7"
                    :aria-label="`Remove ${REF_LABELS[kind].toLowerCase()} photo`"
                    :disabled="refBusy === kind"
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
                  :disabled="refBusy === kind"
                  :aria-label="`Add ${REF_LABELS[kind].toLowerCase()} photo`"
                  @click="pickRef(kind)"
                >
                  <span aria-hidden="true" class="text-section leading-none">+</span>
                </button>
                <span class="text-cap font-medium" :class="refIdOf(kind) ? 'text-fg' : 'text-fg-3'">{{ REF_LABELS[kind] }}</span>
                <span v-if="refBusy === kind" class="text-cap text-fg-3">Uploading…</span>
                <button v-else-if="refIdOf(kind)" type="button" class="self-start text-cap font-medium text-accent hover:underline max-md:min-h-11" @click="pickRef(kind)">Replace</button>
              </div>
            </div>
          </div>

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
          <p v-if="refWarning" role="status" class="flex gap-2 rounded-md bg-warn-soft px-3 py-2 text-small text-warn"><Icon name="alert" class="mt-0.5" /> {{ refWarning }}</p>
          <p v-else-if="refError" role="alert" class="text-small text-bad">{{ refError }}</p>
          <p v-else-if="refPlan.line" class="text-cap text-fg-3">{{ refPlan.line }}</p>
          <p v-else-if="noSet" class="text-cap text-fg-3">{{ noSet }}</p>
          <p v-else-if="currentModel.references" class="text-cap text-fg-3">Add a photo of an outfit or a place, and the model copies it. JPEG, PNG or WebP.</p>

          <AiStatus
            v-if="genJob.state.value"
            :state="genJob.state.value"
            :steps="genJob.steps.value"
            :label="genJob.label.value"
            :started-at="genJob.startedAt.value"
            @retry="generate"
          />
          <p v-if="gen.stoppedNote.value" class="text-cap text-fg-3">If the model had already started painting, its provider may still bill that image.</p>
        </template>

        <template v-else>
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
                :class="chosenId === img.id ? 'border-accent' : 'border-transparent hover:border-line-strong'"
                :aria-pressed="chosenId === img.id"
                :aria-label="`Use image: ${usage(img)}`"
                :data-peek="aiImageUrl(img.id)"
                :data-peek-label="usage(img)"
                @click="chosenId = img.id"
              >
                <img :src="aiImageUrl(img.id)" alt="" loading="lazy" class="aspect-[4/5] w-full object-cover" />
              </button>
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
      </section>

      <hr class="border-line" />

      <!-- Caption -->
      <section aria-labelledby="caption-h" class="flex flex-col gap-3">
        <div class="flex items-center justify-between gap-3">
          <h2 id="caption-h" class="text-section font-semibold">Caption</h2>
          <button v-if="captionJob.state.value !== 'working'" type="button" class="btn btn-ai" :disabled="!prompt.trim() && !notes.trim()" @click="writeCaption()">
            <Icon name="sparkles" /> {{ caption ? "Write again" : "Write caption" }}
          </button>
          <button v-else type="button" class="btn bg-bad text-app" @click="captionCtl?.abort()">Stop</button>
        </div>
        <label class="block">
          <span class="label">Your instructions <span class="font-normal text-fg-3">(optional)</span></span>
          <input v-model="notes" class="field" :maxlength="STUDIO_LIMITS.notes" placeholder="Mention the new café opening. Ask where they get their coffee." />
        </label>
        <AiStatus
          v-if="captionJob.state.value"
          :state="captionJob.state.value"
          :steps="captionJob.steps.value"
          :label="captionJob.label.value"
          :started-at="captionJob.startedAt.value"
          @retry="writeCaption()"
        />
        <label class="block">
          <span class="sr-only">Caption</span>
          <textarea ref="captionEl" v-model="caption" class="field min-h-[112px] resize-y" :maxlength="STUDIO_LIMITS.caption" placeholder="Write the caption, or have AI write it." />
        </label>
        <div class="flex flex-wrap items-center gap-2">
          <span class="tnum flex-1 text-cap text-fg-3">{{ caption.length }} characters</span>
          <CaptionTools :target="captionEl" :disabled="captionJob.state.value === 'working'" />
          <span class="mx-1 h-5 w-px bg-line-strong" aria-hidden="true" />
          <button type="button" class="btn btn-ghost" :disabled="!caption.trim() || captionJob.state.value === 'working'" @click="writeCaption('shorter')">Shorter</button>
          <button type="button" class="btn btn-ghost" :disabled="!caption.trim() || captionJob.state.value === 'working'" @click="writeCaption('stronger_hook')">Stronger hook</button>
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
        <div class="grid place-items-center bg-black" :class="chosen ? ASPECT_CLASS[chosen.aspect ?? '4:5'] : 'aspect-[4/5]'">
          <img v-if="chosen" :src="aiImageUrl(chosen.id)" alt="Chosen photo" class="size-full object-cover" />
          <span v-else class="px-6 text-center text-small text-fg-3">Your photo shows here.</span>
        </div>
        <div class="flex justify-between px-3.5 py-2.5 text-cap font-medium text-fg-3" aria-hidden="true"><span>Like</span><span>Comment</span><span>Share</span></div>
      </div>
    </aside>
  </div>

  <!-- Phones: the main action stays in reach; the spacer keeps the last field clear of it. -->
  <div v-if="page && post && !isPosted" class="h-20 md:hidden" aria-hidden="true" />
  <div v-if="page && post && !isPosted" class="fixed inset-x-0 bottom-0 z-30 border-t border-line bg-sidebar/95 px-4 pt-3 pb-[calc(12px+env(safe-area-inset-bottom))] backdrop-blur md:hidden">
    <button class="btn btn-primary w-full" :disabled="!canPost" @click="publish">{{ posting ? "Posting…" : `Post to ${page.name}` }}</button>
  </div>
</template>

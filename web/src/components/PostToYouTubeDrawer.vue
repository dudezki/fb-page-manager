<script setup lang="ts">
import { computed, onBeforeUnmount, ref, useId, watch } from "vue";
import { bytes } from "../format";
import { askProblem, forYouTube, TITLE_MAX, youtubeApi, type LaterState, type Posted, type Twin, type YouTubeChoices } from "../lib/youtubeApi";
import { useYouTubeStore } from "../stores/youtube";
import { putFile } from "../upload";
import Drawer from "./Drawer.vue";
import Icon from "./Icon.vue";
import YouTubeChoicesFields from "./YouTubeChoicesFields.vue";
import YouTubeCopyStatus from "./YouTubeCopyStatus.vue";
import YouTubeNotice from "./YouTubeNotice.vue";

/**
 * A video that is already on Facebook, checked and sent to the Page's YouTube channel (Figma 86). It takes the original
 * while that is kept, otherwise Facebook's copy or the original uploaded again. Once sent, it shows how that goes.
 */
const props = defineProps<{ open: boolean; /** Opened by the button that sends an ended copy afresh: its reason was read there. */ afresh?: boolean; video: Posted; info: { title: string; text: string; about: string; thumbnail: string | null } }>();
const emit = defineEmits<{ close: []; changed: [] }>();
const id = useId();

const state = ref<LaterState | null>(null);
const twin = ref<Twin | null>(null);
/** Undefined while Facebook is asked. */
const facebook = ref<{ bytes: number } | null | undefined>(undefined);
const loadError = ref<string | null>(null);
const title = ref("");
const description = ref("");
const choices = ref<YouTubeChoices>({ visibility: "private", madeForKids: null, syntheticMedia: null });
const sending = ref(false);
const sendError = ref<string | null>(null);
/** The person asked to send it afresh after it ended without a video on YouTube. */
const again = ref(false);
let run = 0;

const form = computed(() => !!state.value?.canSend && !!twin.value && (!state.value.copy || state.value.copy.status === "cancelled" || again.value));

async function load() {
  const mine = ++run;
  state.value = null;
  twin.value = null;
  facebook.value = undefined;
  loadError.value = sendError.value = null;
  again.value = !!props.afresh;
  wanted.value = "facebook";
  dropFile();
  const own = forYouTube(props.info.title, props.info.text);
  title.value = own.title;
  description.value = own.description;
  try {
    const [s, y] = await Promise.all([youtubeApi.later(props.video), youtubeApi.get(props.video.pageId)]);
    if (mine !== run) return;
    twin.value = y.on && y.channel && !y.channel.needsReconnect ? y.channel : null;
    if (twin.value) {
      const { visibility, madeForKids, syntheticMedia } = twin.value;
      choices.value = { visibility, madeForKids, syntheticMedia };
    }
    state.value = s;
    if (s.canSend && !s.original) void checkFacebook();
  } catch (e) {
    if (mine === run) loadError.value = e instanceof Error ? e.message : String(e);
  }
}
async function checkFacebook() {
  const mine = run;
  facebook.value = undefined;
  loadError.value = null;
  try {
    const { file } = await youtubeApi.facebookFile(props.video);
    if (mine === run) facebook.value = file;
  } catch (e) {
    if (mine === run) loadError.value = e instanceof Error ? e.message : String(e);
  }
}

// ---- The file ----
const wanted = ref<"facebook" | "upload">("facebook");
const source = computed(() => (state.value?.original ? "stored" : facebook.value && wanted.value === "facebook" ? "facebook" : "upload"));
const picker = ref<HTMLInputElement | null>(null);
/** The original, on its way or arrived (`key` with `done`). */
const file = ref<{ name: string; size: number; progress: number; done: boolean; error: string | null } | null>(null);
let key: string | null = null;
let stop: AbortController | null = null;
/** Stops it and lets the server delete what arrived. */
function dropFile() {
  stop?.abort();
  stop = null;
  if (key) void youtubeApi.dropFile(dropFrom, key).catch(() => undefined);
  key = null;
  file.value = null;
}
let dropFrom = props.video;
async function choose(e: Event) {
  const input = e.target as HTMLInputElement;
  const f = input.files?.[0];
  input.value = "";
  if (!f) return;
  dropFile();
  const mine = (stop = new AbortController());
  const video = (dropFrom = props.video);
  file.value = { name: f.name, size: f.size, progress: 0, done: false, error: null };
  const now = file.value;
  const contentType = f.type || "video/mp4";
  try {
    const start = await youtubeApi.startFile(video, { name: f.name, size: f.size, contentType });
    if (mine.signal.aborted) return void youtubeApi.dropFile(video, start.key).catch(() => undefined);
    key = start.key;
    const parts = await putFile(start, f, contentType, (pct) => (now.progress = pct), mine.signal);
    if (start.mode === "multipart") await youtubeApi.finishFile(video, start.key, parts);
    if (!mine.signal.aborted) now.done = true;
  } catch (err) {
    if (!mine.signal.aborted) now.error = err instanceof Error ? err.message : String(err);
  }
}
const fileLine = computed(() => {
  if (state.value?.original) return `Original file · ${bytes(state.value.original.bytes)}`;
  if (source.value === "facebook") return `Facebook's copy · ${bytes(facebook.value!.bytes)}`;
  return file.value ? `Your original · ${bytes(file.value.size)}` : null;
});

const problem = computed(() => {
  if (!state.value?.original && facebook.value === undefined) return "Checking Facebook's copy…";
  if (source.value === "upload") {
    if (!file.value || file.value.error) return "Choose the original video.";
    if (!file.value.done) return "Wait for the original to upload.";
  }
  return askProblem(title.value, description.value, choices.value);
});

async function send() {
  if (sending.value || problem.value || !twin.value) return;
  sending.value = true;
  sendError.value = null;
  try {
    const { visibility, madeForKids, syntheticMedia } = choices.value;
    await youtubeApi.send(props.video, {
      channelId: twin.value.id, title: title.value.trim(), description: description.value.trim(), visibility,
      madeForKids: madeForKids!, syntheticMedia: syntheticMedia!, source: source.value, ...(source.value === "upload" && { file: key! }),
    });
    if (source.value === "upload") key = null; // it belongs to the upload now
    void useYouTubeStore().check();
    emit("changed");
    emit("close");
  } catch (e) {
    sendError.value = e instanceof Error ? e.message : String(e);
  } finally {
    sending.value = false;
  }
}
/** Closing with an original still here throws it away; the server would after a day. */
watch(() => props.open, (on) => (on ? void load() : (run++, dropFile())));
onBeforeUnmount(dropFile);
</script>

<template>
  <Drawer :open="open" title="Post to YouTube" :subtitle="twin?.title ?? state?.channel?.title ?? state?.copy?.channel" :locked="sending" @close="emit('close')">
    <div class="grid grid-cols-[minmax(0,1fr)] gap-4">
      <div class="flex items-center gap-3">
        <img v-if="info.thumbnail" :src="info.thumbnail" alt="" class="h-20 max-w-32 shrink-0 rounded-sm bg-black object-contain" />
        <div class="min-w-0">
          <p class="line-clamp-2 text-body font-medium wrap-anywhere">{{ info.title }}</p>
          <p class="tnum mt-0.5 text-cap text-fg-3">{{ info.about }}</p>
          <template v-if="form">
            <p v-if="fileLine" class="tnum mt-0.5 text-cap text-fg-2">{{ fileLine }}</p>
            <p v-else-if="facebook === null" class="mt-0.5 text-cap text-warn">No file</p>
            <p v-else-if="facebook === undefined && !loadError" class="mt-0.5 text-cap text-fg-3">Checking Facebook's copy…</p>
          </template>
        </div>
      </div>

      <p v-if="loadError" role="alert" class="text-small text-bad">
        {{ loadError }} <button type="button" class="font-medium text-accent hover:underline max-md:min-h-[44px]" @click="state ? checkFacebook() : load()">Try again</button>
      </p>
      <div v-if="!state && !loadError" class="grid gap-4" aria-hidden="true"><span class="bone h-14" /><span class="bone h-28" /><span class="bone h-14" /></div>

      <YouTubeCopyStatus v-else-if="state && !form" bare :page-id="video.pageId" :video="video" @state="(s) => ((state = s), emit('changed'))" @send="((again = true), !state.original && checkFacebook())" />

      <template v-else-if="form">
        <fieldset v-if="facebook" class="min-w-0">
          <legend class="label">File to send</legend>
          <label v-for="o in [{ value: 'facebook' as const, label: 'Facebook\'s copy', hint: 'Already compressed, so it can look softer.' }, { value: 'upload' as const, label: 'Upload the original', hint: 'Best quality, if you still have the file.' }]" :key="o.value" class="flex cursor-pointer gap-2 py-1 text-small max-md:min-h-[44px] max-md:text-body">
            <input v-model="wanted" type="radio" :name="`${id}-file`" :value="o.value" class="mt-1 self-start accent-[var(--color-accent)]" />
            <span>{{ o.label }}<span class="block text-cap text-fg-3">{{ o.hint }}</span></span>
          </label>
        </fieldset>
        <div v-if="source === 'upload' && facebook !== undefined" :class="facebook === null && !file && 'notice notice-warn'">
          <p v-if="facebook === null && !file" class="mb-2">Facebook doesn't offer this video's file. Choose the original to continue.</p>
          <div v-if="file" class="grid gap-1.5 text-small">
            <p class="flex items-center gap-2">
              <Icon name="film" class="shrink-0 text-fg-3" /><span class="min-w-0 flex-1 truncate">{{ file.name }}</span>
              <span v-if="!file.error" class="tnum shrink-0 text-fg-2">{{ file.done ? "Uploaded" : `${Math.floor(file.progress)}%` }}</span>
              <button type="button" class="btn btn-ghost size-8 shrink-0 p-0 max-md:size-[44px]" aria-label="Remove the file" @click="dropFile"><Icon name="x" /></button>
            </p>
            <span v-if="!file.done && !file.error" class="block h-1.5 overflow-hidden rounded-full bg-hover" role="progressbar" aria-label="Uploading the original" :aria-valuenow="Math.round(file.progress)" aria-valuemin="0" aria-valuemax="100">
              <span class="block h-full rounded-full bg-accent transition-[width] duration-500 motion-reduce:transition-none" :style="{ width: `${file.progress}%` }" />
            </span>
            <p v-if="file.error" role="alert" class="text-bad">{{ file.error }}</p>
          </div>
          <button v-if="!file || file.error" type="button" class="btn btn-secondary max-md:min-h-[44px]" :class="file && 'mt-2'" @click="picker?.click()"><Icon name="upload" /> Choose the original</button>
          <input ref="picker" type="file" accept="video/mp4,.mp4" class="hidden" @change="choose" />
        </div>
        <label class="block"><span class="label">YouTube title</span><input v-model="title" class="field" autocomplete="off" :maxlength="TITLE_MAX * 2" /></label>
        <label class="block"><span class="label">YouTube description</span><textarea v-model="description" rows="4" class="field resize-y" /></label>
        <YouTubeChoicesFields :choices="choices" :disabled="sending" @change="choices = $event" />
        <p class="text-cap text-fg-3">Your subscribers aren't notified.</p>
        <YouTubeNotice />
        <p v-if="sendError" role="alert" class="text-small text-bad">{{ sendError }}</p>
      </template>
    </div>
    <template v-if="form" #footer>
      <p class="min-w-0 flex-1 self-center text-cap text-fg-3 max-md:basis-full" aria-live="polite">{{ problem }}</p>
      <button type="button" class="btn btn-ghost max-md:min-h-[44px]" :disabled="sending" @click="emit('close')">Cancel</button>
      <button type="button" class="btn btn-primary max-md:min-h-[44px] max-md:flex-1" :disabled="sending || !!problem" @click="send">
        <span v-if="sending" class="spinner" aria-hidden="true" /> Upload to YouTube
      </button>
    </template>
  </Drawer>
</template>

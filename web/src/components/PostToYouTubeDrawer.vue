<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { useFileToSend } from "../composables/useFileToSend";
import { useYouTubeWords } from "../composables/useYouTubeWords";
import { whenShort } from "../format";
import { youtubeApi, type LaterState, type Posted, type Twin, type YouTubeChoices } from "../lib/youtubeApi";
import { useYouTubeStore } from "../stores/youtube";
import Drawer from "./Drawer.vue";
import FileToSend from "./FileToSend.vue";
import WhenToPost from "./WhenToPost.vue";
import YouTubeChoicesFields from "./YouTubeChoicesFields.vue";
import YouTubeCopyStatus from "./YouTubeCopyStatus.vue";
import YouTubeNotice from "./YouTubeNotice.vue";
import YouTubeWords from "./YouTubeWords.vue";

/**
 * A video that is already on Facebook, checked and sent to the Page's YouTube channel (Figma 86). It takes the original
 * while that is kept, otherwise Facebook's copy or the original uploaded again. Once sent, it shows how that goes.
 * With a time (Figma 106) it still goes up right away, as private, and YouTube turns it public then.
 */
const props = defineProps<{ open: boolean; /** Opened by the button that sends an ended copy afresh: its reason was read there. */ afresh?: boolean; video: Posted; info: { title: string; text: string; about: string; thumbnail: string | null } }>();
const emit = defineEmits<{ close: []; changed: [] }>();

const state = ref<LaterState | null>(null);
const twin = ref<Twin | null>(null);
const loadError = ref<string | null>(null);
const choices = ref<YouTubeChoices>({ visibility: "private", madeForKids: null, syntheticMedia: null });
const sending = ref(false);
const sendError = ref<string | null>(null);
/** The person asked to send it afresh after it ended without a video on YouTube. */
const again = ref(false);
const mode = ref<"now" | "schedule">("now");
/** As the field holds it, in this browser's time. */
const picked = ref("");
let run = 0;
const files = useFileToSend(youtubeApi, () => props.video, () => state.value?.original ?? null);

const form = computed(() => !!state.value?.canSend && !!twin.value && (!state.value.copy || state.value.copy.status === "cancelled" || again.value));

const words = useYouTubeWords(
  () => (props.open && form.value ? { pageId: props.video.pageId, video: props.video.videoId } : null),
  () => ({ title: props.info.title, text: props.info.text, readable: !!props.info.text.trim(), settled: true }),
);

async function load() {
  const mine = ++run;
  state.value = null;
  twin.value = null;
  loadError.value = sendError.value = null;
  again.value = !!props.afresh;
  mode.value = "now";
  picked.value = "";
  files.reset();
  words.reset();
  try {
    const [s, y] = await Promise.all([youtubeApi.later(props.video), youtubeApi.get(props.video.pageId)]);
    if (mine !== run) return;
    twin.value = y.on && y.channel && !y.channel.needsReconnect ? y.channel : null;
    if (twin.value) {
      const { visibility, madeForKids, syntheticMedia } = twin.value;
      choices.value = { visibility, madeForKids, syntheticMedia };
    }
    state.value = s;
    if (s.canSend && !s.original) void files.checkFacebook();
  } catch (e) {
    if (mine === run) loadError.value = e instanceof Error ? e.message : String(e);
  }
}

const at = computed(() => {
  const d = new Date(picked.value);
  return picked.value && !Number.isNaN(d.getTime()) ? d.toISOString() : null;
});
/** The server checks the same (youtube/later.ts). */
const timeProblem = computed(() => {
  if (mode.value === "now") return null;
  if (!at.value) return "Pick a date and time.";
  const ahead = Date.parse(at.value) - Date.now();
  return ahead < 11 * 60_000 || ahead > 29 * 24 * 3600_000 ? "Pick a time from 11 minutes to 29 days ahead." : null;
});
const button = computed(() => (mode.value === "now" ? "Upload to YouTube" : at.value ? `Schedule for ${whenShort(at.value)}` : "Schedule"));

const problem = computed(() => {
  if (files.problem) return files.problem;
  return words.problem(choices.value) ?? timeProblem.value;
});

async function send() {
  if (sending.value || problem.value || !twin.value) return;
  sending.value = true;
  sendError.value = null;
  try {
    const { visibility, madeForKids, syntheticMedia } = choices.value;
    await youtubeApi.send(props.video, {
      channelId: twin.value.id, title: words.title.value.trim(), description: words.fullDescription.value, tags: words.tags.value, visibility,
      madeForKids: madeForKids!, syntheticMedia: syntheticMedia!, ...files.chosen(), ...(mode.value === "schedule" ? { publishAt: at.value! } : {}),
    });
    files.handedOver();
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
watch(() => props.open, (on) => (on ? void load() : (run++, files.drop())));
onBeforeUnmount(files.drop);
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
            <p v-if="files.line" class="tnum mt-0.5 text-cap text-fg-2">{{ files.line }}</p>
            <p v-else-if="files.facebook === null" class="mt-0.5 text-cap text-warn">No file</p>
            <p v-else-if="files.facebook === undefined && !files.error" class="mt-0.5 text-cap text-fg-3">Checking Facebook's copy…</p>
          </template>
        </div>
      </div>

      <p v-if="loadError || files.error" role="alert" class="text-small text-bad">
        {{ loadError ?? files.error }} <button type="button" class="font-medium text-accent hover:underline max-md:min-h-[44px]" @click="state ? files.checkFacebook() : load()">Try again</button>
      </p>
      <div v-if="!state && !loadError" class="grid gap-4" aria-hidden="true"><span class="bone h-14" /><span class="bone h-28" /><span class="bone h-14" /></div>

      <YouTubeCopyStatus v-else-if="state && !form" bare :page-id="video.pageId" :video="video" @state="(s) => ((state = s), emit('changed'))" @send="((again = true), !state.original && files.checkFacebook())" />

      <template v-else-if="form">
        <FileToSend :files="files" />
        <YouTubeWords :words="words" posted :disabled="sending" />
        <WhenToPost v-model:mode="mode" v-model:picked="picked" :page-id="video.pageId" :disabled="sending" />
        <p v-if="mode === 'schedule'" class="text-cap text-fg-3">Uploads now as private. YouTube makes it public at this time.</p>
        <YouTubeChoicesFields :choices="choices" :disabled="sending" :scheduled="mode === 'schedule'" @change="choices = $event" />
        <p class="text-cap text-fg-3">Your subscribers aren't notified.</p>
        <YouTubeNotice />
        <p v-if="sendError" role="alert" class="text-small text-bad">{{ sendError }}</p>
      </template>
    </div>
    <template v-if="form" #footer>
      <p class="min-w-0 flex-1 self-center text-cap text-fg-3 max-md:basis-full" aria-live="polite">{{ problem }}</p>
      <button type="button" class="btn btn-ghost max-md:min-h-[44px]" :disabled="sending" @click="emit('close')">Cancel</button>
      <button type="button" class="btn btn-primary max-md:min-h-[44px] max-md:flex-1" :disabled="sending || !!problem" @click="send">
        <span v-if="sending" class="spinner" aria-hidden="true" /> {{ button }}
      </button>
    </template>
  </Drawer>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useFileToSend } from "../composables/useFileToSend";
import { useInstagramWords } from "../composables/useInstagramWords";
import { bytes, toLocalInput, whenShort } from "../format";
import { captionProblem, instagramApi, MAX_BYTES, type InstagramCopy, type InstagramLater, type OfMovie, type Posted } from "../lib/instagramApi";
import { useInstagramStore } from "../stores/instagram";
import Drawer from "./Drawer.vue";
import FileToSend from "./FileToSend.vue";
import InstagramCaption from "./InstagramCaption.vue";
import InstagramCopyStatus from "./InstagramCopyStatus.vue";
import MadeWithAi from "./MadeWithAi.vue";
import WhenToPost from "./WhenToPost.vue";

/**
 * A video that is already on Facebook, checked and sent to the Page's Instagram account as a Reel (Figma 101 C). It takes
 * the original while that is kept, otherwise Facebook's copy or the original uploaded again. It goes now or at a chosen
 * time (Figma 103 A); until then `change` opens it again, also for a movie on Instagram alone. Once sent, it shows how that goes.
 */
const props = defineProps<{ open: boolean; /** Opened by the button that sends an ended copy afresh: its reason was read there. */ afresh?: boolean; /** Opened to change what waits for its time. */ change?: boolean; /** The movie isn't on Facebook. */ only?: boolean; video: Posted | OfMovie; info: { title: string; text: string; about: string; thumbnail: string | null } }>();
const emit = defineEmits<{ close: []; changed: [] }>();

const state = ref<InstagramLater | null>(null);
const loadError = ref<string | null>(null);
const caption = ref("");
const aiGenerated = ref<boolean | null>(null);
const sending = ref(false);
const sendError = ref<string | null>(null);
/** The person asked to send it afresh after it ended without a Reel. */
const again = ref(false);
/** The one that waits for its time is being changed. */
const editing = ref(false);
const mode = ref<"now" | "schedule">("now");
const picked = ref("");
let run = 0;

const movieId = computed(() => ("movieId" in props.video ? props.video.movieId : undefined));
const posted = computed(() => ("videoId" in props.video ? props.video : null));
/** A movie on Instagram alone is only changed here, never sent. */
const ofMovie = (copy: InstagramCopy | null): InstagramLater => ({
  copy,
  account: copy && { id: "", username: copy.account, needsReconnect: copy.hold === "reconnect", aiGenerated: copy.aiGenerated },
  original: null,
  unfit: null,
  canSend: false,
});

const files = useFileToSend(instagramApi, () => props.video as Posted, () => state.value?.original ?? null, { bytes: MAX_BYTES, say: "over Instagram's 300 MB" });
const form = computed(() => {
  const s = state.value;
  if (editing.value) return true;
  return !!s?.canSend && !!s.account && !s.account.needsReconnect && !s.unfit && (!s.copy || s.copy.status === "cancelled" || again.value);
});
const username = computed(() => state.value?.account?.username ?? state.value?.copy?.account);

/** AI writes the caption when asked (Figma 102 A). */
const words = useInstagramWords(
  () => (props.open && form.value ? { pageId: props.video.pageId, movie: movieId.value, video: posted.value?.videoId } : null),
  () => ({ title: props.info.title, text: props.info.text, readable: !!props.info.text.trim() }),
  { get: () => caption.value, set: (v) => (caption.value = v), follows: () => caption.value === props.info.text, settled: () => editing.value },
);

async function load() {
  const mine = ++run;
  state.value = null;
  loadError.value = sendError.value = null;
  again.value = !!props.afresh;
  editing.value = false;
  mode.value = "now";
  picked.value = "";
  caption.value = props.info.text;
  files.reset();
  try {
    const s = movieId.value ? ofMovie((await instagramApi.copy(movieId.value)).copy) : await instagramApi.later(posted.value!);
    if (mine !== run) return;
    aiGenerated.value = s.account?.aiGenerated ?? null;
    state.value = s;
    if (props.change) edit();
  } catch (e) {
    if (mine === run) loadError.value = e instanceof Error ? e.message : String(e);
  }
}
function edit() {
  const c = state.value?.copy;
  if (!c?.canChange) return; // it has started meanwhile: how it goes is shown instead
  editing.value = true;
  caption.value = c.caption;
  aiGenerated.value = c.aiGenerated;
  mode.value = "schedule";
  picked.value = toLocalInput(c.publishAt!);
}
const at = computed(() => {
  const d = new Date(picked.value);
  return picked.value && !Number.isNaN(d.getTime()) ? d.toISOString() : null;
});
/** The server checks the same (instagram/schedule.ts). */
const timeProblem = computed(() => {
  if (mode.value === "now") return null;
  if (!at.value) return "Pick a date and time.";
  // A time that was already chosen may stay, however close it is.
  if (editing.value && picked.value === toLocalInput(state.value!.copy!.publishAt!)) return null;
  const ahead = Date.parse(at.value) - Date.now();
  return ahead < 11 * 60_000 || ahead > 29 * 24 * 3600_000 ? "Pick a time from 11 minutes to 29 days ahead." : null;
});
const button = computed(() => (mode.value === "now" ? "Post to Instagram" : editing.value ? "Save changes" : at.value ? `Schedule for ${whenShort(at.value)}` : "Schedule"));
const note = computed(() => {
  if (mode.value === "now") return "Goes up as a Reel, with this video's thumbnail as its cover. Instagram doesn't allow changing the caption or cover after posting.";
  return editing.value ? "Can be changed until it starts uploading." : "Goes up within about 10 minutes of this time. After that, Instagram doesn't allow changing the caption or cover.";
});
const fileLine = computed(() => {
  if (!editing.value) return files.line;
  const { copy, original } = state.value!;
  if (copy!.source === "stored") return `Original file${original ? ` · ${bytes(original.bytes)}` : ""}`;
  return copy!.source === "facebook" ? "Facebook's copy" : "Your original";
});
/** Whichever way the details come up: opened, asked for afresh, or after stopping the last one. */
watch(form, (on) => on && !editing.value && !state.value?.original && void files.checkFacebook());

const problem = computed(() => (editing.value ? null : files.problem) ?? words.problem.value ?? captionProblem(caption.value) ?? (aiGenerated.value === null ? "Answer “Made or changed with AI?”." : null) ?? timeProblem.value);
async function send() {
  if (sending.value || problem.value || !state.value?.account) return;
  sending.value = true;
  sendError.value = null;
  try {
    const said = { caption: caption.value.trim(), aiGenerated: aiGenerated.value! };
    if (editing.value) {
      const kept = mode.value === "schedule" && picked.value === toLocalInput(state.value.copy!.publishAt!);
      const to = { ...said, ...(kept ? {} : { publishAt: mode.value === "now" ? null : at.value }) };
      await (movieId.value ? instagramApi.changeMovie(movieId.value, to) : instagramApi.change(posted.value!, to));
    } else {
      await instagramApi.send(posted.value!, { accountId: state.value.account.id, ...said, ...files.chosen(), ...(mode.value === "schedule" ? { publishAt: at.value! } : {}) });
      files.handedOver();
    }
    void useInstagramStore().check();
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
/** Its address opens it with the page (Content › Scheduled), so it may start open. */
onMounted(() => props.open && void load());
onBeforeUnmount(files.drop);
</script>

<template>
  <Drawer :open="open" :title="editing ? 'Change Instagram post' : 'Post to Instagram'" :subtitle="username ? `@${username}` : undefined" :locked="sending" @close="emit('close')">
    <div class="grid grid-cols-[minmax(0,1fr)] gap-4">
      <div class="flex items-center gap-3">
        <img v-if="info.thumbnail" :src="info.thumbnail" alt="" class="h-20 max-w-32 shrink-0 rounded-sm bg-black object-contain" />
        <div class="min-w-0">
          <p class="line-clamp-2 text-body font-medium wrap-anywhere">{{ info.title }}</p>
          <p class="tnum mt-0.5 text-cap text-fg-3">{{ info.about }}</p>
          <template v-if="form">
            <p v-if="fileLine" class="tnum mt-0.5 text-cap text-fg-2">{{ fileLine }}</p>
            <p v-else-if="files.facebook === null" class="mt-0.5 text-cap text-warn">No file</p>
            <p v-else-if="files.facebook === undefined && !files.error" class="mt-0.5 text-cap text-fg-3">Checking Facebook's copy…</p>
          </template>
        </div>
      </div>

      <p v-if="loadError || files.error" role="alert" class="text-small text-bad">
        {{ loadError ?? files.error }} <button type="button" class="font-medium text-accent hover:underline max-md:min-h-[44px]" @click="state ? files.checkFacebook() : load()">Try again</button>
      </p>
      <div v-if="!state && !loadError" class="grid gap-4" aria-hidden="true"><span class="bone h-28" /><span class="bone h-14" /></div>

      <InstagramCopyStatus v-else-if="state && !form" bare :title="info.title" :page-id="video.pageId" :video="posted" :batch-id="movieId" :only="!posted && only" @state="(s) => ((state = s), emit('changed'))" @send="again = true" @change="edit" />

      <template v-else-if="form">
        <FileToSend v-if="!editing" :files="files" />
        <InstagramCaption :words="words" :posted="!!posted" :disabled="sending" />
        <MadeWithAi :value="aiGenerated" :disabled="sending" @change="aiGenerated = $event" />
        <WhenToPost v-model:mode="mode" v-model:picked="picked" :page-id="video.pageId" :disabled="sending" />
        <p class="text-cap text-fg-3">{{ note }}</p>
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

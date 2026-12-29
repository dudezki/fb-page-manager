<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from "vue";
import { tryingAgain, when, whenShort } from "../format";
import { isAway, onBack } from "../lib/attention";
import { instagramApi, type InstagramCopy, type InstagramLater, type Posted } from "../lib/instagramApi";
import { useInstagramStore } from "../stores/instagram";
import Icon from "./Icon.vue";
import Modal from "./Modal.vue";

/**
 * How a video's Instagram copy is getting on: one line of status and at most one action (Figma 95 D). One that is live on
 * Facebook (`video`) can also be sent from here (Figma 101 C), and changed, sent or cancelled while it waits for its time (Figma 103 C); without that, a movie with no copy shows nothing. `bare`:
 * inside a drawer that already names the account. `only`: on the page of a movie that isn't on Facebook, where it shows
 * nothing but a Reel sent to Instagram alone (Figma 108).
 */
const props = defineProps<{ batchId?: string; batchStatus?: string; pageId: string | null; video?: Posted | null; bare?: boolean; only?: boolean; /** What the video is called, for the questions. */ title?: string }>();
const emit = defineEmits<{ send: []; change: []; state: [s: InstagramLater] }>();
const later = ref<InstagramLater | null>(null);
const copy = ref<InstagramCopy | null>(null);
const busy = ref(false);
const error = ref<string | null>(null);
let timer: ReturnType<typeof setTimeout> | undefined;

const moving = computed(() => !!copy.value && ["waiting", "uploading", "processing"].includes(copy.value.status));
const line = computed(() => {
  const c = copy.value!;
  switch (c.status) {
    case "waiting":
      if (c.waitsFor === "facebook") return "Waits for Facebook to accept the video.";
      if (c.waitsFor === "time") return `Goes to Instagram${props.only ? " only," : ""} ${when(c.publishAt!)}.`;
      return "Starts within a few minutes.";
    case "uploading":
      return `Uploading to Instagram, ${Math.floor((c.progress ?? 0) * 100)}%.`;
    case "processing":
      return "Instagram is preparing the Reel.";
    case "cancelled":
      return "Stopped. Nothing was posted to Instagram.";
    case "done":
      return "On Instagram.";
    default:
      return "";
  }
});
/** Trying again keeps the details; otherwise it is sent afresh. */
/** It was given a time and hasn't started. */
const planned = computed(() => copy.value?.status === "waiting" && !!copy.value.publishAt);
const offer = computed(() => !!later.value?.canSend && !!later.value.account && !copy.value?.canRetry);
/** Whichever way it is found, by the video on Facebook or by the movie here. */
const key = computed(() => (props.video ? `${props.video.pageId}/${props.video.videoId}` : props.batchId!));
const ask = async (byVideo: (v: Posted) => Promise<InstagramLater>, byMovie: (id: string) => Promise<{ copy: InstagramCopy | null }>) => {
  if (!props.video) return { later: null, copy: (await byMovie(props.batchId!)).copy };
  const s = await byVideo(props.video);
  return { later: s, copy: s.copy };
};
function show(s: { later: InstagramLater | null; copy: InstagramCopy | null }) {
  copy.value = s.copy;
  later.value = s.later;
  if (s.later) emit("state", s.later);
}
const until = (iso: string) => new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" });
const poll = () => {
  clearTimeout(timer);
  if (moving.value) timer = setTimeout(() => !isAway() && void load(), copy.value?.status === "uploading" ? 4_000 : 30_000);
};
async function load() {
  const id = key.value;
  try {
    const s = await ask(instagramApi.later, instagramApi.copy);
    if (id !== key.value) return;
    show(s);
    error.value = null;
  } catch (e) {
    if (id === key.value) error.value = e instanceof Error ? e.message : String(e);
  }
  poll();
}
watch(key, () => ((copy.value = null), (later.value = null)));
watch(() => [key.value, props.batchStatus], load, { immediate: true });
/** What is on screen: nothing until there is something to say. */
const shown = computed(() => (props.only ? !!copy.value?.alone : !!copy.value || offer.value));
defineExpose({ load, copy, visible: computed(() => shown.value || !!error.value) });
const stopOnBack = onBack(() => moving.value && void load());
onUnmounted(() => {
  clearTimeout(timer);
  stopOnBack();
});

async function act(work: () => ReturnType<typeof ask>) {
  busy.value = true;
  error.value = null;
  try {
    show(await work());
    void useInstagramStore().check();
    poll();
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    busy.value = false;
  }
}
/** What is being asked: to send it now, or to cancel it. */
const asking = ref<"now" | "cancel" | null>(null);
const asked = ref<"now" | "cancel">("now"); // the words stay while the dialog fades
const askFirst = (what: "now" | "cancel") => (asking.value = asked.value = what);
const name = computed(() => props.title || "this video");
async function yes() {
  const what = asked.value;
  await act(() => ask(what === "now" ? (v) => instagramApi.change(v, { publishAt: null }) : instagramApi.cancelVideo, what === "now" ? (id) => instagramApi.changeMovie(id, { publishAt: null }) : instagramApi.cancel));
  asking.value = null;
}
const stop = () => planned.value ? void askFirst("cancel") : confirm(`Stop posting this video to Instagram? ${props.only ? "The movie stays in Content." : "The Facebook post stays as it is."}`) && void act(() => ask(instagramApi.cancelVideo, instagramApi.cancel));
const retry = () => act(() => ask(instagramApi.retryVideo, instagramApi.retry));
</script>

<template>
  <section v-if="shown" aria-label="Instagram" class="flex flex-col" :class="only ? 'panel gap-2.5 p-4' : bare ? 'gap-2' : 'gap-2 py-4'">
    <h2 v-if="!bare" class="font-semibold wrap-anywhere" :class="only ? 'text-section' : 'text-body'">Instagram <span class="ml-1 text-cap font-normal text-fg-3">@{{ copy?.account ?? later?.account?.username }}</span></h2>
    <div v-if="copy" aria-live="polite" class="max-w-[75ch] space-y-1 text-small">
      <template v-if="copy.error">
        <p class="wrap-anywhere text-bad">{{ copy.error }}</p>
        <p v-if="copy.retryAt && !copy.hold" class="text-fg-2">{{ tryingAgain(copy.retryAt) }}</p>
      </template>
      <p v-if="copy.hold === 'off'" class="text-warn">On hold: Instagram is switched off for this workspace.</p>
      <p v-else-if="copy.hold" class="text-warn">
        On hold: reconnect the Page to post this.
      </p>
      <p v-else-if="!copy.error" class="text-fg-2">{{ copy.note && moving ? copy.note : line }}</p>
      <p v-if="copy.note && !moving" class="text-warn">{{ copy.note }}</p>
      <p v-if="only && copy.canStop" class="text-cap text-fg-3">Replacing the video stops this Reel.</p>
      <p v-if="error" role="alert" class="text-bad">{{ error }}</p>
    </div>
    <button v-if="offer && copy?.needsOriginal" type="button" class="btn btn-secondary self-start max-md:min-h-[44px]" aria-haspopup="dialog" @click="emit('send')">Upload the original</button>
    <template v-else-if="offer">
      <p v-if="later!.unfit" class="max-w-[75ch] text-small text-fg-2">{{ later!.unfit }}</p>
      <p v-else-if="later!.account!.needsReconnect" class="text-small text-warn">
        The Page needs to be reconnected before it can post to Instagram.
        <RouterLink :to="{ name: 'settings-page', params: { pageId: pageId ?? '' }, hash: '#instagram' }" class="font-medium underline">Open settings</RouterLink>
      </p>
      <template v-else>
        <p class="text-small text-fg-2">{{ later!.original ? `Your original file is kept until ${until(later!.original.until)}.` : "Facebook's copy can be sent." }}</p>
        <button type="button" class="btn btn-secondary self-start max-md:min-h-[44px]" aria-haspopup="dialog" @click="emit('send')"><Icon name="send" /> Post to Instagram</button>
      </template>
    </template>
    <div v-if="copy && (copy.url || copy.canStop || copy.canRetry)" class="flex flex-wrap items-center gap-2">
      <RouterLink v-if="copy.hold === 'reconnect'" :to="{ name: 'settings-page', params: { pageId: copy.pageId }, hash: '#instagram' }" class="btn btn-secondary max-md:min-h-[44px]">Open settings</RouterLink>
      <template v-else-if="copy.canChange && !copy.hold">
        <button type="button" class="btn btn-secondary max-md:min-h-[44px]" :disabled="busy" aria-haspopup="dialog" @click="emit('change')">Change</button>
        <button type="button" class="btn btn-secondary max-md:min-h-[44px]" :disabled="busy" aria-haspopup="dialog" @click="askFirst('now')">Post now</button>
      </template>
      <a v-if="copy.url" :href="copy.url" target="_blank" rel="noopener noreferrer" class="btn btn-secondary max-md:min-h-[44px]">View on Instagram <Icon name="arrow-up-right" /></a>
      <button v-if="copy.canRetry" type="button" class="btn btn-secondary max-md:min-h-[44px]" :disabled="busy" @click="retry"><Icon name="refresh" /> Try again</button>
      <button v-else-if="copy.canStop" type="button" class="btn btn-ghost text-bad max-md:min-h-[44px]" :class="{ '-ml-3': !copy.hold && !copy.canChange }" :disabled="busy" @click="stop">{{ planned ? "Cancel post" : "Stop Instagram post" }}</button>
    </div>
    <!-- The button is the confirmation. -->
    <Modal v-slot="{ titleId }" :open="!!asking" title="Instagram post" width="440px" :locked="busy" @close="asking = null">
      <div v-if="copy" class="p-5">
        <h2 :id="titleId" class="text-section font-semibold wrap-anywhere">{{ asked === "now" ? `Post “${name}” to Instagram now?` : `Cancel “${name}” on Instagram?` }}</h2>
        <p v-if="asked === 'now'" class="mt-2 text-small text-fg-2">It goes up on @{{ copy.account }} right away<template v-if="copy.publishAt"> instead of {{ whenShort(copy.publishAt) }}</template>.</p>
        <p v-else class="mt-2 text-small text-fg-2">It won't go up<template v-if="copy.publishAt"> on {{ whenShort(copy.publishAt) }}</template>. {{ only ? "The movie stays in Content." : "The Facebook post stays." }}</p>
        <div class="mt-5 flex justify-end gap-2 max-md:[&>button]:min-h-[44px] max-md:[&>button]:flex-1">
          <template v-if="asked === 'now'">
            <button type="button" class="btn btn-secondary" data-autofocus :disabled="busy" @click="asking = null">Cancel</button>
            <button type="button" class="btn btn-primary" :disabled="busy" @click="yes">Post now</button>
          </template>
          <template v-else>
            <button type="button" class="btn btn-ghost" data-autofocus :disabled="busy" @click="asking = null">Keep it</button>
            <button type="button" class="btn bg-bad font-medium text-app hover:brightness-110" :disabled="busy" @click="yes">Cancel Instagram post</button>
          </template>
        </div>
      </div>
    </Modal>
  </section>
  <p v-else-if="error" role="alert" class="text-small text-bad" :class="!only && 'py-4'">
    {{ only ? "Couldn't check for a Reel on Instagram." : "Couldn't check for an Instagram copy." }} <button type="button" class="font-medium text-accent hover:underline max-md:min-h-11" @click="load">Try again</button>
  </p>
</template>

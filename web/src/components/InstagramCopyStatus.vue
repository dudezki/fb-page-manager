<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from "vue";
import { when } from "../format";
import { isAway, onBack } from "../lib/attention";
import { instagramApi, type InstagramCopy, type InstagramLater, type Posted } from "../lib/instagramApi";
import { useInstagramStore } from "../stores/instagram";
import Icon from "./Icon.vue";

/**
 * How a video's Instagram copy is getting on: one line of status and at most one action (Figma 95 D). One that is live on
 * Facebook (`video`) can also be sent from here (Figma 101 C); without that, a movie with no copy shows nothing. `bare`:
 * inside a drawer that already names the account.
 */
const props = defineProps<{ batchId?: string; batchStatus?: string; pageId: string | null; video?: Posted | null; bare?: boolean }>();
const emit = defineEmits<{ send: []; state: [s: InstagramLater] }>();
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
      if (c.waitsFor === "time") return `Page Manager posts it ${when(c.publishAt!)}, within about 5 minutes.`;
      return "Starts within a few minutes.";
    case "uploading":
      return "Uploading to Instagram.";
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
  if (moving.value) timer = setTimeout(() => !isAway() && void load(), 30_000);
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
defineExpose({ load });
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
const stop = () => confirm("Stop posting this video to Instagram? The Facebook post stays as it is.") && void act(() => ask(instagramApi.cancelVideo, instagramApi.cancel));
const retry = () => act(() => ask(instagramApi.retryVideo, instagramApi.retry));
</script>

<template>
  <section v-if="copy || offer" aria-label="Instagram" class="flex flex-col gap-2" :class="!bare && 'py-4'">
    <h2 v-if="!bare" class="text-body font-semibold">Instagram <span class="ml-1 text-cap font-normal text-fg-3">@{{ copy?.account ?? later?.account?.username }}</span></h2>
    <div v-if="copy" aria-live="polite" class="max-w-[75ch] space-y-1 text-small">
      <p v-if="copy.error" class="text-bad">{{ copy.error }}</p>
      <p v-else-if="copy.hold === 'off'" class="text-warn">On hold: Instagram is switched off for this workspace.</p>
      <p v-else-if="copy.hold" class="text-warn">
        On hold: the Page needs to be reconnected before {{ when(copy.keepUntil) }}.
        <RouterLink v-if="pageId" :to="{ name: 'settings-page', params: { pageId }, hash: '#instagram' }" class="font-medium underline">Open settings</RouterLink>
      </p>
      <p v-else class="text-fg-2">{{ copy.note && moving ? copy.note : line }}</p>
      <p v-if="copy.note && !moving" class="text-warn">{{ copy.note }}</p>
      <p v-if="error" role="alert" class="text-bad">{{ error }}</p>
    </div>
    <template v-if="offer">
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
    <div v-if="copy && (copy.url || copy.canStop || copy.canRetry)" class="flex flex-wrap gap-2">
      <a v-if="copy.url" :href="copy.url" target="_blank" rel="noopener noreferrer" class="btn btn-secondary">View on Instagram <Icon name="arrow-up-right" /></a>
      <button v-if="copy.canRetry" type="button" class="btn btn-secondary" :disabled="busy" @click="retry"><Icon name="refresh" /> Try again</button>
      <button v-else-if="copy.canStop" type="button" class="btn btn-ghost -ml-3 text-bad" :disabled="busy" @click="stop">Stop Instagram post</button>
    </div>
  </section>
  <p v-else-if="error" role="alert" class="py-4 text-small text-bad">
    Couldn't check for an Instagram copy. <button type="button" class="font-medium text-accent hover:underline max-md:min-h-11" @click="load">Try again</button>
  </p>
</template>

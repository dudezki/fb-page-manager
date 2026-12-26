<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from "vue";
import { when } from "../format";
import { isAway, onBack } from "../lib/attention";
import { instagramApi, type InstagramCopy } from "../lib/instagramApi";
import Icon from "./Icon.vue";

/** How a movie's Instagram copy is getting on: one line of status and at most one action (Figma 95 D). Shows nothing without a copy. */
const props = defineProps<{ batchId: string; batchStatus?: string; pageId: string | null }>();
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
const poll = () => {
  clearTimeout(timer);
  if (moving.value) timer = setTimeout(() => !isAway() && void load(), 30_000);
};
async function load() {
  const id = props.batchId;
  try {
    const r = await instagramApi.copy(id);
    if (id !== props.batchId) return;
    copy.value = r.copy;
    error.value = null;
  } catch (e) {
    if (id === props.batchId) error.value = e instanceof Error ? e.message : String(e);
  }
  poll();
}
watch(() => props.batchId, () => (copy.value = null));
watch(() => [props.batchId, props.batchStatus], load, { immediate: true });
const stopOnBack = onBack(() => moving.value && void load());
onUnmounted(() => {
  clearTimeout(timer);
  stopOnBack();
});

async function act(work: (id: string) => Promise<{ copy: InstagramCopy | null }>) {
  busy.value = true;
  error.value = null;
  try {
    copy.value = (await work(props.batchId)).copy;
    poll();
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    busy.value = false;
  }
}
const stop = () => confirm("Stop posting this video to Instagram? The Facebook post stays as it is.") && void act(instagramApi.cancel);
</script>

<template>
  <section v-if="copy" aria-label="Instagram" class="flex flex-col gap-2 py-4">
    <h2 class="text-body font-semibold">Instagram <span class="ml-1 text-cap font-normal text-fg-3">@{{ copy.account }}</span></h2>
    <div aria-live="polite" class="max-w-[75ch] space-y-1 text-small">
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
    <div v-if="copy.url || copy.canStop || copy.canRetry" class="flex flex-wrap gap-2">
      <a v-if="copy.url" :href="copy.url" target="_blank" rel="noopener noreferrer" class="btn btn-secondary">View on Instagram <Icon name="arrow-up-right" /></a>
      <button v-if="copy.canRetry" type="button" class="btn btn-secondary" :disabled="busy" @click="act(instagramApi.retry)"><Icon name="refresh" /> Try again</button>
      <button v-else-if="copy.canStop" type="button" class="btn btn-ghost -ml-3 text-bad" :disabled="busy" @click="stop">Stop Instagram post</button>
    </div>
  </section>
  <p v-else-if="error" role="alert" class="py-4 text-small text-bad">
    Couldn't check for an Instagram copy. <button type="button" class="font-medium text-accent hover:underline max-md:min-h-11" @click="load">Try again</button>
  </p>
</template>

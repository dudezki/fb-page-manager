<script setup lang="ts">
import { computed, ref, useId, watch } from "vue";
import { api, type Batch, type VideoKind } from "../api";
import { whenShort } from "../format";
import Drawer from "./Drawer.vue";
import Icon from "./Icon.vue";
import WhenToPost from "./WhenToPost.vue";

/**
 * A video that is already on the Page, posted again as a new post, now or at a time. Two steps, each its own request:
 * the server copies the file into a new movie, then the usual publish call posts it. If posting fails the movie stays
 * in Uploads, so the button tries posting again without a second copy. The first post is not touched.
 */
const props = defineProps<{ open: boolean; pageId: string; video: { id: string; kind: VideoKind }; info: { title: string; text: string; about: string; thumbnail: string | null } }>();
const emit = defineEmits<{ close: []; posted: [batch: Batch] }>();
const id = useId();

const title = ref("");
const caption = ref("");
const mode = ref<"now" | "schedule">("now");
/** As the field holds it, in this browser's time. */
const picked = ref("");
const step = ref<"copying" | "posting" | null>(null);
const error = ref<string | null>(null);
/** The copy, once made: posting again starts from it. */
const movie = ref<Batch | null>(null);
const done = ref<Batch | null>(null);

watch(
  () => props.open,
  (on) => {
    if (!on) return;
    title.value = props.info.title.slice(0, 200);
    caption.value = props.info.text;
    mode.value = "now";
    picked.value = "";
    step.value = error.value = movie.value = done.value = null;
  },
);

const at = computed(() => {
  const d = new Date(picked.value);
  return picked.value && !Number.isNaN(d.getTime()) ? d.toISOString() : null;
});
/** The server checks the same (facebook/publish.ts). */
const problem = computed(() => {
  if (!title.value.trim()) return "Add a title.";
  if (!caption.value.trim()) return "Write a caption.";
  if (mode.value === "now") return null;
  if (!at.value) return "Pick a date and time.";
  const ahead = Date.parse(at.value) - Date.now();
  return ahead < 11 * 60_000 || ahead > 29 * 24 * 3600_000 ? "Pick a time from 11 minutes to 29 days ahead." : null;
});
const button = computed(() => (mode.value === "now" ? "Repost now" : at.value ? `Schedule for ${whenShort(at.value)}` : "Schedule"));
const busy = computed(() => (step.value === "copying" ? "Copying the video…" : step.value === "posting" ? "Posting to Facebook…" : ""));

async function send() {
  if (step.value || problem.value) return;
  error.value = null;
  try {
    if (!movie.value) {
      step.value = "copying";
      movie.value = (await api.repostVideo(props.pageId, props.video.id, { kind: props.video.kind, title: title.value.trim(), caption: caption.value.trim() })).batch;
    }
    step.value = "posting";
    let { batch } = await api.publish(movie.value.id, mode.value, mode.value === "schedule" ? at.value! : undefined, null, null);
    // A regular video goes to Facebook in rounds.
    while (batch.status === "uploading") batch = (await api.continueUpload(batch.id)).batch;
    if (batch.status === "failed") throw new Error(batch.error ?? "Facebook didn't take the video.");
    done.value = batch;
    emit("posted", batch);
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    step.value = null;
  }
}
</script>

<template>
  <Drawer :open="open" title="Repost" subtitle="A new post with the same video" :locked="!!step" @close="emit('close')">
    <div class="grid grid-cols-[minmax(0,1fr)] gap-4">
      <div class="flex items-center gap-3">
        <img v-if="info.thumbnail" :src="info.thumbnail" alt="" class="h-20 max-w-32 shrink-0 rounded-sm bg-black object-contain" />
        <div class="min-w-0">
          <p class="line-clamp-2 text-body font-medium wrap-anywhere">{{ info.title }}</p>
          <p class="tnum mt-0.5 text-cap text-fg-3">{{ info.about }}</p>
        </div>
      </div>

      <p v-if="done" role="status" class="flex items-start gap-2 text-body">
        <Icon name="check" class="mt-0.5 shrink-0 text-ok" />
        <span v-if="done.status === 'scheduled' && done.scheduledFor">Scheduled for {{ whenShort(done.scheduledFor) }}.</span>
        <span v-else>Posted. <a v-if="done.fbPermalink" :href="done.fbPermalink" target="_blank" rel="noopener" class="font-medium text-accent hover:underline">See it on Facebook</a></span>
      </p>

      <template v-else>
        <div>
          <label :for="`${id}-title`" class="label">Title</label>
          <input :id="`${id}-title`" v-model="title" type="text" class="field block w-full" maxlength="200" autocomplete="off" :disabled="!!step || !!movie" />
        </div>
        <div>
          <label :for="`${id}-caption`" class="label">Caption</label>
          <textarea :id="`${id}-caption`" v-model="caption" rows="6" class="field block max-h-80 min-h-24 w-full resize-y field-sizing-content" maxlength="10000" :disabled="!!step || !!movie" />
        </div>
        <WhenToPost v-model:mode="mode" v-model:picked="picked" :page-id="pageId" :disabled="!!step" />
        <p class="text-cap text-fg-3">The first post stays as it is.</p>
        <p v-if="error" role="alert" class="text-small text-bad">
          {{ error }}
          <RouterLink v-if="movie" :to="{ name: 'batch', params: { id: movie.id } }" class="font-medium text-accent hover:underline">Open it in Uploads</RouterLink>
        </p>
      </template>
    </div>
    <template #footer>
      <template v-if="done">
        <button type="button" class="btn btn-primary ml-auto max-md:min-h-[44px] max-md:flex-1" @click="emit('close')">Done</button>
      </template>
      <template v-else>
        <p class="min-w-0 flex-1 self-center text-cap text-fg-3 max-md:basis-full" aria-live="polite">{{ busy || problem }}</p>
        <button type="button" class="btn btn-ghost max-md:min-h-[44px]" :disabled="!!step" @click="emit('close')">Cancel</button>
        <button type="button" class="btn btn-primary max-md:min-h-[44px] max-md:flex-1" :disabled="!!step || !!problem" @click="send">
          <span v-if="step" class="spinner" aria-hidden="true" /> {{ button }}
        </button>
      </template>
    </template>
  </Drawer>
</template>

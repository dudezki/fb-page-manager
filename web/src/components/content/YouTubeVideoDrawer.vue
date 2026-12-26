<script setup lang="ts">
import { computed, ref, watch } from "vue";
import type { RouteLocationRaw } from "vue-router";
import { num } from "../../format";
import { bytesOf, DESCRIPTION_MAX_BYTES, TITLE_MAX, VISIBILITIES, visibilityName, youtubeApi, type ChannelVideo, type ChannelVideoDetails } from "../../lib/youtubeApi";
import Drawer from "../Drawer.vue";
import Dropdown from "../Dropdown.vue";
import Icon from "../Icon.vue";
import Modal from "../Modal.vue";
import YouTubeIcon from "../YouTubeIcon.vue";

/**
 * One video of the Page's channel: change its title, description and who can see it, or delete it (Figma 89 C).
 * Everything acts on YouTube alone; the Facebook post, where there is one, is never touched. A channel connected for
 * uploading only can read all of it and is offered one reconnect.
 */
const props = defineProps<{
  pageId: string;
  /** Null closes the drawer. */
  video: ChannelVideo | null;
  channel: string;
  /** "Dec 20, 2026 · 12:08": when it went up and how long it is. */
  when: string;
  thumbnail: string | null;
  /** Where the channel is reconnected. */
  settingsTo: RouteLocationRaw;
  /** The Facebook post of the same video, where it has one. */
  facebook: { is: string; [attr: string]: unknown } | null;
}>();
const emit = defineEmits<{ close: []; changed: [id: string, now: ChannelVideoDetails]; deleted: [id: string]; thumbnail: [video: ChannelVideo] }>();

// The last video stays drawn while the drawer slides away.
const shown = ref<ChannelVideo | null>(null);
const about = ref<{ when: string; thumbnail: string | null; facebook: { is: string; [attr: string]: unknown } | null }>({ when: "", thumbnail: null, facebook: null });
const held = ref<ChannelVideoDetails | null>(null);
const loadError = ref<string | null>(null);
const title = ref("");
const description = ref("");
const visibility = ref<ChannelVideoDetails["visibility"]>("public");
const saving = ref(false);
const saveError = ref<string | null>(null);
const asking = ref(false);
const deleting = ref(false);
const deleteError = ref<string | null>(null);

let visit = 0;
async function load(v: ChannelVideo) {
  const mine = ++visit;
  held.value = loadError.value = saveError.value = null;
  try {
    const d = await youtubeApi.video(props.pageId, v.id);
    if (mine !== visit) return;
    held.value = d;
    title.value = d.title;
    description.value = d.description;
    visibility.value = d.visibility;
  } catch (e) {
    if (mine === visit) loadError.value = e instanceof Error ? e.message : String(e);
  }
}
watch(
  () => props.video,
  (v) => {
    if (!v) return void visit++;
    shown.value = v;
    about.value = { when: props.when, thumbnail: props.thumbnail, facebook: props.facebook };
    asking.value = false;
    void load(v);
  },
  { immediate: true },
);

const changed = computed(() => !!held.value && (title.value.trim() !== held.value.title.trim() || description.value.trim() !== held.value.description.trim() || visibility.value !== held.value.visibility));
/** What YouTube would refuse. The server checks the same. */
const problem = computed(() => {
  if (!title.value.trim()) return "Give the video a title.";
  if ([...title.value.trim()].length > TITLE_MAX) return `The title is over ${TITLE_MAX} characters.`;
  if (bytesOf(description.value.trim()) > DESCRIPTION_MAX_BYTES) return "The description is too long.";
  if (/[<>]/.test(title.value + description.value)) return "YouTube doesn't take < or > in the title or description.";
  return null;
});
const time = (iso: string) => new Date(iso).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
/** A video set to go public later: what the choice does to that time. */
const timed = computed(() => {
  const at = held.value?.publishAt;
  if (!at || Date.parse(at) <= Date.now()) return null;
  return visibility.value === "private" ? `Goes public ${time(at)}.` : `It was set to go public ${time(at)}. Saving makes it ${visibilityName(visibility.value).toLowerCase()} now.`;
});

async function save() {
  const v = shown.value;
  if (!v || !changed.value || problem.value || saving.value) return;
  saving.value = true;
  saveError.value = null;
  try {
    const now = await youtubeApi.changeVideo(props.pageId, v.id, { title: title.value.trim(), description: description.value.trim(), visibility: visibility.value });
    emit("changed", v.id, now);
    emit("close");
  } catch (e) {
    saveError.value = e instanceof Error ? e.message : String(e);
  } finally {
    saving.value = false;
  }
}

const leaves = computed(() => {
  const v = shown.value;
  if (!v) return "";
  const has = [v.views ? `${num(v.views)} ${v.views === 1 ? "view" : "views"}` : null, v.comments ? `${num(v.comments)} ${v.comments === 1 ? "comment" : "comments"}` : null].filter(Boolean);
  return `It leaves ${props.channel} for good${has.length ? `, with its ${has.join(" and ")}` : ""}. This can’t be undone.${v.facebook ? " The Facebook post stays." : ""}`;
});
async function remove() {
  const v = shown.value;
  if (!v || deleting.value) return;
  deleting.value = true;
  deleteError.value = null;
  try {
    await youtubeApi.deleteVideo(props.pageId, v.id);
    asking.value = false;
    emit("deleted", v.id);
    emit("close");
  } catch (e) {
    deleteError.value = e instanceof Error ? e.message : String(e);
  } finally {
    deleting.value = false;
  }
}
const figures = computed(() => [
  { label: "Views", n: shown.value?.views ?? null },
  { label: "Likes", n: shown.value?.likes ?? null },
  { label: "Comments", n: shown.value?.comments ?? null },
]);
</script>

<template>
  <Drawer :open="!!video" :title="shown?.title ?? ''" :subtitle="[channel, about.when].filter(Boolean).join(' · ')" :locked="saving || deleting" @close="emit('close')">
    <template #lead><YouTubeIcon class="mt-1 shrink-0" /></template>
    <template v-if="shown">
      <dl class="grid grid-cols-3 border-b border-line px-5 py-4">
        <div v-for="f in figures" :key="f.label" class="min-w-0">
          <dd class="tnum text-section font-semibold" :class="f.n === null && 'text-fg-3'">{{ f.n === null ? "–" : num(f.n) }}</dd>
          <dt class="text-cap text-fg-3">{{ f.label }}</dt>
        </div>
      </dl>

      <!-- One line and one action -->
      <div v-if="loadError" class="flex flex-col items-start gap-3 px-5 py-5" role="alert">
        <p class="flex items-center gap-2 text-small text-bad"><Icon name="alert" class="shrink-0" /> {{ loadError }}</p>
        <button type="button" class="btn btn-secondary max-md:h-[44px]" @click="load(shown)">Try again</button>
      </div>

      <!-- Placeholders the size of the fields, so nothing jumps -->
      <div v-else-if="!held" class="space-y-4 px-5 py-5" aria-busy="true" aria-label="Loading the video’s details">
        <div><span class="bone block h-3 w-24" /><span class="bone mt-2 block h-[60px] w-full rounded-lg" /></div>
        <div><span class="bone block h-3 w-32" /><span class="bone mt-2 block h-[108px] w-full rounded-lg" /></div>
        <div><span class="bone block h-3 w-24" /><span class="bone mt-2 block h-9 w-full rounded-lg max-md:h-[44px]" /></div>
      </div>

      <!-- Connected for uploading only: everything can be read -->
      <div v-else-if="!held.canChange" class="space-y-4 px-5 py-5">
        <!-- Reconnect is offered only when it would help; otherwise one quiet line, and YouTube Studio below. -->
        <p v-if="!held.canReconnect" class="text-small text-fg-3">Videos can’t be changed or deleted from here yet. Use YouTube Studio.</p>
        <div v-else class="notice notice-warn">
          <p>This channel was connected for uploading only. Reconnect to change or delete videos from here.</p>
          <RouterLink :to="settingsTo" class="btn btn-secondary mt-3 max-md:h-[44px]">Reconnect YouTube</RouterLink>
        </div>
        <div>
          <p class="label">YouTube title</p>
          <p class="mt-1.5 text-small wrap-anywhere text-fg-2">{{ held.title }}</p>
        </div>
        <div v-if="held.description">
          <p class="label">YouTube description</p>
          <p class="mt-1.5 text-small wrap-anywhere whitespace-pre-line text-fg-2">{{ held.description }}</p>
        </div>
        <div>
          <p class="label">Who can see it</p>
          <p class="mt-1.5 text-small text-fg-2">{{ visibilityName(held.visibility) }}</p>
        </div>
        <a :href="`https://studio.youtube.com/video/${encodeURIComponent(shown.id)}/edit`" target="_blank" rel="noopener noreferrer" class="inline-flex min-h-8 items-center gap-1.5 text-small text-accent hover:underline max-md:min-h-[44px]">
          <Icon name="arrow-up-right" :size="14" /> Open in YouTube Studio
        </a>
      </div>

      <form v-else id="youtube-video-form" class="space-y-4 px-5 py-5" @submit.prevent="save">
        <label class="block">
          <span class="label">YouTube title</span>
          <textarea v-model="title" rows="2" class="field mt-1.5 w-full resize-none" :disabled="saving" required />
        </label>
        <label class="block">
          <span class="label">YouTube description</span>
          <textarea v-model="description" rows="4" class="field mt-1.5 w-full" :disabled="saving" />
        </label>
        <div>
          <Dropdown v-model="visibility" :options="VISIBILITIES" label="Who can see it" label-at="above" :disabled="saving" />
          <p v-if="timed" class="mt-1.5 text-cap text-fg-3">{{ timed }}</p>
        </div>
        <div class="flex items-center gap-3">
          <span class="grid h-[54px] w-24 shrink-0 place-items-center overflow-hidden rounded-md bg-app text-fg-3">
            <img v-if="about.thumbnail" :src="about.thumbnail" alt="" referrerpolicy="no-referrer" class="size-full object-cover" />
            <Icon v-else name="image" />
          </span>
          <button type="button" class="btn btn-secondary max-md:h-[44px]" :disabled="saving" @click="emit('thumbnail', shown)">Change thumbnail</button>
        </div>
        <p class="flex flex-wrap gap-x-4 gap-y-1 text-small">
          <a :href="shown.url" target="_blank" rel="noopener noreferrer" class="inline-flex min-h-8 items-center gap-1.5 text-accent hover:underline max-md:min-h-[44px]"><YouTubeIcon :width="14" /> Watch on YouTube</a>
          <component :is="about.facebook.is" v-if="about.facebook" v-bind="about.facebook" class="inline-flex min-h-8 items-center gap-1.5 text-accent hover:underline max-md:min-h-[44px]">
            <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true" class="shrink-0">
              <circle cx="8" cy="8" r="8" fill="#1877F2" />
              <path d="M10.9 10.3l.35-2.3H9.05V6.5c0-.63.3-1.25 1.3-1.25h1V3.3s-.9-.16-1.77-.16c-1.8 0-2.98 1.1-2.98 3.07V8H4.6v2.3h2V16h2.45v-5.7z" fill="#fff" />
            </svg>
            Facebook post
          </component>
        </p>
        <p v-if="saveError || (changed && problem)" class="text-small text-bad" role="alert">{{ saveError ?? problem }}</p>
      </form>
    </template>

    <template v-if="held?.canChange" #footer>
      <button type="button" class="btn btn-ghost mr-auto text-bad max-md:order-last max-md:w-full" :disabled="saving" aria-haspopup="dialog" @click="((deleteError = null), (asking = true))">Delete from YouTube</button>
      <button type="button" class="btn btn-ghost max-md:flex-1" :disabled="saving" @click="emit('close')">Cancel</button>
      <button type="submit" form="youtube-video-form" class="btn btn-primary max-md:flex-1" :disabled="!changed || !!problem || saving">{{ saving ? "Saving…" : "Save changes" }}</button>
    </template>
  </Drawer>

  <!-- The button names what goes. No extra checkbox. -->
  <Modal :open="asking && !!shown" :title="`Delete “${shown?.title ?? ''}” from YouTube?`" width="440px" :locked="deleting" @close="asking = false">
    <template #default="{ titleId }">
      <div class="p-5">
        <h2 :id="titleId" class="text-section font-semibold wrap-anywhere">Delete “{{ shown?.title }}” from YouTube?</h2>
        <p class="mt-2 text-small text-fg-2">{{ leaves }}</p>
        <p v-if="deleteError" class="mt-3 text-small text-bad" role="alert">{{ deleteError }}</p>
        <div class="mt-5 flex justify-end gap-2 max-md:flex-col-reverse">
          <button type="button" class="btn btn-ghost" :disabled="deleting" @click="asking = false">Cancel</button>
          <!-- Dark words: white on this red is under 4.5:1. -->
          <button type="button" class="btn bg-bad font-medium text-app hover:brightness-110" :disabled="deleting" @click="remove">{{ deleting ? "Deleting…" : "Delete from YouTube" }}</button>
        </div>
      </div>
    </template>
  </Modal>
</template>

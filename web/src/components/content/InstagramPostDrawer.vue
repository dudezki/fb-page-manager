<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { RouterLink, type RouteLocationRaw } from "vue-router";
import { duration, num } from "../../format";
import { instagramApi, postTitle, type AccountPost, type PostDetails } from "../../lib/instagramApi";
import Drawer from "../Drawer.vue";
import FacebookIcon from "../FacebookIcon.vue";
import Icon from "../Icon.vue";
import InstagramIcon from "../InstagramIcon.vue";
import Switch from "../Switch.vue";

/**
 * One post on the Page's Instagram account (Figma 101 B): its numbers and caption, comments on or off, and the way to
 * delete it. Instagram lets no app change a caption or a cover, so the caption is plain text and there is no Save. What
 * the Page's token may not do yet is said once, with one way on. The Facebook post is never touched.
 */
const props = defineProps<{
  pageId: string;
  /** Null closes the drawer. */
  post: AccountPost | null;
  account: string;
  /** "Dec 26, 2026 · 0:41" */
  when: string;
  settingsTo: RouteLocationRaw;
  facebook: { is: string; [attr: string]: unknown } | null;
  /** The delete question is open over the drawer. */
  locked: boolean;
}>();
const emit = defineEmits<{ close: []; changed: [now: AccountPost]; remove: [post: AccountPost] }>();

// The last post stays drawn while the drawer slides away.
const shown = ref<AccountPost | null>(null);
const about = ref<{ when: string; facebook: typeof props.facebook }>({ when: "", facebook: null });
const held = ref<PostDetails | null>(null);
const loadError = ref<string | null>(null);
const saving = ref(false);
const saveError = ref<string | null>(null);

let visit = 0;
async function load(p: AccountPost) {
  const mine = ++visit;
  held.value = loadError.value = saveError.value = null;
  try {
    const d = await instagramApi.post(props.pageId, p.id);
    if (mine !== visit) return;
    held.value = d;
    const { reached: _r, saves: _s, averageWatchSec: _w, rights: _g, ...now } = d;
    emit("changed", now);
  } catch (e) {
    if (mine === visit) loadError.value = e instanceof Error ? e.message : String(e);
  }
}
watch(
  () => props.post?.id,
  () => {
    if (!props.post) return void visit++;
    shown.value = props.post;
    about.value = { when: props.when, facebook: props.facebook };
    void load(props.post);
  },
  { immediate: true },
);

/** `wait`: only the post itself has it, and it is still being read. */
const figures = computed(() => {
  const p = held.value ?? shown.value;
  if (!p) return [];
  const d = held.value;
  const wait = !d && !loadError.value;
  const count = (n: number | null | undefined) => (n === null || n === undefined ? null : num(n));
  const views = { label: "Views", text: count(p.views), wait: wait && p.views === null };
  const base = [
    { label: "Likes", text: count(p.likes), wait: false },
    { label: "Comments", text: count(p.comments), wait: false },
  ];
  if (d && !d.rights.numbers) return base;
  return [
    views,
    { label: "Reached", text: count(d?.reached), wait },
    ...(p.kind === "reel" ? [{ label: "Average watch", text: d?.averageWatchSec == null ? null : duration(d.averageWatchSec), wait }] : []),
    ...base,
    { label: "Saves", text: count(d?.saves), wait },
  ];
});
const missing = computed(() => {
  const r = held.value?.rights;
  if (!r) return null;
  const parts = [r.numbers ? null : "see views", r.comments ? null : "turn comments on or off", r.remove ? null : "delete posts"].filter((x) => x !== null);
  if (!parts.length) return null;
  const list = parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}` : parts[0];
  return `Allow Page Manager to ${list}: grant the ${parts.length === 1 ? "permission" : `${parts.length === 3 ? "three" : "two"} permissions`} in Settings, then check again.`;
});

/** Takes effect at once. */
async function setComments(on: boolean) {
  const d = held.value;
  if (!d || saving.value) return;
  const mine = visit;
  saving.value = true;
  saveError.value = null;
  try {
    const { commentsOn } = await instagramApi.setComments(props.pageId, d.id, on);
    if (mine === visit) held.value = { ...d, commentsOn };
    emit("changed", { ...(shown.value?.id === d.id ? shown.value : d), commentsOn });
  } catch (e) {
    if (mine === visit) saveError.value = e instanceof Error ? e.message : String(e);
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <Drawer :open="!!post" :title="shown ? postTitle(shown) : ''" :subtitle="[`@${account}`, about.when].filter(Boolean).join(' · ')" :locked="locked" @close="emit('close')">
    <template #lead><InstagramIcon :size="18" class="mt-1" /></template>
    <template v-if="shown">
      <dl class="-mx-5 -mt-4 grid grid-cols-3 gap-y-4 border-b border-line px-5 py-4">
        <div v-for="f in figures" :key="f.label" class="min-w-0">
          <dd class="tnum text-section font-semibold" :class="!f.text && 'text-fg-3'"><span v-if="f.wait" class="bone inline-block h-4 w-12 align-middle" /><template v-else>{{ f.text ?? "–" }}</template></dd>
          <dt class="text-cap text-fg-3">{{ f.label }}</dt>
        </div>
      </dl>

      <div class="space-y-5 pt-5">
        <!-- One line and one action -->
        <div v-if="loadError" class="flex flex-col items-start gap-3" role="alert">
          <p class="flex items-center gap-2 text-small text-bad"><Icon name="alert" class="shrink-0" /> {{ loadError }}</p>
          <button type="button" class="btn btn-secondary max-md:min-h-[44px]" @click="load(shown)">Try again</button>
        </div>
        <div v-if="missing" class="notice notice-warn">
          <p>{{ missing }}</p>
          <RouterLink :to="settingsTo" class="btn btn-secondary mt-3 max-md:min-h-[44px]">Open Settings</RouterLink>
        </div>
        <div>
          <p class="label">Caption</p>
          <p class="mt-1.5 text-small wrap-anywhere whitespace-pre-line" :class="shown.caption ? 'text-fg-2' : 'text-fg-3'">{{ shown.caption || "No caption" }}</p>
        </div>
        <!-- Its room is kept while the post is read -->
        <div v-if="!loadError && (!held || held.rights.comments)">
          <div class="flex min-h-[44px] items-center gap-4 border-t border-line pt-3">
            <span class="flex-1 text-small font-medium">Allow comments</span>
            <Switch v-if="held" :on="held.commentsOn" label="Allow comments" :disabled="saving" class="max-md:before:-inset-3" @change="setComments" />
            <span v-else class="bone h-5 w-[34px] rounded-full" />
          </div>
          <p v-if="saveError" role="alert" class="mt-1 text-small text-bad">{{ saveError }}</p>
        </div>
        <p class="flex flex-wrap gap-x-4 gap-y-1 text-small">
          <a v-if="shown.url" :href="shown.url" target="_blank" rel="noopener noreferrer" class="inline-flex min-h-8 items-center gap-1.5 text-accent hover:underline max-md:min-h-[44px]"><InstagramIcon /> View on Instagram</a>
          <component :is="about.facebook.is" v-if="about.facebook" v-bind="about.facebook" class="inline-flex min-h-8 items-center gap-1.5 text-accent hover:underline max-md:min-h-[44px]"><FacebookIcon /> Facebook post</component>
        </p>
      </div>
    </template>
    <template v-if="held?.rights.remove" #footer>
      <button type="button" class="btn btn-ghost -ml-3 text-bad max-md:ml-0 max-md:min-h-[44px] max-md:w-full" aria-haspopup="dialog" @click="emit('remove', shown!)">Delete from Instagram</button>
    </template>
  </Drawer>
</template>

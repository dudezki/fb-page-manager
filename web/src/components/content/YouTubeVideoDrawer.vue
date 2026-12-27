<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import { RouterLink, type RouteLocationRaw } from "vue-router";
import { ApiError } from "../../api";
import { num } from "../../format";
import { useAiReady } from "../../lib/aiReady";
import { modelName, replyCost } from "../../lib/automationApi";
import { joinDescription, seoCheck, splitDescription, type SeoField } from "../../lib/seoCheck";
import { bytesOf, cleanHashtag, cleanTag, DESCRIPTION_MAX_BYTES, HASHTAGS_MAX, TAGS_MAX, tagsLength, TITLE_MAX, VISIBILITIES, visibilityName, youtubeApi, type ChannelVideo, type ChannelVideoDetails, type RewrittenWords } from "../../lib/youtubeApi";
import AiStatus from "../AiStatus.vue";
import ChipsField from "../ChipsField.vue";
import Drawer from "../Drawer.vue";
import Dropdown from "../Dropdown.vue";
import Icon from "../Icon.vue";
import Modal from "../Modal.vue";
import YouTubeIcon from "../YouTubeIcon.vue";
import WordsDiff from "./WordsDiff.vue";

/**
 * One video of the Page's channel: change its title, description, hashtags, tags and who can see it, or delete it
 * (Figma 89 C). A search check scores the words as they are typed, and AI can rewrite them as a draft shown against
 * the old ones (Figma 96): nothing reaches YouTube before Save changes.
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
  /** Titles of the channel's other videos, as far as the list has them: a twin title costs points. */
  otherTitles?: string[];
}>();
const emit = defineEmits<{ close: []; changed: [id: string, now: ChannelVideoDetails]; deleted: [id: string]; thumbnail: [video: ChannelVideo] }>();

// The last video stays drawn while the drawer slides away.
const shown = ref<ChannelVideo | null>(null);
const about = ref<{ when: string; thumbnail: string | null; facebook: { is: string; [attr: string]: unknown } | null }>({ when: "", thumbnail: null, facebook: null });
const held = ref<ChannelVideoDetails | null>(null);
const loadError = ref<string | null>(null);
const title = ref("");
/** The description without its hashtags; they are a field of their own and go back under it on saving. */
const description = ref("");
const hashtags = ref<string[]>([]);
const tags = ref<string[]>([]);
/** The words as YouTube holds them, split the way the fields show them. */
let was = { title: "", description: "", hashtags: [] as string[], tags: [] as string[] };
const visibility = ref<ChannelVideoDetails["visibility"]>("public");
const saving = ref(false);
const saveError = ref<string | null>(null);
const asking = ref(false);
const deleting = ref(false);
const deleteError = ref<string | null>(null);
/** Stops AI's rewrite while it runs. Up here because the first look at `video` below already uses it. */
let stopper: AbortController | null = null;

let visit = 0;
async function load(v: ChannelVideo) {
  const mine = ++visit;
  held.value = loadError.value = saveError.value = null;
  try {
    const d = await youtubeApi.video(props.pageId, v.id);
    if (mine !== visit) return;
    held.value = d;
    const { body, hashtags: marks } = splitDescription(d.description);
    was = { title: d.title.trim(), description: body, hashtags: marks, tags: d.tags };
    title.value = d.title;
    description.value = body;
    hashtags.value = [...marks];
    tags.value = [...d.tags];
    visibility.value = d.visibility;
    forget();
  } catch (e) {
    if (mine === visit) loadError.value = e instanceof Error ? e.message : String(e);
  }
}
watch(
  () => props.video,
  (v) => {
    if (!v) return void (visit++, stopper?.abort());
    shown.value = v;
    about.value = { when: props.when, thumbnail: props.thumbnail, facebook: props.facebook };
    asking.value = false;
    void load(v);
  },
  { immediate: true },
);

const same = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i]);
const changed = computed(
  () => !!held.value && (title.value.trim() !== was.title || description.value.trim() !== was.description || !same(hashtags.value, was.hashtags) || !same(tags.value, was.tags) || visibility.value !== held.value.visibility),
);
/** What goes to YouTube: the hashtags under the text, where it reads them. */
const whole = computed(() => joinDescription(description.value, hashtags.value));
/** What YouTube would refuse. The server checks the same. */
const problem = computed(() => {
  if (!title.value.trim()) return "Give the video a title.";
  if ([...title.value.trim()].length > TITLE_MAX) return `The title is over ${TITLE_MAX} characters.`;
  if (bytesOf(whole.value) > DESCRIPTION_MAX_BYTES) return "The description is too long.";
  if (/[<>]/.test(title.value + description.value)) return "YouTube doesn't take < or > in the title or description.";
  if (tagsLength(tags.value) > TAGS_MAX) return `The tags are over ${TAGS_MAX} characters together.`;
  return null;
});

// ---- Search check: a fixed checklist, worked out from the words in the fields (lib/seoCheck) ----
const check = computed(() => seoCheck({ title: title.value, description: description.value, hashtags: hashtags.value, tags: tags.value, otherTitles: props.otherTitles }));
const toFix = computed(() => Object.keys(check.value.issues).length);

// ---- AI's rewrite: a draft over the fields. Each one shows old against new until it is kept or undone. ----
const STEPS = ["Reading the words…", "Writing the title…", "Writing the description…", "Picking hashtags and tags…"];
const FIELDS: SeoField[] = ["title", "description", "hashtags", "tags"];
const aiReady = useAiReady("text", () => props.pageId);
const ai = ref<"idle" | "working" | "stopped" | "failed">("idle");
const aiError = ref<string | null>(null);
const startedAt = ref(0);
const made = ref<RewrittenWords | null>(null);
/** The words and score the rewrite replaced. */
const before = ref<{ title: string; description: string; hashtags: string[]; tags: string[]; score: number } | null>(null);
/** Fields still showing old against new. */
const open = ref<SeoField[]>([]);
const tell = ref("");
const promptOpen = ref(false);
function forget() {
  stopper?.abort();
  stopper = null;
  ai.value = "idle";
  aiError.value = made.value = before.value = null;
  open.value = [];
  tell.value = "";
  promptOpen.value = false;
}
async function improve() {
  const v = shown.value;
  if (!v || ai.value === "working" || saving.value) return;
  // A second try starts from what the first one replaced, not from its own answer.
  if (before.value) for (const f of open.value) undo(f);
  const now = { title: title.value.trim(), description: description.value.trim(), hashtags: [...hashtags.value], tags: [...tags.value] };
  if (!now.title) return void ((ai.value = "failed"), (aiError.value = "Give the video a title first."));
  const mine = (stopper = new AbortController());
  ai.value = "working";
  aiError.value = null;
  startedAt.value = Date.now();
  try {
    const { words } = await youtubeApi.rewriteVideo(props.pageId, v.id, { ...now, tell: tell.value.trim() || undefined }, mine.signal);
    if (stopper !== mine) return;
    before.value = { ...now, score: check.value.score };
    made.value = words;
    title.value = words.title;
    description.value = words.description;
    hashtags.value = words.hashtags;
    tags.value = words.tags;
    open.value = FIELDS.filter((f) => (f === "title" || f === "description" ? now[f] !== words[f] : !same(now[f], words[f])));
    ai.value = "idle";
  } catch (e) {
    if (stopper !== mine) return;
    if (mine.signal.aborted || (e instanceof ApiError && e.status === 499)) ai.value = "stopped";
    else {
      ai.value = "failed";
      aiError.value = e instanceof Error ? e.message : String(e);
    }
  } finally {
    if (stopper === mine) stopper = null;
  }
}
const keep = (f: SeoField) => (open.value = open.value.filter((x) => x !== f));
const checkText = ref<HTMLElement | null>(null);
/** Keeps every change still shown. Its button goes with them, so the focus moves to the score they left, not to a button a second Enter would press. */
async function keepAll() {
  open.value = [];
  await nextTick();
  checkText.value?.focus({ preventScroll: true });
}
function undo(f: SeoField) {
  const b = before.value;
  if (!b) return;
  if (f === "title") title.value = b.title;
  else if (f === "description") description.value = b.description;
  else if (f === "hashtags") hashtags.value = [...b.hashtags];
  else tags.value = [...b.tags];
  keep(f);
}
const madeBy = computed(() => (made.value ? [modelName(made.value.model), replyCost(made.value.costUsd)].filter(Boolean).join(" · ") : ""));
const counts = computed(() => ({
  title: `${[...title.value.trim()].length} / ${TITLE_MAX}`,
  description: `${num(bytesOf(whole.value))} / ${num(DESCRIPTION_MAX_BYTES)}`,
  hashtags: `${hashtags.value.length} of 3`,
  tags: `${tagsLength(tags.value)} / ${TAGS_MAX}`,
}));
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
    const now = await youtubeApi.changeVideo(props.pageId, v.id, { title: title.value.trim(), description: whole.value, tags: tags.value, visibility: visibility.value });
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
        <div class="flex h-11 items-center gap-3"><span class="bone size-11 rounded-full" /><span class="bone h-4 w-40" /></div>
        <div><span class="bone block h-3 w-24" /><span class="bone mt-2 block h-[60px] w-full rounded-lg" /></div>
        <div><span class="bone block h-3 w-32" /><span class="bone mt-2 block h-[108px] w-full rounded-lg" /></div>
        <div><span class="bone block h-3 w-20" /><span class="bone mt-2 block h-9 w-full rounded-lg max-md:h-[58px]" /></div>
        <div><span class="bone block h-3 w-12" /><span class="bone mt-2 block h-9 w-full rounded-lg max-md:h-[58px]" /></div>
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
        <!-- Search check: the score, what there is to fix, and AI's rewrite. One row; AI's activity takes its place in it. -->
        <div class="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-2">
          <span class="tnum grid size-11 shrink-0 place-items-center rounded-full border-[3px] text-body font-medium" :class="check.good ? 'border-ok' : 'border-warn'" role="img" :aria-label="`Search check: ${check.score} out of 100`">{{ check.score }}</span>
          <template v-if="ai === 'working'">
            <AiStatus state="working" :steps="STEPS" :started-at="startedAt" class="min-w-0 flex-1 [&>.font-mono]:ml-auto" />
            <button type="button" class="btn shrink-0 bg-bad/15 font-medium text-bad hover:bg-bad/25 max-md:h-[44px]" @click="stopper?.abort()">Stop</button>
          </template>
          <template v-else>
            <div class="min-w-0 flex-1" role="status">
              <p class="text-small font-medium">Search check: {{ before ? `${before.score} → ${check.score}` : check.good ? "good" : "needs work" }}</p>
              <p class="text-cap" :class="ai === 'failed' ? 'text-bad' : 'text-fg-3'" :role="ai === 'failed' ? 'alert' : undefined">
                <template v-if="ai === 'failed'">{{ aiError }}</template>
                <template v-else-if="ai === 'stopped'">Stopped · nothing changed. The provider may still charge for this try.</template>
                <template v-else-if="made">
                  <span class="wrap-anywhere">{{ madeBy }}</span> ·
                  <button type="button" class="text-fg-2 underline-offset-2 hover:text-fg hover:underline max-md:-my-[14px] max-md:py-[14px]" :aria-expanded="promptOpen" aria-controls="youtube-video-prompt" @click="promptOpen = !promptOpen">{{ promptOpen ? "Hide the prompt" : "See the prompt" }}</button>
                </template>
                <template v-else-if="toFix">{{ toFix }} {{ toFix === 1 ? "thing" : "things" }} to fix</template>
                <template v-else><Icon name="check" :size="12" class="mr-1 inline text-ok" />Nothing to fix</template>
              </p>
            </div>
            <button v-if="held.canChange && aiReady" type="button" class="btn btn-secondary shrink-0 max-md:h-[44px] max-md:w-full" :disabled="saving" @click="improve">
              <template v-if="ai === 'failed'">Try again</template>
              <template v-else-if="made">Write again</template>
              <template v-else><Icon name="sparkles" :size="14" /> Improve with AI</template>
            </button>
          </template>
        </div>
        <p v-if="held.canChange && !aiReady" class="text-cap text-fg-3">
          <RouterLink :to="{ name: 'settings', hash: '#ai-keys' }" class="text-fg-2 underline underline-offset-2 hover:text-fg">Add an AI key in Settings</RouterLink> to have the words rewritten. The check works without one.
        </p>
        <div>
          <p class="label">YouTube title</p>
          <p class="mt-1.5 text-small wrap-anywhere text-fg-2">{{ held.title }}</p>
          <p v-if="check.issues.title" class="mt-1.5 flex gap-1.5 text-cap text-warn"><span aria-hidden="true">●</span>{{ check.issues.title }}</p>
        </div>
        <div>
          <p class="label">YouTube description</p>
          <p v-if="description" class="mt-1.5 text-small wrap-anywhere whitespace-pre-line text-fg-2">{{ description }}</p>
          <p v-if="check.issues.description" class="mt-1.5 flex gap-1.5 text-cap text-warn"><span aria-hidden="true">●</span>{{ check.issues.description }}</p>
        </div>
        <div>
          <p class="label">Hashtags</p>
          <p v-if="hashtags.length" class="mt-1.5 text-small wrap-anywhere text-fg-2">{{ hashtags.join(" ") }}</p>
          <p v-if="check.issues.hashtags" class="mt-1.5 flex gap-1.5 text-cap text-warn"><span aria-hidden="true">●</span>{{ check.issues.hashtags }}</p>
        </div>
        <div>
          <p class="label">Tags</p>
          <p v-if="tags.length" class="mt-1.5 text-small wrap-anywhere text-fg-2">{{ tags.join(", ") }}</p>
          <p v-if="check.issues.tags" class="mt-1.5 flex gap-1.5 text-cap text-warn"><span aria-hidden="true">●</span>{{ check.issues.tags }}</p>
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
        <!-- Search check: the score, what there is to fix, and AI's rewrite. One row; AI's activity takes its place in it. -->
        <div class="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-2">
          <span class="tnum grid size-11 shrink-0 place-items-center rounded-full border-[3px] text-body font-medium" :class="check.good ? 'border-ok' : 'border-warn'" role="img" :aria-label="`Search check: ${check.score} out of 100`">{{ check.score }}</span>
          <template v-if="ai === 'working'">
            <AiStatus state="working" :steps="STEPS" :started-at="startedAt" class="min-w-0 flex-1 [&>.font-mono]:ml-auto" />
            <button type="button" class="btn shrink-0 bg-bad/15 font-medium text-bad hover:bg-bad/25 max-md:h-[44px]" @click="stopper?.abort()">Stop</button>
          </template>
          <template v-else>
            <div ref="checkText" class="min-w-0 flex-1 outline-none" role="status" tabindex="-1">
              <p class="text-small font-medium">Search check: {{ before ? `${before.score} → ${check.score}` : check.good ? "good" : "needs work" }}</p>
              <p class="text-cap" :class="ai === 'failed' ? 'text-bad' : 'text-fg-3'" :role="ai === 'failed' ? 'alert' : undefined">
                <template v-if="ai === 'failed'">{{ aiError }}</template>
                <template v-else-if="ai === 'stopped'">Stopped · nothing changed. The provider may still charge for this try.</template>
                <template v-else-if="made">
                  <span class="wrap-anywhere">{{ madeBy }}</span> ·
                  <button type="button" class="text-fg-2 underline-offset-2 hover:text-fg hover:underline max-md:-my-[14px] max-md:py-[14px]" :aria-expanded="promptOpen" aria-controls="youtube-video-prompt" @click="promptOpen = !promptOpen">{{ promptOpen ? "Hide the prompt" : "See the prompt" }}</button>
                </template>
                <template v-else-if="toFix">{{ toFix }} {{ toFix === 1 ? "thing" : "things" }} to fix</template>
                <template v-else><Icon name="check" :size="12" class="mr-1 inline text-ok" />Nothing to fix</template>
              </p>
            </div>
            <button v-if="held.canChange && aiReady" type="button" class="btn btn-secondary shrink-0 max-md:h-[44px] max-md:w-full" :disabled="saving" @click="improve">
              <template v-if="ai === 'failed'">Try again</template>
              <template v-else-if="made">Write again</template>
              <template v-else><Icon name="sparkles" :size="14" /> Improve with AI</template>
            </button>
          </template>
        </div>
        <p v-if="held.canChange && !aiReady" class="text-cap text-fg-3">
          <RouterLink :to="{ name: 'settings', hash: '#ai-keys' }" class="text-fg-2 underline underline-offset-2 hover:text-fg">Add an AI key in Settings</RouterLink> to have the words rewritten. The check works without one.
        </p>
        <p v-if="promptOpen && made" id="youtube-video-prompt" class="max-h-60 overflow-y-auto text-cap leading-relaxed whitespace-pre-line text-fg-3 wrap-anywhere" tabindex="0" role="region" aria-label="Prompt sent to the AI">{{ made.prompt }}</p>
        <label v-if="made || tell" class="block">
          <span class="label">Tell AI about the video</span>
          <textarea v-model="tell" rows="2" maxlength="500" class="field mt-1.5 w-full resize-none" :disabled="saving || ai === 'working'" placeholder="What it shows, who is in it, where it is" />
          <span class="mt-1 block text-cap text-fg-3">It reads the words. It doesn’t watch the video.</span>
        </label>
        <p v-if="open.length > 1" class="flex items-center justify-between gap-3 border-t border-line pt-3 text-small">
          <span class="tnum text-fg-2">{{ open.length }} changes to check</span>
          <button type="button" class="btn btn-secondary max-md:h-[44px]" :disabled="saving || ai === 'working'" @click="keepAll"><Icon name="check" :size="14" /> Keep all</button>
        </p>

        <WordsDiff v-if="before && open.includes('title')" label="YouTube title" :count="counts.title" :before="before.title" :after="title" :disabled="saving" @keep="keep('title')" @undo="undo('title')" />
        <div v-else>
          <label class="block">
            <span class="mb-1.5 flex items-baseline justify-between gap-3"><span class="label mb-0">YouTube title</span><span class="tnum text-cap" :class="[...title.trim()].length > TITLE_MAX ? 'text-bad' : 'text-fg-3'">{{ counts.title }}</span></span>
            <textarea v-model="title" rows="2" class="field w-full resize-none" :disabled="saving || ai === 'working'" required />
          </label>
          <p v-if="check.issues.title" class="mt-1.5 flex gap-1.5 text-cap text-warn"><span aria-hidden="true">●</span>{{ check.issues.title }}</p>
        </div>
        <WordsDiff v-if="before && open.includes('description')" label="YouTube description" :count="counts.description" :before="before.description" :after="description" :disabled="saving" @keep="keep('description')" @undo="undo('description')" />
        <div v-else>
          <label class="block">
            <span class="mb-1.5 flex items-baseline justify-between gap-3"><span class="label mb-0">YouTube description</span><span class="tnum text-cap" :class="bytesOf(whole) > DESCRIPTION_MAX_BYTES ? 'text-bad' : 'text-fg-3'">{{ counts.description }}</span></span>
            <textarea v-model="description" rows="4" class="field w-full" :disabled="saving || ai === 'working'" />
          </label>
          <p v-if="check.issues.description" class="mt-1.5 flex gap-1.5 text-cap text-warn"><span aria-hidden="true">●</span>{{ check.issues.description }}</p>
        </div>
        <WordsDiff v-if="before && open.includes('hashtags')" label="Hashtags" :count="counts.hashtags" :before="before.hashtags" :after="hashtags" :disabled="saving" @keep="keep('hashtags')" @undo="undo('hashtags')" />
        <div v-else>
          <ChipsField v-model="hashtags" label="Hashtags" noun="hashtag" :count="counts.hashtags" :clean="cleanHashtag" :split="/[\s,]+/" :max="HASHTAGS_MAX" :disabled="saving || ai === 'working'" />
          <p v-if="check.issues.hashtags" class="mt-1.5 flex gap-1.5 text-cap text-warn"><span aria-hidden="true">●</span>{{ check.issues.hashtags }}</p>
        </div>
        <WordsDiff v-if="before && open.includes('tags')" label="Tags" :count="counts.tags" :before="before.tags" :after="tags" :disabled="saving" @keep="keep('tags')" @undo="undo('tags')" />
        <div v-else>
          <ChipsField v-model="tags" label="Tags" noun="tag" :count="counts.tags" :bad="tagsLength(tags) > TAGS_MAX" :clean="cleanTag" :split="/[,\n]+/" :max="100" :disabled="saving || ai === 'working'" />
          <p v-if="check.issues.tags" class="mt-1.5 flex gap-1.5 text-cap text-warn"><span aria-hidden="true">●</span>{{ check.issues.tags }}</p>
        </div>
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
      <button type="submit" form="youtube-video-form" class="btn btn-primary max-md:flex-1" :disabled="!changed || !!problem || saving || ai === 'working'">{{ saving ? "Saving…" : "Save changes" }}</button>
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

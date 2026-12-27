<script setup lang="ts">
import { computed, nextTick, reactive, ref, useId, watch } from "vue";
import { RouterLink } from "vue-router";
import type { useYouTubeWords } from "../composables/useYouTubeWords";
import { modelName, replyCost } from "../lib/automationApi";
import { rewriteDiff } from "../lib/wordDiff";
import { cleanHashtag, cleanTag, HASHTAGS_MAX, TAGS_MAX, tagsLength, TITLE_MAX } from "../lib/youtubeApi";
import AiStatus from "./AiStatus.vue";
import ChipsField from "./ChipsField.vue";
import Icon from "./Icon.vue";

/**
 * A video's text for YouTube, written by AI and changed by the person (Figma 92): one line for how that stands, then the fields.
 * On a movie's page the video may keep the movie's own words (Figma 107): then only the tags are here.
 */
const props = defineProps<{
  words: ReturnType<typeof useYouTubeWords>;
  /** The caption can't be changed here: the video is posted. */
  posted?: boolean;
  disabled?: boolean;
  /** The movie's words are being written, and the tags with them (Figma 107): one activity line, above. */
  writing?: boolean;
}>();
const w = reactive(props.words);
const id = useId();
const narrow = window.matchMedia("(max-width: 767px)").matches;
const STEPS = ["Reading your caption…", "Writing titles…", "Writing the description…", "Picking hashtags and tags…"];
/** The movie's own title, caption and hashtags go to YouTube. */
const follows = computed(() => !w.own);

const busy = computed(() => w.state === "writing" || w.state === "loading" || !!props.writing);
/** With the movie's own words, the line is only there when the tags need a word: the words' own line is above. */
const quiet = computed(() => !!props.writing || (follows.value && ((w.state === "ready" && !w.outdated) || (w.state === "none" && !w.captioned))));
/** Nothing to read and nothing typed: the fields wait for a caption. */
const empty = computed(() => w.state === "none" && !w.readable);
const promptOpen = ref(false);
const shown = computed(() => w.next ?? w.saved);
const made = computed(() => (shown.value ? [modelName(shown.value.model), replyCost(shown.value.costUsd)].filter(Boolean).join(" · ") : ""));
/** The line above the fields, except while AI writes. */
const line = computed((): { text: string; icon: "sparkles" | "check" | "alert"; tone: string; action?: string; to?: object } => {
  const quiet = { icon: "sparkles", tone: "text-fg-2" } as const;
  switch (w.state) {
    case "ready":
      if (w.outdated) return { ...quiet, text: "Caption changed since", ...(follows.value && { action: "Write again" }) };
      if (follows.value) return { text: "Tags written by AI", icon: "check", tone: "text-ok" };
      return { text: w.saved?.from.text.trim() ? "Written from your caption" : "Written by AI", icon: "check", tone: "text-ok" };
    case "review":
      return { text: "New version ready", icon: "check", tone: "text-ok" };
    case "stopped":
      return { ...quiet, text: "Stopped · nothing changed", action: "Write" };
    case "failed":
      return { text: w.late ? "AI took too long" : "Couldn't write it", icon: "alert", tone: "text-bad", action: "Try again" };
    case "budget":
      return { text: "AI budget reached", icon: "alert", tone: "text-warn", action: "See budget", to: { name: "ai-spend", hash: "#ai-budget" } };
    case "nokey":
      return { ...quiet, text: "AI isn't set up", action: "Set it up", to: { name: "settings", hash: "#ai-keys" } };
    default:
      if (!w.readable) return { ...quiet, text: props.posted ? "This video has no caption to read" : "Write a caption or description first" };
      return { ...quiet, text: follows.value ? "No tags by AI yet" : "Not written by AI yet", action: "Write" };
  }
});
/** Asking for a change needs a first version, or words to go by when there is no caption. */
const canAsk = computed(() => !!shown.value || (empty.value && !!props.posted));
const titleLength = computed(() => [...(w.next?.title ?? w.title).trim()].length);
const tagsNow = computed({ get: () => w.next?.tags ?? w.tags, set: (v) => (w.next ? (w.next.tags = v) : (w.tags = v)) });
const hashtagsNow = computed({ get: () => w.next?.hashtags ?? w.hashtags, set: (v) => (w.next ? (w.next.hashtags = v) : (w.hashtags = v)) });

function useTitle(i: number) {
  if (!w.saved) return;
  const others = [...w.saved.others];
  [others[i], w.title] = [w.title, others[i]!];
  w.saved.others = others.filter((t) => t.trim());
}
/** Titles are one line, however long they look. */
const setTitle = (e: Event) => {
  const el = e.target as HTMLTextAreaElement;
  if (/\n/.test(el.value)) el.value = el.value.replace(/\s*\n\s*/g, " ");
  w.title = el.value;
};

const keepButton = ref<HTMLButtonElement | null>(null);
const stopButton = ref<HTMLButtonElement | null>(null);
const writeButton = ref<HTMLButtonElement | null>(null);
const ask = ref<HTMLInputElement | null>(null);
const root = ref<HTMLElement | null>(null);
/** The buttons that had the focus are gone, so it moves to what comes next. */
watch(
  () => w.state,
  async (now) => {
    const lost = root.value?.contains(document.activeElement);
    await nextTick();
    if (!lost || root.value?.contains(document.activeElement)) return;
    (now === "writing" ? stopButton : now === "review" ? keepButton : ask.value ? ask : writeButton).value?.focus({ preventScroll: true });
  },
);
</script>

<template>
  <div ref="root" class="grid grid-cols-[minmax(0,1fr)] gap-3">
    <div v-if="!quiet" class="flex min-h-6 min-w-0 flex-wrap items-center gap-x-3 text-small font-medium">
      <template v-if="w.state === 'writing'">
        <AiStatus state="working" :steps="follows ? ['Reading your caption…', 'Picking tags…'] : STEPS" :started-at="w.startedAt" class="flex-1 [&>.font-mono]:ml-auto" />
        <button ref="stopButton" type="button" class="shrink-0 text-bad hover:underline max-md:min-h-[44px] max-md:min-w-[44px]" @click="w.stop()">Stop</button>
      </template>
      <span v-else-if="w.state === 'loading'" class="bone h-4 w-40" aria-hidden="true" />
      <template v-else>
        <span class="flex min-w-0 flex-auto items-center gap-2" :class="line.tone" :title="w.state === 'failed' ? w.reason : undefined" :role="w.state === 'failed' || w.state === 'budget' ? 'alert' : 'status'">
          <Icon :name="line.icon" class="shrink-0" /><span class="truncate">{{ line.text }}</span><span v-if="w.state === 'failed'" class="sr-only">. {{ w.reason }}</span>
        </span>
        <RouterLink v-if="line.to" :to="line.to" class="shrink-0 text-accent hover:underline max-md:inline-flex max-md:min-h-[44px] max-md:items-center">{{ line.action }}</RouterLink>
        <button v-else-if="line.action" ref="writeButton" type="button" class="shrink-0 text-accent hover:underline max-md:min-h-[44px]" :disabled="disabled" @click="w.write()">{{ line.action }}</button>
        <span v-else-if="made" class="tnum max-w-full truncate text-cap font-normal text-fg-3" :title="shown?.model">{{ made }}</span>
      </template>
    </div>

    <div v-if="canAsk && !busy && !follows" class="grid gap-1.5">
      <form class="flex min-w-0 overflow-hidden rounded-md border border-line-strong focus-within:border-accent" @submit.prevent="w.write()">
        <input
          ref="ask"
          v-model="w.change"
          class="h-8 min-w-0 flex-1 bg-app px-2.5 text-small outline-none placeholder:text-fg-3 max-md:h-[44px] max-md:text-body"
          :aria-label="shown ? 'What to change' : 'What the video is about'"
          :placeholder="shown ? (narrow ? 'What to change' : 'Say what to change') : 'Say what it is about'"
          maxlength="500"
          autocomplete="off"
          :disabled="disabled"
        />
        <button type="submit" class="flex shrink-0 items-center gap-1.5 border-l border-line-strong bg-raised px-3 text-small font-medium hover:bg-hover disabled:opacity-50" :disabled="disabled || (!shown && !w.change.trim())">
          <Icon name="sparkles" class="text-accent" /> {{ shown ? "Write again" : "Write" }}
        </button>
      </form>
      <div v-if="w.state === 'review'" class="flex gap-1">
        <button ref="keepButton" type="button" class="btn btn-secondary max-md:min-h-[44px] max-md:flex-1" @click="w.keep()">Keep</button>
        <button type="button" class="btn btn-ghost max-md:min-h-[44px] max-md:flex-1" @click="w.undo()">Undo</button>
      </div>
      <template v-else-if="w.saved">
        <button type="button" class="justify-self-start text-cap font-medium text-accent hover:underline max-md:min-h-[44px]" :aria-expanded="promptOpen" :aria-controls="`${id}-prompt`" @click="promptOpen = !promptOpen">{{ promptOpen ? "Hide the prompt" : "See the prompt" }}</button>
        <p v-if="promptOpen" :id="`${id}-prompt`" class="max-h-60 overflow-y-auto text-cap leading-relaxed whitespace-pre-line text-fg-3 wrap-anywhere" tabindex="0" role="region" aria-label="Prompt sent to the AI">{{ w.saved.prompt }}</p>
      </template>
    </div>

    <template v-if="busy">
      <div v-for="f in [{ label: 'YouTube title', rows: ['72%'] }, { label: 'YouTube description', rows: ['95%', '86%', '54%'] }, { label: 'Hashtags', rows: ['62%'] }, { label: 'Tags', rows: ['90%', '66%'] }].slice(follows ? 3 : 0)" :key="f.label" aria-hidden="true">
        <span class="label">{{ f.label }}</span>
        <div class="grid gap-2.5 rounded-md border border-line-strong bg-app px-2.5 py-3">
          <span v-for="r in f.rows" :key="r" class="ai-ghost h-2" :style="{ width: r }" />
        </div>
      </div>
    </template>
    <ChipsField v-else-if="follows" v-model="w.tags" label="Tags" noun="tag" hint="Hidden from viewers. Mostly help misspelled searches." :count="`${tagsLength(w.tags)} / ${TAGS_MAX}`" :bad="tagsLength(w.tags) > TAGS_MAX" :clean="cleanTag" :split="/[,\n]+/" :max="100" :disabled="disabled" />
    <template v-else-if="!empty || posted || w.touched || w.own">
      <div class="min-w-0">
        <div class="mb-1.5 flex items-baseline justify-between gap-3">
          <label :for="`${id}-title`" class="label mb-0">YouTube title</label>
          <span class="tnum text-cap" :class="titleLength > TITLE_MAX ? 'text-bad' : 'text-fg-3'">{{ titleLength }} / {{ TITLE_MAX }}</span>
        </div>
        <p v-if="w.next" class="field ai-reveal wrap-anywhere [border-color:var(--color-accent)]" tabindex="0" role="region" aria-label="New YouTube title, with changes marked">
          <template v-for="(r, i) in rewriteDiff(w.title, w.next.title)" :key="i"><del v-if="r.removed" class="text-fg-3">{{ r.text }}</del><ins v-else-if="r.added" class="text-accent no-underline">{{ r.text }}</ins><template v-else>{{ r.text }}</template></template>
        </p>
        <textarea v-else :id="`${id}-title`" data-youtube-title :value="w.title" rows="2" class="field block resize-none field-sizing-content" autocomplete="off" :maxlength="TITLE_MAX * 2" :disabled="disabled" @input="setTitle" @keydown.enter.prevent />
        <div v-if="w.saved?.others.length && !w.next" class="mt-1.5 grid grid-cols-[minmax(0,1fr)] gap-1">
          <p :id="`${id}-or`" class="text-cap text-fg-3">Or use</p>
          <button v-for="(t, i) in w.saved.others" :key="t" type="button" class="min-h-7 rounded-md bg-hover px-2 py-1 text-left text-small wrap-anywhere hover:text-accent max-md:min-h-[44px]" :aria-describedby="`${id}-or`" :disabled="disabled" @click="useTitle(i)">{{ t }}</button>
        </div>
      </div>
      <div class="min-w-0">
        <label :for="`${id}-description`" class="label">YouTube description</label>
        <p v-if="w.next" class="field ai-reveal max-h-80 overflow-y-auto whitespace-pre-wrap wrap-anywhere [border-color:var(--color-accent)]" tabindex="0" role="region" aria-label="New YouTube description, with changes marked">
          <template v-for="(r, i) in rewriteDiff(w.description, w.next.description)" :key="i"><del v-if="r.removed" class="text-fg-3">{{ r.text }}</del><ins v-else-if="r.added" class="text-accent no-underline">{{ r.text }}</ins><template v-else>{{ r.text }}</template></template>
        </p>
        <textarea v-else :id="`${id}-description`" v-model="w.description" rows="5" class="field block max-h-80 min-h-24 resize-y field-sizing-content" :disabled="disabled" />
      </div>
      <ChipsField v-model="hashtagsNow" label="Hashtags" noun="hashtag" hint="Go under the description. YouTube shows up to three." :clean="cleanHashtag" :split="/[\s,]+/" :max="HASHTAGS_MAX" :disabled="disabled" />
      <ChipsField v-model="tagsNow" label="Tags" noun="tag" hint="Hidden from viewers. Mostly help misspelled searches." :count="`${tagsLength(tagsNow)} / ${TAGS_MAX}`" :bad="tagsLength(tagsNow) > TAGS_MAX" :clean="cleanTag" :split="/[,\n]+/" :max="100" :disabled="disabled" />
    </template>
  </div>
</template>

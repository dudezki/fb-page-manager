<script setup lang="ts">
import { computed, nextTick, reactive, ref, useId, watch } from "vue";
import { RouterLink } from "vue-router";
import { api } from "../api";
import type { useMovieWords } from "../composables/useMovieWords";
import { modelName, replyCost } from "../lib/automationApi";
import AiKeyNotice from "./AiKeyNotice.vue";
import AiStatus from "./AiStatus.vue";
import Icon from "./Icon.vue";

/**
 * The one AI line of a movie's words (Figma 107): how they stand, what they cost, and a place to say what to change.
 * AI writes all of them in one go, so there is one activity line and one Stop. The row and the box under it keep
 * their place in every state, so nothing below moves.
 */
const props = defineProps<{
  words: ReturnType<typeof useMovieWords>;
  movie: string;
  ready: boolean;
  /** There is a description to write from. */
  described: boolean;
  /** There is a caption, typed or written. */
  captioned: boolean;
  /** AI wrote the words that are there: its model and cost, or just who when that is all that was kept. */
  made: { model: string; costUsd: number | null } | { by: string } | null;
  /** The video goes to YouTube with these words, so its tags are written too. */
  tags: boolean;
  /** The prompt holds the Page's instruction: the super admin's to see. */
  prompt: boolean;
}>();
const w = reactive(props.words);
const id = useId();
const narrow = window.matchMedia("(max-width: 767px)").matches;

const steps = computed(() =>
  w.changing ? ["Reading the caption…", "Making the change…", "Checking it…"] : ["Reading your description…", "Thinking of a hook…", "Writing the caption…", "Picking hashtags…", props.tags ? "Writing titles and tags…" : "Writing titles…"],
);
const cost = computed(() => {
  const m = w.next ?? props.made;
  return m ? ("by" in m ? m.by : [modelName(m.model), replyCost(m.costUsd)].filter(Boolean).join(" · ")) : "";
});
const line = computed((): { text: string; icon: "sparkles" | "check" | "alert"; tone: string; action?: string; to?: object } => {
  const quiet = { icon: "sparkles", tone: "text-fg-2" } as const;
  switch (w.state) {
    case "review":
      return { text: "New version · changes marked", icon: "check", tone: "text-ok" };
    case "stopped":
      return { ...quiet, text: "Stopped · nothing changed" };
    case "failed":
      return { text: w.late ? "AI took too long" : "Couldn't write it", icon: "alert", tone: "text-bad", action: "Try again" };
    case "budget":
      return { text: "AI budget reached", icon: "alert", tone: "text-warn", action: "See budget", to: { name: "ai-spend", hash: "#ai-budget" } };
    default:
      if (props.made && props.captioned) return { text: "Written from your description", icon: "check", tone: "text-ok" };
      if (props.captioned) return { ...quiet, text: "Not written by AI" };
      return { ...quiet, text: props.described ? "Nothing written yet" : "Write a description first" };
  }
});
/** Without a description there is only something to go by once a caption is there and a change is asked for. */
const canWrite = computed(() => props.described || (props.captioned && !!w.change.trim()));

const promptOpen = ref(false);
const promptText = ref<string | null>(null);
async function togglePrompt() {
  promptOpen.value = !promptOpen.value;
  if (!promptOpen.value) return;
  promptText.value = null;
  try {
    promptText.value = (await api.wordsPrompt(props.movie)).prompt ?? "The prompt wasn't kept for these words.";
  } catch (e) {
    promptText.value = e instanceof Error ? e.message : String(e);
  }
}
// Another version has another prompt.
watch([() => props.movie, () => props.made, () => w.next], () => (promptOpen.value = false));

const root = ref<HTMLElement | null>(null);
const stopButton = ref<HTMLButtonElement | null>(null);
const keepButton = ref<HTMLButtonElement | null>(null);
const ask = ref<HTMLInputElement | null>(null);
/** The button that had the focus is gone, so it moves to what took its place. */
watch(
  () => w.state,
  async (now) => {
    const lost = root.value?.contains(document.activeElement);
    await nextTick();
    if (!lost || (root.value?.contains(document.activeElement) && !(document.activeElement as HTMLButtonElement).disabled)) return;
    (now === "writing" ? stopButton : now === "review" ? keepButton : ask).value?.focus({ preventScroll: true });
  },
);
</script>

<template>
  <AiKeyNotice v-if="!ready" to="write the words with AI" />
  <div v-else ref="root" class="grid grid-cols-[minmax(0,1fr)] gap-1.5">
    <div class="flex min-h-6 min-w-0 flex-wrap items-center gap-x-3 text-small font-medium max-md:min-h-[44px]">
      <template v-if="w.state === 'writing'">
        <AiStatus state="working" :steps="steps" :started-at="w.startedAt" class="flex-1 [&>.font-mono]:ml-auto" />
        <button ref="stopButton" type="button" class="shrink-0 text-bad hover:underline max-md:min-h-[44px] max-md:min-w-[44px]" @click="w.stop()">Stop</button>
      </template>
      <template v-else>
        <span class="flex min-w-0 flex-auto items-center gap-2" :class="line.tone" :title="w.state === 'failed' ? w.reason : undefined" :role="w.state === 'failed' || w.state === 'budget' ? 'alert' : 'status'">
          <Icon :name="line.icon" class="shrink-0" /><span class="truncate">{{ line.text }}</span><span v-if="w.state === 'failed'" class="sr-only">. {{ w.reason }}</span>
        </span>
        <RouterLink v-if="line.to" :to="line.to" class="shrink-0 text-accent hover:underline max-md:inline-flex max-md:min-h-[44px] max-md:items-center">{{ line.action }}</RouterLink>
        <button v-else-if="line.action" type="button" class="shrink-0 text-accent hover:underline max-md:min-h-[44px]" @click="w.write()">{{ line.action }}</button>
        <span v-else-if="cost && (captioned || w.next)" class="tnum max-w-full truncate text-cap font-normal text-fg-3">{{ cost }}</span>
      </template>
    </div>

    <div v-if="w.state === 'review'" class="flex gap-1">
      <button ref="keepButton" type="button" class="btn btn-secondary max-md:min-h-[44px] max-md:flex-1" :disabled="w.keeping" @click="w.keep()">Keep</button>
      <button type="button" class="btn btn-ghost max-md:min-h-[44px] max-md:flex-1" :disabled="w.keeping" @click="w.undo()">Undo</button>
    </div>
    <form v-else-if="described || captioned" class="flex min-w-0 overflow-hidden rounded-md border border-line-strong focus-within:border-accent" :class="{ 'opacity-60': w.state === 'writing' }" @submit.prevent="canWrite && w.write()">
      <input
        ref="ask"
        v-model="w.change"
        class="h-8 min-w-0 flex-1 bg-app px-2.5 text-small outline-none placeholder:text-fg-3 max-md:h-[44px] max-md:text-body"
        :aria-label="captioned ? 'What to change' : 'What to stress, if anything'"
        :placeholder="captioned ? (narrow ? 'What to change' : 'Say what to change') : narrow ? 'What to stress' : 'Say what to stress, if anything'"
        maxlength="500"
        autocomplete="off"
        :disabled="w.state === 'writing'"
      />
      <button type="submit" class="flex shrink-0 items-center gap-1.5 border-l border-line-strong bg-raised px-3 text-small font-medium hover:bg-hover disabled:opacity-50" :disabled="w.state === 'writing' || !canWrite">
        <Icon name="sparkles" class="text-accent" /> {{ captioned ? "Write again" : "Write" }}
      </button>
    </form>

    <template v-if="prompt && made && 'model' in made && w.state !== 'writing'">
      <button type="button" class="justify-self-start text-cap font-medium text-accent hover:underline max-md:min-h-[44px]" :aria-expanded="promptOpen" :aria-controls="`${id}-prompt`" @click="togglePrompt">{{ promptOpen ? "Hide the prompt" : "See the prompt" }}</button>
      <p v-if="promptOpen" :id="`${id}-prompt`" class="max-h-60 overflow-y-auto text-cap leading-relaxed whitespace-pre-line text-fg-3 wrap-anywhere" tabindex="0" role="region" aria-label="Prompt sent to the AI">
        <span v-if="promptText === null" class="bone block h-4 w-40" aria-hidden="true" /><template v-else>{{ promptText }}</template>
      </p>
    </template>
  </div>
</template>

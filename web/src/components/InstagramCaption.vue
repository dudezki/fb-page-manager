<script setup lang="ts">
import { computed, nextTick, reactive, ref, useId, watch } from "vue";
import { RouterLink } from "vue-router";
import type { useInstagramWords } from "../composables/useInstagramWords";
import { modelName, replyCost } from "../lib/automationApi";
import { CAPTION_MAX, captionLength } from "../lib/instagramApi";
import { rewriteDiff } from "../lib/wordDiff";
import AiStatus from "./AiStatus.vue";
import Icon from "./Icon.vue";

/** The Instagram caption and AI's help with it (Figma 102): one line for where the caption comes from, then the field. */
const props = defineProps<{ words: ReturnType<typeof useInstagramWords>; /** The video is on Facebook, so its caption can't be written here first. */ posted?: boolean; disabled?: boolean }>();
const w = reactive(props.words);
const id = useId();
const narrow = window.matchMedia("(max-width: 767px)").matches;

const busy = computed(() => w.state === "writing" || w.state === "loading");
/** A posted video without a caption: the person says what it is about instead. */
const tell = computed(() => w.state === "none" && !w.readable && !!props.posted);
const canAsk = computed(() => w.state === "ready" || w.state === "review" || tell.value);
const shown = computed(() => w.next ?? w.saved);
const made = computed(() => (shown.value ? [modelName(shown.value.model), replyCost(shown.value.costUsd)].filter(Boolean).join(" · ") : ""));
const line = computed((): { text: string; icon: "sparkles" | "check" | "alert"; tone: string; action?: string; to?: object } => {
  const quiet = { icon: "sparkles", tone: "text-fg-2" } as const;
  switch (w.state) {
    case "ready":
      return w.outdated ? { ...quiet, text: "Facebook caption changed since" } : { text: "Written for Instagram", icon: "check", tone: "text-ok" };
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
      // The movie page's column is narrow: the short label keeps the button on the same row.
      if (!w.readable) return { ...quiet, text: props.posted ? "This video has no caption to read" : "Write a caption or description first" };
      return { ...quiet, text: !w.follows ? "Your own caption" : w.hasText ? (props.posted ? "From the Facebook caption" : "The shared caption") : "No caption yet", action: "Write for Instagram" };
  }
});
const length = computed(() => captionLength(w.next?.caption ?? w.caption));
const promptOpen = ref(false);

const keepButton = ref<HTMLButtonElement | null>(null);
const stopButton = ref<HTMLButtonElement | null>(null);
const writeButton = ref<HTMLButtonElement | null>(null);
const ask = ref<HTMLInputElement | null>(null);
const root = ref<HTMLElement | null>(null);
/** The button that had the focus is gone, so it moves to what comes next. */
watch(
  () => w.state,
  async (now) => {
    const had = root.value?.contains(document.activeElement);
    await nextTick();
    if (!had || root.value?.contains(document.activeElement)) return;
    (now === "writing" ? stopButton : now === "review" ? keepButton : ask.value ? ask : writeButton).value?.focus({ preventScroll: true });
  },
);
</script>

<template>
  <div ref="root" class="grid grid-cols-[minmax(0,1fr)] gap-3">
    <div class="flex min-h-6 min-w-0 flex-wrap items-center gap-x-3 text-small font-medium">
      <template v-if="w.state === 'writing'">
        <AiStatus state="working" :steps="['Writing the caption…']" :started-at="w.startedAt" class="flex-1 [&>.font-mono]:ml-auto" />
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

    <div v-if="canAsk" class="grid gap-1.5">
      <form class="flex min-w-0 overflow-hidden rounded-md border border-line-strong focus-within:border-accent" @submit.prevent="w.write()">
        <input
          ref="ask"
          v-model="w.change"
          class="h-8 min-w-0 flex-1 bg-app px-2.5 text-small outline-none placeholder:text-fg-3 max-md:h-[44px] max-md:text-body"
          :aria-label="tell ? 'What the video is about' : 'What to change'"
          :placeholder="tell ? 'Say what it is about' : narrow ? 'What to change' : 'Say what to change'"
          maxlength="500"
          autocomplete="off"
          :disabled="disabled"
        />
        <button type="submit" class="flex shrink-0 items-center gap-1.5 border-l border-line-strong bg-raised px-3 text-small font-medium hover:bg-hover disabled:opacity-50" :disabled="disabled || (tell && !w.change.trim())">
          <Icon name="sparkles" class="text-accent" /> {{ tell ? "Write" : "Write again" }}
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

    <div class="min-w-0">
      <component :is="busy || w.next ? 'span' : 'label'" :for="busy || w.next ? undefined : `${id}-caption`" class="label">Instagram caption</component>
      <div v-if="busy" class="grid min-h-[152px] content-start gap-3 rounded-md border border-line-strong bg-app px-2.5 py-3.5" aria-hidden="true">
        <span v-for="r in ['92%', '78%', '85%', '48%']" :key="r" class="ai-ghost h-2" :style="{ width: r }" />
      </div>
      <p v-else-if="w.next" class="field ai-reveal max-h-80 min-h-[152px] overflow-y-auto leading-relaxed whitespace-pre-wrap wrap-anywhere [border-color:var(--color-accent)]" tabindex="0" role="region" aria-label="New Instagram caption, with changes marked">
        <template v-for="(r, i) in rewriteDiff(w.caption, w.next.caption)" :key="i"><del v-if="r.removed" class="text-fg-3">{{ r.text }}</del><ins v-else-if="r.added" class="text-accent no-underline">{{ r.text }}</ins><template v-else>{{ r.text }}</template></template>
      </p>
      <textarea v-else :id="`${id}-caption`" v-model="w.caption" :disabled="disabled" class="field block max-h-80 min-h-[152px] resize-y leading-relaxed field-sizing-content max-md:text-body" />
      <p v-if="!busy && length > CAPTION_MAX * 0.9" class="tnum mt-1 text-cap" :class="length > CAPTION_MAX ? 'text-bad' : 'text-fg-3'">{{ length }} of {{ CAPTION_MAX }}</p>
    </div>
  </div>
</template>

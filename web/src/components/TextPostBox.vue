<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useId, watch } from "vue";
import { api, type AiRequestRef, type CaptionRefinement } from "../api";
import { useAiJob } from "../composables/useAiJob";
import AiStatus from "./AiStatus.vue";
import Drawer from "./Drawer.vue";
import Icon, { type IconName } from "./Icon.vue";
import { textDiff } from "./pageData/textDiff";

/**
 * A text post's writing box (concept 77 C): one box with a wand, like the Inbox reply box. The wand writes the post
 * from the Page's voice: say what it's about or pick a start. With text in the box it offers changes, and a rewrite
 * shows as a diff and replaces the text only on Keep; until then the page cannot post. Nothing is posted from here.
 */
const props = defineProps<{ pageId: string; pageName: string; maxLength: number; aiReady: boolean }>();
const text = defineModel<string>({ required: true });
const emit = defineEmits<{ hashtags: [string[]]; request: [AiRequestRef | null]; reviewing: [boolean] }>();

const uid = useId();
interface Action {
  label: string;
  icon: IconName;
  /** What the operator asks; for a start, the topic. */
  notes?: string;
  refinement?: CaptionRefinement;
}
const actions = computed<{ section: string; items: Action[] }[]>(() =>
  text.value.trim()
    ? [
        {
          section: "Change the post",
          items: [
            { label: "Shorter", icon: "minus", refinement: "shorter" },
            { label: "Warmer", icon: "heart", refinement: "warmer" },
            { label: `More like ${props.pageName}`, icon: "sparkles", refinement: "in_voice" },
            { label: "Stronger first line", icon: "bolt", refinement: "stronger_hook" },
            { label: "Fix spelling and grammar", icon: "check", refinement: "fix_spelling" },
          ],
        },
        { section: "", items: [{ label: "Start over", icon: "refresh" }] },
      ]
    : [
        {
          section: "Start from",
          items: [
            { label: "A casual life update", icon: "edit", notes: "A casual, everyday life update." },
            { label: "Ask fans a question", icon: "comment", notes: "Ask fans an easy, fun question they will want to answer." },
            { label: "Tease what's coming next", icon: "star", notes: "Tease something coming soon, without inventing details." },
          ],
        },
      ],
);
const flat = computed(() => actions.value.flatMap((s) => s.items));

// ---- Menu ----
const menuOpen = ref(false);
const active = ref(0);
const instruction = ref("");
const wandBtn = ref<HTMLButtonElement | null>(null);
const menuEl = ref<HTMLElement | null>(null);
const menuInput = ref<HTMLInputElement | null>(null);
const box = ref<HTMLTextAreaElement | null>(null);
const root = ref<HTMLElement | null>(null);

async function openMenu() {
  if (working.value || review.value || !props.aiReady) return;
  menuOpen.value = true;
  active.value = 0;
  await nextTick();
  menuInput.value?.focus();
}
function closeMenu(focusWand = true) {
  menuOpen.value = false;
  instruction.value = "";
  if (focusWand) wandBtn.value?.focus();
}
function onMenuKey(e: KeyboardEvent) {
  if (e.key === "Escape") {
    e.preventDefault();
    closeMenu();
  } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    const n = flat.value.length;
    active.value = (active.value + (e.key === "ArrowDown" ? 1 : n - 1)) % n;
  } else if (e.key === "Enter" && !e.isComposing && (e.target as HTMLElement).tagName === "INPUT") {
    e.preventDefault();
    submitMenu();
  }
}
function submitMenu() {
  const typed = instruction.value.trim();
  if (typed) void run(text.value.trim() ? { label: typed, icon: "wand", notes: typed, refinement: "custom" } : { label: typed, icon: "wand", notes: typed });
  else void run(flat.value[active.value]!);
}
function onDocDown(e: PointerEvent) {
  if (!menuOpen.value) return;
  const t = e.target as Node;
  if (menuEl.value?.contains(t) || wandBtn.value?.contains(t)) return;
  closeMenu(false);
}
function onShortcut(e: KeyboardEvent) {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "j" && root.value?.contains(document.activeElement)) {
    e.preventDefault();
    if (menuOpen.value) closeMenu();
    else void openMenu();
  }
}
onMounted(() => {
  document.addEventListener("pointerdown", onDocDown);
  document.addEventListener("keydown", onShortcut);
});
onBeforeUnmount(() => {
  document.removeEventListener("pointerdown", onDocDown);
  document.removeEventListener("keydown", onShortcut);
  ctl?.abort();
  if (review.value) emit("reviewing", false);
});

// ---- Running ----
const job = useAiJob();
const working = computed(() => job.state.value === "working");
let ctl: AbortController | null = null;
const stoppedNote = ref(false);
const provider = ref<string | null>(null);
const review = ref<{ before: string; after: string; label: string } | null>(null);
const body = (a: Action) => ({
  characterId: null,
  scene: "",
  notes: a.notes,
  refinement: a.refinement && text.value.trim() ? a.refinement : undefined,
  current: a.refinement && text.value.trim() ? text.value : undefined,
  textOnly: true,
});

async function run(a: Action) {
  if (working.value) return;
  closeMenu(false);
  ctl = new AbortController();
  stoppedNote.value = false;
  const before = text.value;
  const rewrite = !!a.refinement && !!before.trim();
  job.start(rewrite ? [`${a.label}…`] : [`Reading ${props.pageName}'s voice and rules…`, `Writing as ${props.pageName}…`]);
  try {
    const r = await api.postCaption(props.pageId, body(a), ctl.signal);
    provider.value = r.provider;
    emit("request", r.request);
    job.clear();
    if (rewrite) {
      // The post keeps the person's own text until they keep the change.
      if (r.caption !== before) review.value = { before, after: r.caption, label: a.label };
    } else {
      text.value = r.caption;
      if (r.hashtags.length) emit("hashtags", r.hashtags);
      await nextTick();
      box.value?.focus();
    }
  } catch (e) {
    if (ctl?.signal.aborted) {
      job.fail("Stopped · nothing kept");
      stoppedNote.value = true;
    } else job.fail(e instanceof Error ? e.message : String(e));
  } finally {
    ctl = null;
  }
}
const diff = computed(() => (review.value ? textDiff(review.value.before, review.value.after) : []));
watch(review, (r) => emit("reviewing", !!r));
async function keep() {
  if (!review.value) return;
  text.value = review.value.after;
  review.value = null;
  await nextTick();
  box.value?.focus();
}
async function undo() {
  if (!review.value) return;
  review.value = null;
  await nextTick();
  box.value?.focus();
}

// ---- Show prompt ----
const promptOpen = ref(false);
const promptText = ref<{ system: string; prompt: string } | null>(null);
const promptError = ref<string | null>(null);
async function showPrompt() {
  const typed = instruction.value.trim();
  const a: Action = typed ? { label: typed, icon: "wand", notes: typed, refinement: text.value.trim() ? "custom" : undefined } : flat.value[active.value]!;
  closeMenu(false);
  promptOpen.value = true;
  promptText.value = null;
  promptError.value = null;
  try {
    promptText.value = await api.postCaptionPrompt(props.pageId, body(a));
  } catch (e) {
    promptError.value = e instanceof Error ? e.message : String(e);
  }
}
</script>

<template>
  <div ref="root" class="relative">
    <div
      v-if="menuOpen"
      ref="menuEl"
      role="dialog"
      :aria-label="text.trim() ? 'Change the post with AI' : 'Write the post with AI'"
      class="absolute bottom-full left-0 z-40 mb-2 flex w-[360px] max-w-full flex-col overflow-hidden rounded-xl border border-line-strong bg-raised shadow-2xl"
      @keydown="onMenuKey"
    >
      <form class="flex items-center gap-2 border-b border-line py-1.5 pr-1.5 pl-3" @submit.prevent="submitMenu">
        <Icon name="wand" :size="16" class="shrink-0 text-accent" />
        <label class="min-w-0 flex-1">
          <span class="sr-only">{{ text.trim() ? "Tell the AI what to change" : "Tell the AI what to post about" }}</span>
          <input
            ref="menuInput"
            v-model="instruction"
            maxlength="500"
            class="h-9 w-full bg-transparent text-[14px] outline-none placeholder:text-fg-3 max-md:h-11 max-md:text-[16px]"
            :placeholder="text.trim() ? 'Tell the AI what to change…' : 'Tell the AI what to post about…'"
            :aria-activedescendant="instruction.trim() ? undefined : `${uid}-act-${active}`"
            :aria-controls="`${uid}-acts`"
          />
        </label>
        <button type="submit" class="grid size-7 shrink-0 place-items-center rounded-md bg-accent text-accent-on max-md:size-11" aria-label="Run">
          <Icon name="arrow-up" :size="16" />
        </button>
      </form>
      <div :id="`${uid}-acts`" role="listbox" :aria-label="text.trim() ? 'Quick changes' : 'Quick starts'">
        <div v-for="(s, si) in actions" :key="si" class="py-1.5" :class="{ 'border-t border-line': si > 0 }">
          <p v-if="s.section" class="px-3 py-1 text-cap text-fg-3" aria-hidden="true">{{ s.section }}</p>
          <button
            v-for="a in s.items"
            :id="`${uid}-act-${flat.indexOf(a)}`"
            :key="a.label"
            type="button"
            role="option"
            :aria-selected="flat.indexOf(a) === active && !instruction.trim()"
            class="flex w-full items-center gap-2.5 px-3 py-2 text-left text-small max-md:min-h-11 max-md:text-[16px]"
            :class="flat.indexOf(a) === active && !instruction.trim() ? 'bg-hover' : 'hover:bg-hover'"
            @pointerenter="active = flat.indexOf(a)"
            @click="run(a)"
          >
            <Icon :name="a.icon" :size="16" class="shrink-0 text-fg-2" />
            <span class="min-w-0 flex-1 truncate">{{ a.label }}</span>
            <span v-if="flat.indexOf(a) === active && !instruction.trim()" class="text-cap text-fg-3 max-md:hidden" aria-hidden="true">↵</span>
          </button>
        </div>
      </div>
      <div class="flex items-center gap-2 border-t border-line px-3 py-2 text-cap">
        <span class="min-w-0 flex-1 truncate text-fg-3">{{ provider ? `${provider} · ` : "" }}reads {{ pageName }}'s voice and rules</span>
        <button type="button" class="shrink-0 font-medium text-fg-2 hover:text-fg max-md:min-h-11" @click="showPrompt">Show prompt</button>
      </div>
    </div>

    <div class="rounded-lg border bg-surface" :class="menuOpen ? 'border-accent' : 'border-line-strong focus-within:border-accent'">
      <div v-if="working && !text" class="flex min-h-[112px] flex-col gap-2 px-3 pt-3 pb-2" aria-hidden="true">
        <span class="bone h-2.5 w-11/12" /><span class="bone h-2.5 w-4/5" /><span class="bone h-2.5 w-1/2" />
      </div>
      <button
        v-else-if="review"
        type="button"
        class="block max-h-[50vh] min-h-[112px] w-full overflow-y-auto px-3 pt-2.5 pb-1.5 text-left text-[14px] leading-5 break-words whitespace-pre-wrap max-md:text-[16px]"
        :aria-label="`AI change: ${review.label}. Activate to keep it and edit.`"
        @click="keep"
      >
        <template v-for="(d, i) in diff" :key="i"
          ><del v-if="d.kind === 'removed'" class="text-fg-3">{{ d.text }}</del
          ><ins v-else-if="d.kind === 'added'" class="text-accent underline underline-offset-2">{{ d.text }}</ins
          ><template v-else>{{ d.text }}</template></template
        >
      </button>
      <template v-else>
        <label class="sr-only" :for="`${uid}-box`">Post</label>
        <textarea
          :id="`${uid}-box`"
          ref="box"
          v-model="text"
          class="block max-h-[50vh] min-h-[112px] w-full resize-y bg-transparent px-3 pt-2.5 pb-1.5 text-[14px] leading-5 outline-none placeholder:text-fg-3 max-md:text-[16px]"
          :maxlength="maxLength"
          :disabled="working"
          :placeholder="aiReady ? 'Write the post, or use the wand.' : 'Write the post.'"
        />
      </template>
      <div class="flex items-center gap-1.5 p-1.5">
        <button
          v-if="aiReady"
          ref="wandBtn"
          type="button"
          class="grid size-8 shrink-0 place-items-center rounded-md text-accent hover:bg-accent-soft disabled:opacity-40 max-md:size-11"
          :class="{ 'bg-accent-soft': menuOpen }"
          :disabled="working || !!review"
          :aria-expanded="menuOpen"
          aria-haspopup="dialog"
          aria-label="Write with AI"
          title="Write with AI (⌘J)"
          @click="menuOpen ? closeMenu() : openMenu()"
        >
          <Icon name="wand" :size="16" />
        </button>
        <AiStatus v-if="working" state="working" :steps="job.steps.value" :started-at="job.startedAt.value" class="min-w-0 flex-1" />
        <span v-else-if="review" class="min-w-0 flex-1 truncate text-cap text-fg-3">{{ review.label }}{{ provider ? ` · ${provider}` : "" }}</span>
        <span v-else-if="text && provider" class="min-w-0 flex-1 truncate text-cap text-fg-3">AI draft · {{ provider }}</span>
        <span v-else class="flex-1" />
        <button v-if="working" type="button" class="btn shrink-0 bg-bad text-app max-md:min-h-11" @click="ctl?.abort()">Stop</button>
        <template v-else-if="review">
          <button type="button" class="btn btn-ghost max-md:min-h-11" @click="undo">Undo</button>
          <button type="button" class="btn btn-primary max-md:min-h-11" @click="keep">Keep <Icon name="check" :size="14" /></button>
        </template>
        <span v-else class="tnum shrink-0 px-1.5 text-cap text-fg-3">{{ text.length }} characters</span>
      </div>
    </div>
    <p v-if="review" class="mt-2 text-cap text-fg-3">Posting comes back once you keep or undo.</p>
    <AiStatus v-if="job.state.value === 'failed'" state="failed" :label="job.label.value" class="mt-2 min-w-0" @retry="openMenu" />
    <p v-if="stoppedNote" class="mt-1 text-cap text-fg-3">The provider may still charge for this.</p>

    <Drawer :open="promptOpen" title="The AI's prompt" @close="promptOpen = false">
      <p v-if="promptError" role="alert" class="text-small text-bad">{{ promptError }}</p>
      <div v-else-if="!promptText" class="flex flex-col gap-2" aria-hidden="true"><span class="bone h-3 w-full" /><span class="bone h-3 w-4/5" /></div>
      <template v-else>
        <h3 class="text-cap font-medium text-fg-2">Instructions</h3>
        <pre class="mt-1 mb-5 font-sans text-cap whitespace-pre-wrap text-fg-2">{{ promptText.system }}</pre>
        <h3 class="text-cap font-medium text-fg-2">This post</h3>
        <pre class="mt-1 font-sans text-cap whitespace-pre-wrap text-fg-2">{{ promptText.prompt }}</pre>
      </template>
    </Drawer>
  </div>
</template>

<script lang="ts">
/** Photos attached but not sent, by thread, so switching chats keeps them. Gone on reload; the text is saved as a draft. */
const attached = new Map<string, string>();
</script>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useId, watch } from "vue";
import AiKeyNotice from "../AiKeyNotice.vue";
import AiStatus from "../AiStatus.vue";
import CaptionTools from "../CaptionTools.vue";
import Drawer from "../Drawer.vue";
import Icon, { type IconName } from "../Icon.vue";
import IconButton from "../IconButton.vue";
import { textDiff } from "../pageData/textDiff";
import PhotoPicker from "./PhotoPicker.vue";
import { aiImageUrl } from "../../api";
import { useAiJob } from "../../composables/useAiJob";
import { useAppStore } from "../../stores/app";
import { useAiReady } from "../../lib/aiReady";
import { modelName, replyCost } from "../../lib/automationApi";
import { ApiError, canTranslate, findGaps, gapParts, INBOX_LIMITS, inboxApi, type SavedReply, type ThreadDetail } from "../../lib/inboxApi";

/**
 * The reply box (concept 27d): one text box with a wand and Send, like Teams. The wand opens the AI: say what to
 * write or pick an action. A draft lands in the box as plain text; a rewrite of your text shows as a diff first
 * (Keep or Undo). The translate icon turns your text into the person's language the same way. Nothing is sent without pressing Send. The text saves as a draft while typing.
 *
 * mode (messages only): "open" sends normally. "agent" and "closed" are past Facebook's 24 hours: until Meta
 * approves this app's Human Agent permission the reply is copied and sent from Facebook.
 * Mount one per thread (keyed by thread id).
 */
const props = defineProps<{ detail: ThreadDetail; pageName: string; mode: "open" | "agent" | "closed" | null; testing?: boolean }>();
const emit = defineEmits<{ sent: [ThreadDetail]; draft: [boolean] }>();

/** Flip when Meta approves Human Agent: replies from 24 hours to 7 days then send from here again. */
const HUMAN_AGENT_APPROVED = false;

const uid = useId();
const app = useAppStore();
const thread = computed(() => props.detail.thread);
const isMessage = computed(() => thread.value.kind === "message");
const max = computed(() => (isMessage.value ? INBOX_LIMITS.message : thread.value.source === "instagram" ? INBOX_LIMITS.instagram : INBOX_LIMITS.comment));
const first = computed(() => (thread.value.personName || "them").split(/\s+/)[0]!);
const copyMode = computed(() => props.mode === "closed" || (props.mode === "agent" && !HUMAN_AGENT_APPROVED));

const text = ref(props.detail.draft?.text ?? "");
const provider = ref<string | null>(props.detail.draft?.provider ?? null);
/** The assistant's reply waiting here because it was not sent: from Test, or held back. */
const autoRun = ref(props.detail.draft?.run ?? null);
const autoLine = computed(() => {
  const r = autoRun.value;
  if (!r || !text.value) return null;
  const what = props.testing || r.outcome === "test" ? "Test reply · not sent" : `The assistant didn’t send this${r.reason ? `: ${r.reason}` : ""}`;
  return [what, r.provider && modelName(r.provider), r.provider && replyCost(r.costUsd)].filter(Boolean).join(" · ");
});
const error = ref<string | null>(null);
const sending = ref(false);
const copied = ref(false);

// ---- One photo from Assets (Figma 45) ----------------------------------------------------------
/** Assets belongs to the super admin. Facebook takes a photo only in the first 24 hours of a chat. */
const canAttach = computed(() => app.isOwner && !copyMode.value && thread.value.source === "facebook"); // a reply on YouTube or Instagram is text only
const photo = ref<string | null>(attached.get(props.detail.thread.id) ?? null);
const photoOpen = ref(false);
function setPhoto(id: string | null) {
  photo.value = id;
  photoOpen.value = false;
  error.value = null;
  if (id) attached.set(thread.value.id, id);
  else attached.delete(thread.value.id);
}

// ---- Saved replies ------------------------------------------------------------------------------
const savedOpen = ref(false);
const savedQuery = ref("");
const savedActive = ref(0);
const savedBtn = ref<HTMLButtonElement | null>(null);
const savedEl = ref<HTMLElement | null>(null);
const savedInput = ref<HTMLInputElement | null>(null);
const savedShown = computed(() => {
  const q = savedQuery.value.trim().toLowerCase();
  return props.detail.savedReplies.filter((r) => !q || `${r.name} ${r.text}`.toLowerCase().includes(q));
});
watch(savedShown, () => (savedActive.value = 0));
async function openSaved() {
  if (menuOpen.value) closeMenu(false);
  savedQuery.value = "";
  savedActive.value = 0;
  savedOpen.value = true;
  await nextTick();
  savedInput.value?.focus();
}
function closeSaved(focusButton = true) {
  savedOpen.value = false;
  if (focusButton) savedBtn.value?.focus();
}
function onSavedKey(e: KeyboardEvent) {
  const n = savedShown.value.length;
  if (e.key === "Escape") {
    e.preventDefault();
    closeSaved();
  } else if ((e.key === "ArrowDown" || e.key === "ArrowUp") && n) {
    e.preventDefault();
    savedActive.value = (savedActive.value + (e.key === "ArrowDown" ? 1 : n - 1)) % n;
    void nextTick(() => document.getElementById(`${uid}-saved-${savedActive.value}`)?.scrollIntoView({ block: "nearest" }));
  } else if (e.key === "Enter" && !e.isComposing && (e.target as HTMLElement).tagName === "INPUT") {
    e.preventDefault();
    const r = savedShown.value[savedActive.value];
    if (r) void useSaved(r);
  }
}
/** Puts the reply where the cursor is, to edit before sending. What was already written stays. */
async function useSaved(r: SavedReply) {
  closeSaved(false);
  await nextTick();
  const el = box.value;
  if (!el) return;
  if (text.value.length + r.text.length > max.value) {
    error.value = `That reply doesn't fit: the limit is ${max.value.toLocaleString()} characters. Clear some text first.`;
    return;
  }
  el.focus();
  // insertText keeps the browser's undo; setRangeText is the fallback.
  if (!document.execCommand("insertText", false, r.text)) {
    el.setRangeText(r.text, el.selectionStart, el.selectionEnd, "end");
    el.dispatchEvent(new Event("input", { bubbles: true }));
  }
}

// ---- Draft auto-save -------------------------------------------------------------------------
let saved = text.value;
let timer: ReturnType<typeof setTimeout> | undefined;
const saveFailed = ref(false);
async function save() {
  clearTimeout(timer);
  const body = text.value;
  if (body === saved) return;
  try {
    await inboxApi.saveDraft(thread.value.id, body);
    saved = body;
    saveFailed.value = false;
    emit("draft", !!body.trim());
  } catch {
    saveFailed.value = true;
  }
}
function onInput() {
  error.value = null;
  if (!text.value.trim()) provider.value = autoRun.value = null; // an emptied box is no longer an AI draft
  clearTimeout(timer);
  timer = setTimeout(save, 800);
}
function onUnload() {
  if (text.value === saved) return;
  void fetch(`/api/inbox/threads/${encodeURIComponent(thread.value.id)}/draft`, {
    method: "PUT",
    credentials: "same-origin",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ text: text.value }),
    keepalive: true,
  });
}

// ---- The wand menu -----------------------------------------------------------------------------
interface Action {
  label: string;
  icon: IconName;
  /** Added to the AI's prompt; empty means "draft from the conversation". */
  instruction: string;
  /** Rewrite the text in the box (true) or write a fresh reply (false). */
  rewrite: boolean;
}
const actions = computed<{ section: string | null; items: Action[] }[]>(() =>
  text.value.trim()
    ? [
        {
          section: "Change the draft",
          items: [
            { label: "Shorter", icon: "edit", instruction: "Make it shorter. Keep the meaning and the voice.", rewrite: true },
            { label: "Warmer", icon: "heart", instruction: "Make it warmer and friendlier.", rewrite: true },
            { label: `More playful, as ${props.pageName}`, icon: "sparkles", instruction: `Make it more playful, in ${props.pageName}'s voice.`, rewrite: true },
            { label: "Fix spelling and grammar", icon: "check", instruction: "Fix spelling and grammar only. Change nothing else.", rewrite: true },
          ],
        },
        { section: null, items: [{ label: "Start over from the chat", icon: "refresh", instruction: "", rewrite: false }] },
      ]
    : [
        {
          section: "Start from this chat",
          items: [
            { label: "Draft a reply", icon: "sparkles", instruction: "", rewrite: false },
            { label: `Answer ${first.value}'s question`, icon: "edit", instruction: `Answer ${first.value}'s latest question directly.`, rewrite: false },
            { label: `Thank ${first.value}`, icon: "check", instruction: `Thank ${first.value} warmly and personally.`, rewrite: false },
          ],
        },
      ],
);
const flat = computed(() => actions.value.flatMap((s) => s.items));
const menuOpen = ref(false);
const active = ref(0);
const instruction = ref("");
const wandBtn = ref<HTMLButtonElement | null>(null);
const menuEl = ref<HTMLElement | null>(null);
const menuInput = ref<HTMLInputElement | null>(null);
const root = ref<HTMLElement | null>(null);

const aiReady = useAiReady("text", () => props.detail.thread.pageId);
async function openMenu() {
  if (working.value || review.value) return;
  savedOpen.value = false;
  menuOpen.value = true;
  active.value = 0;
  await nextTick();
  if (aiReady.value) menuInput.value?.focus();
  else (menuEl.value?.querySelector<HTMLElement>("a") ?? menuEl.value)?.focus();
}
function closeMenu(focusWand = true) {
  menuOpen.value = false;
  instruction.value = "";
  if (focusWand) wandBtn.value?.focus();
}
const toggleMenu = () => (menuOpen.value ? closeMenu() : openMenu());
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
/** Enter or ↑: a typed instruction wins; otherwise the highlighted action. */
function submitMenu() {
  const typed = instruction.value.trim();
  if (typed) void run({ label: typed, icon: "wand", instruction: typed, rewrite: !!text.value.trim() });
  else void run(flat.value[active.value]!);
}
function onDocDown(e: PointerEvent) {
  const t = e.target as Node;
  if (savedOpen.value && !savedEl.value?.contains(t) && !savedBtn.value?.contains(t)) closeSaved(false);
  if (!menuOpen.value) return;
  if (menuEl.value?.contains(t) || wandBtn.value?.contains(t)) return;
  closeMenu(false);
}
function onKeyShortcut(e: KeyboardEvent) {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "j" && root.value?.contains(document.activeElement)) {
    e.preventDefault();
    toggleMenu();
  }
}
onMounted(() => {
  window.addEventListener("pagehide", onUnload);
  document.addEventListener("pointerdown", onDocDown);
  document.addEventListener("keydown", onKeyShortcut);
});
onBeforeUnmount(() => {
  window.removeEventListener("pagehide", onUnload);
  document.removeEventListener("pointerdown", onDocDown);
  document.removeEventListener("keydown", onKeyShortcut);
  ctl?.abort();
  void save();
});

// ---- Running the AI ----------------------------------------------------------------------------
const job = useAiJob();
const working = computed(() => job.state.value === "working");
let ctl: AbortController | null = null;
const stoppedNote = ref(false);
/** A rewrite waiting for Keep or Undo: the text before and after, and what was asked. */
const review = ref<{ before: string; after: string; label: string; provider: string | null } | null>(null);
/** What "Try again" does after a failure. */
let retry: () => void = openMenu;

function run(a: Action) {
  const rewrite = a.rewrite && !!text.value.trim();
  const fanItems = props.detail.items.filter((i) => !i.fromPage).length;
  return ask({
    rewrite,
    steps: rewrite
      ? [`${a.label}…`]
      : [
          `Reading ${fanItems} ${isMessage.value ? "message" : "comment"}${fanItems === 1 ? "" : "s"}${props.detail.notes.trim() ? ", your notes" : ""} and ${props.pageName}'s persona…`,
          `Writing as ${props.pageName}…`,
        ],
    retry: openMenu,
    call: async (signal, before) => ({ ...(await inboxApi.aiDraft(thread.value.id, { instruction: a.instruction || undefined, current: rewrite ? before : undefined }, signal)), label: a.label }),
  });
}

// ---- Translating the draft into the person's language: a rewrite like any other, so Keep or Undo ----------
const their = computed(() => (thread.value.personName ? `${first.value}'s` : "their"));
/** Only when they have written words that show their language. */
const canMatch = computed(() => aiReady.value && props.detail.items.some(canTranslate));
function translate() {
  if (!text.value.trim() || review.value || sending.value) return;
  return ask({
    rewrite: true,
    steps: [`Translating to ${their.value} language…`],
    retry: translate,
    call: async (signal, before) => {
      const r = await inboxApi.translateDraft(thread.value.id, before, signal);
      return { ...r, label: r.draft ? [`Translated to ${r.language || `${their.value} language`}`, replyCost(r.costUsd)].filter(Boolean).join(" · ") : `Already in ${r.language || `${their.value} language`}`, same: !r.draft };
    },
  });
}

/** One AI request on the box. A rewrite waits for Keep or Undo; a new draft goes straight in. */
async function ask(o: {
  rewrite: boolean;
  steps: string[];
  retry: () => void;
  call: (signal: AbortSignal, before: string) => Promise<{ text: string; provider: string; label: string; same?: boolean }>;
}) {
  if (working.value) return;
  closeMenu(false);
  retry = o.retry;
  ctl = new AbortController();
  error.value = null;
  stoppedNote.value = false;
  const before = text.value;
  const providerBefore = provider.value;
  job.start(o.steps);
  await save();
  try {
    const r = await o.call(ctl.signal, before);
    if (r.same) return job.done(r.label);
    provider.value = r.provider;
    autoRun.value = null;
    job.clear();
    if (o.rewrite && r.text !== before) {
      // The server saved the new text as the draft; Undo saves the old one back.
      review.value = { before, after: r.text, label: r.label, provider: providerBefore };
      text.value = saved = r.text;
    } else {
      text.value = saved = r.text;
      await nextTick();
      box.value?.focus();
    }
    emit("draft", true);
  } catch (e) {
    if (ctl?.signal.aborted || (e instanceof ApiError && e.status === 499)) {
      job.fail("Stopped · nothing kept");
      stoppedNote.value = true;
    } else job.fail(e instanceof Error ? e.message : String(e));
  } finally {
    ctl = null;
  }
}

// ---- The assistant's draft changing while the chat is open ---------------------------------------
type Draft = ThreadDetail["draft"];
const untouchedText = (d: Draft) => (d?.run && !d.updatedByName ? d.text : null);
/** What the assistant wrote, while it is what the box was given. */
let given = untouchedText(props.detail.draft);
let missed = false;
/** A newer draft, or none, replaces the assistant's own words or fills an empty box; never what someone wrote. */
function follow() {
  const d = props.detail.draft;
  const untouched = !!autoRun.value && given !== null && text.value === given;
  if (!untouched && (!d?.run || text.value || saved)) return;
  clearTimeout(timer);
  text.value = saved = d?.text ?? "";
  provider.value = d?.provider ?? null;
  autoRun.value = d?.run ?? null;
  given = untouchedText(d);
}
const occupied = computed(() => working.value || sending.value || !!review.value);
watch(
  () => props.detail.draft,
  () => (occupied.value ? (missed = true) : follow()),
);
watch(occupied, (on) => {
  if (on || !missed) return;
  missed = false;
  follow();
});

const diff = computed(() => (review.value ? textDiff(review.value.before, review.value.after) : []));
async function keep() {
  review.value = null;
  await nextTick();
  box.value?.focus();
}
async function undo() {
  if (!review.value) return;
  text.value = review.value.before;
  provider.value = review.value.provider;
  review.value = null;
  await save();
  await nextTick();
  box.value?.focus();
}

// ---- Show prompt -------------------------------------------------------------------------------
const promptOpen = ref(false);
const promptText = ref<{ system: string; prompt: string; provider: string } | null>(null);
const promptError = ref<string | null>(null);
const menuModel = ref<string | null>(props.detail.draft?.provider ?? null);
watch(provider, (p) => {
  if (p) menuModel.value = p;
});
async function showPrompt() {
  const typed = instruction.value.trim();
  closeMenu(false);
  promptOpen.value = true;
  promptText.value = null;
  promptError.value = null;
  try {
    promptText.value = await inboxApi.draftPrompt(thread.value.id, { instruction: typed || undefined, current: text.value.trim() || undefined });
    menuModel.value = promptText.value.provider;
  } catch (e) {
    promptError.value = e instanceof Error ? e.message : String(e);
  }
}

// ---- Gaps, discard and sending -----------------------------------------------------------------
const gaps = computed(() => findGaps(text.value));
const parts = computed(() => gapParts(text.value));
const gapLine = computed(() => {
  const g = gaps.value;
  if (!g.length) return "";
  const list = g.length === 1 ? `the ${g[0]}` : `${g.slice(0, -1).map((x) => `the ${x}`).join(", ")} and the ${g[g.length - 1]}`;
  return `Fill in ${list} before sending.`;
});
const canSend = computed(() => (!!text.value.trim() || (!!photo.value && canAttach.value)) && !gaps.value.length && !sending.value && !working.value && !review.value);

async function discard() {
  clearTimeout(timer);
  text.value = "";
  setPhoto(null);
  provider.value = null;
  job.clear();
  stoppedNote.value = false;
  try {
    await inboxApi.discardDraft(thread.value.id);
    saved = "";
    emit("draft", false);
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  }
}

async function send() {
  if (!canSend.value) return;
  if (copyMode.value) return copyAndOpen();
  sending.value = true;
  error.value = null;
  clearTimeout(timer);
  try {
    const d = await inboxApi.send(thread.value.id, text.value.trim(), photo.value ?? undefined);
    setPhoto(null);
    if (d.warning) {
      error.value = d.warning; // the photo went out, the text didn't: it stays in the box
      void save();
    } else {
      text.value = saved = "";
      provider.value = null;
      emit("draft", false);
    }
    emit("sent", d);
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e); // the text and photo stay
  } finally {
    sending.value = false;
  }
}

async function copy() {
  try {
    await navigator.clipboard.writeText(text.value);
    copied.value = true;
    setTimeout(() => (copied.value = false), 2000);
  } catch {
    error.value = "Couldn't copy. Select the text and copy it yourself.";
  }
}
const openUrl = computed(() =>
  isMessage.value ? `https://www.facebook.com/${encodeURIComponent(thread.value.pageId)}/inbox` : (thread.value.permalink ?? thread.value.post?.permalink ?? null),
);
/** Past 24 hours: copy the reply and open the Page's inbox on Facebook to paste it. */
async function copyAndOpen() {
  if (!canSend.value) return;
  await copy();
  if (openUrl.value) window.open(openUrl.value, "_blank", "noopener");
}

// The highlight layer scrolls with the textarea.
const box = ref<HTMLTextAreaElement | null>(null);
const layer = ref<HTMLElement | null>(null);
const syncScroll = () => {
  if (layer.value && box.value) layer.value.scrollTop = box.value.scrollTop;
};
function onBoxKey(e: KeyboardEvent) {
  if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
    e.preventDefault();
    void send();
  }
}
</script>

<template>
  <!-- Floats over the chat: the empty band on top lets clicks through to the messages behind it. -->
  <div ref="root" class="pointer-events-none relative flex flex-col gap-2 px-4 pt-12 *:pointer-events-auto pb-[calc(12px+env(safe-area-inset-bottom))] md:px-6 md:pb-4">
    <!-- Wand menu: floats above the box on desktop, a bottom sheet on phones. -->
    <template v-if="menuOpen">
      <div class="fixed inset-0 z-30 bg-black/40 md:hidden" aria-hidden="true" @click="closeMenu(false)" />
      <div
        ref="menuEl"
        role="dialog"
        tabindex="-1"
        :aria-label="text.trim() ? 'Change the draft with AI' : 'Write with AI'"
        class="z-40 flex flex-col overflow-hidden border border-line-strong bg-raised shadow-2xl max-md:fixed max-md:inset-x-0 max-md:bottom-0 max-md:rounded-t-2xl max-md:pb-[env(safe-area-inset-bottom)] md:absolute md:bottom-[calc(100%-28px)] md:left-6 md:w-[380px] md:rounded-xl"
        @keydown="onMenuKey"
      >
        <span class="mx-auto mt-2 mb-1 h-1 w-9 rounded-full bg-line-strong md:hidden" aria-hidden="true" />
        <AiKeyNotice v-if="!aiReady" to="write replies with AI" class="border-0! bg-transparent!" />
        <template v-else>
        <form class="flex items-center gap-2 border-b border-line py-1.5 pr-1.5 pl-3" @submit.prevent="submitMenu">
          <Icon name="wand" :size="16" class="shrink-0 text-accent" />
          <label class="min-w-0 flex-1">
            <span class="sr-only">{{ text.trim() ? "Tell the AI what to change" : "Tell the AI what to say" }}</span>
            <input
              ref="menuInput"
              v-model="instruction"
              :maxlength="INBOX_LIMITS.instruction"
              class="h-9 w-full bg-transparent text-[14px] outline-none placeholder:text-fg-3 max-md:h-11 max-md:text-[16px]"
              :placeholder="text.trim() ? 'Tell the AI what to change…' : 'Tell the AI what to say…'"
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
          <span class="min-w-0 flex-1 truncate text-fg-3">{{ menuModel ? `${menuModel} · ` : "" }}reads this chat, your notes and {{ pageName }}'s persona</span>
          <button type="button" class="shrink-0 font-medium text-fg-2 hover:text-fg max-md:min-h-[44px]" @click="showPrompt">Show prompt</button>
        </div>
        </template>
      </div>
    </template>

    <!-- Saved replies: above the box on desktop, a bottom sheet on phones. -->
    <template v-if="savedOpen">
      <div class="fixed inset-0 z-30 bg-black/40 md:hidden" aria-hidden="true" @click="closeSaved(false)" />
      <div
        ref="savedEl"
        role="dialog"
        aria-label="Saved replies"
        class="z-40 flex flex-col overflow-hidden border border-line-strong bg-raised shadow-2xl max-md:fixed max-md:inset-x-0 max-md:bottom-0 max-md:max-h-[70dvh] max-md:rounded-t-2xl max-md:pb-[env(safe-area-inset-bottom)] md:absolute md:bottom-[calc(100%-28px)] md:left-6 md:max-h-[min(380px,50vh)] md:w-[440px] md:rounded-xl"
        @keydown="onSavedKey"
      >
        <span class="mx-auto mt-2 mb-1 h-1 w-9 shrink-0 rounded-full bg-line-strong md:hidden" aria-hidden="true" />
        <label class="flex shrink-0 items-center gap-2 border-b border-line px-3 py-1.5">
          <Icon name="search" :size="16" class="shrink-0 text-fg-3" />
          <span class="sr-only">Search saved replies</span>
          <input
            ref="savedInput"
            v-model="savedQuery"
            class="h-9 w-full bg-transparent text-[14px] outline-none placeholder:text-fg-3 max-md:h-[44px] max-md:text-[16px]"
            placeholder="Search saved replies"
            role="combobox"
            aria-expanded="true"
            :aria-controls="`${uid}-saved`"
            :aria-activedescendant="savedShown.length ? `${uid}-saved-${savedActive}` : undefined"
          />
        </label>
        <p v-if="!savedShown.length" class="px-3 py-4 text-small text-fg-3">No saved reply matches “{{ savedQuery.trim() }}”.</p>
        <div v-else :id="`${uid}-saved`" role="listbox" aria-label="Saved replies" class="min-h-0 overflow-y-auto overscroll-contain py-1.5 [scrollbar-width:thin]">
          <button
            v-for="(r, i) in savedShown"
            :id="`${uid}-saved-${i}`"
            :key="r.id"
            type="button"
            role="option"
            tabindex="-1"
            :aria-selected="i === savedActive"
            class="flex w-full items-center gap-3 px-3 py-2 text-left max-md:min-h-[56px]"
            :class="{ 'bg-hover': i === savedActive }"
            @pointermove="savedActive = i"
            @click="useSaved(r)"
          >
            <span class="min-w-0 flex-1">
              <span class="block truncate text-small font-medium">{{ r.name }}</span>
              <span class="block truncate text-cap text-fg-2">{{ r.text }}</span>
            </span>
            <span v-if="i === savedActive" class="text-cap text-fg-3 max-md:hidden" aria-hidden="true">↵</span>
          </button>
        </div>
      </div>
    </template>

    <p v-if="autoLine" class="tnum flex items-center gap-1.5 text-cap text-fg-3"><Icon name="flask" :size="13" /> {{ autoLine }}</p>
    <!-- The box: text, then one toolbar row. -->
    <div data-reply-box class="rounded-lg border bg-surface" :class="menuOpen ? 'border-accent' : 'border-line-strong focus-within:border-accent'">
      <div v-if="photo" class="flex items-center gap-3 border-b border-line p-2">
        <img :src="aiImageUrl(photo)" alt="Attached photo" class="h-[60px] w-12 shrink-0 rounded-md bg-raised object-cover" />
        <p class="min-w-0 flex-1 text-small">
          Photo from Assets
          <span class="block text-cap" :class="copyMode ? 'text-warn' : 'text-fg-3'">{{
            copyMode ? "Facebook takes photos only within 24 hours of their last message" : isMessage ? "Sends first, then your text" : "Posts together with your text"
          }}</span>
        </p>
        <button type="button" class="btn btn-ghost size-8 shrink-0 p-0 max-md:size-[44px]" aria-label="Remove the photo" title="Remove the photo" :disabled="sending" @click="setPhoto(null)"><Icon name="x" /></button>
      </div>
      <!-- AI writing: lines the shape of a reply hold the place. -->
      <div v-if="working && !text" class="flex min-h-14 flex-col gap-2 px-3 pt-3 pb-2" aria-hidden="true">
        <span class="bone h-2.5 w-11/12" /><span class="bone h-2.5 w-4/5" /><span class="bone h-2.5 w-1/2" />
      </div>
      <!-- A rewrite: what changed, before it counts. Clicking the text keeps it and lets you edit. -->
      <button
        v-else-if="review"
        type="button"
        class="block max-h-[40vh] w-full overflow-y-auto px-3 pt-2.5 pb-1.5 text-left text-[14px] leading-5 break-words whitespace-pre-wrap max-md:text-[16px]"
        :aria-label="`AI change: ${review.label}. Activate to keep it and edit.`"
        @click="keep"
      >
        <template v-for="(d, i) in diff" :key="i"
          ><del v-if="d.kind === 'removed'" class="text-fg-3">{{ d.text }}</del
          ><ins v-else-if="d.kind === 'added'" class="text-accent underline underline-offset-2">{{ d.text }}</ins
          ><template v-else>{{ d.text }}</template></template
        >
      </button>
      <!-- Plain text. Gaps like [café name] are highlighted by a layer drawn behind the transparent textarea. -->
      <div v-else class="relative">
        <div
          ref="layer"
          aria-hidden="true"
          class="pointer-events-none absolute inset-0 overflow-hidden px-3 pt-2.5 pb-1.5 text-[14px] leading-5 break-words whitespace-pre-wrap text-transparent max-md:text-[16px]"
        >
          <template v-for="(p, i) in parts" :key="i"
            ><mark v-if="p.gap" class="rounded-sm bg-warn-soft text-transparent underline decoration-warn underline-offset-2">{{ p.text }}</mark
            ><template v-else>{{ p.text }}</template></template
          >&#8203;
        </div>
        <label class="sr-only" :for="`${uid}-box`">{{ isMessage ? `Reply to ${thread.personName || "them"}` : "Public reply" }}</label>
        <textarea
          :id="`${uid}-box`"
          ref="box"
          v-model="text"
          rows="2"
          class="relative block max-h-[40vh] min-h-14 w-full resize-none bg-transparent px-3 pt-2.5 pb-1.5 text-[14px] leading-5 outline-none placeholder:text-fg-3 max-md:text-[16px]"
          :maxlength="max"
          :disabled="working"
          :placeholder="isMessage ? `Reply to ${thread.personName || 'them'}…` : thread.source !== 'facebook' ? `Reply as ${pageName}…` : 'Write a public reply…'"
          :aria-describedby="gaps.length ? `${uid}-gap` : undefined"
          @input="onInput"
          @scroll="syncScroll"
          @keydown="onBoxKey"
        />
      </div>

      <!-- Wraps on phones when the send button is long ("Copy and open Facebook"). -->
      <div class="flex flex-wrap items-center gap-1.5 p-1.5 max-md:gap-0.5">
        <button
          ref="wandBtn"
          type="button"
          class="grid size-8 shrink-0 place-items-center rounded-md text-accent hover:bg-accent-soft disabled:opacity-40 max-md:size-[44px]"
          :class="{ 'bg-accent-soft': menuOpen }"
          :disabled="working || !!review"
          :aria-expanded="menuOpen"
          aria-haspopup="dialog"
          aria-label="Write with AI"
          title="Write with AI (⌘J)"
          @click="toggleMenu"
        >
          <Icon name="wand" :size="16" />
        </button>
        <CaptionTools v-if="!working && !review" reply :target="box" :disabled="sending" />
        <template v-if="!working && !review">
          <button v-if="canAttach" type="button" class="grid size-8 shrink-0 place-items-center rounded-md text-fg-2 hover:bg-hover hover:text-fg disabled:opacity-40 max-md:size-[44px]" aria-label="Attach a photo from Assets" title="Attach a photo from Assets" aria-haspopup="dialog" :disabled="sending" @click="photoOpen = true">
            <Icon name="image" :size="16" />
          </button>
          <button
            v-if="detail.savedReplies.length"
            ref="savedBtn"
            type="button"
            class="grid size-8 shrink-0 place-items-center rounded-md text-fg-2 hover:bg-hover hover:text-fg disabled:opacity-40 max-md:size-[44px]"
            :class="{ 'bg-hover': savedOpen }"
            aria-label="Saved replies"
            title="Saved replies"
            aria-haspopup="dialog"
            :aria-expanded="savedOpen"
            :disabled="sending"
            @click="savedOpen ? closeSaved() : openSaved()"
          >
            <Icon name="list" :size="16" />
          </button>
          <IconButton v-if="canMatch" small side="top" :label="`Translate to ${their} language`" :disabled="!text.trim() || sending" @click="translate"><Icon name="translate" /></IconButton>
        </template>
        <AiStatus v-if="working" state="working" :steps="job.steps.value" :started-at="job.startedAt.value" class="min-w-0 flex-1" />
        <AiStatus v-else-if="job.state.value === 'done'" state="done" :label="job.label.value" class="min-w-0 flex-1" />
        <span v-else-if="review" class="min-w-0 flex-1 truncate text-cap text-fg-3">{{ review.label }}{{ provider ? ` · ${modelName(provider)}` : "" }}</span>
        <span v-else-if="text && provider && !autoLine" class="min-w-0 flex-1 truncate text-cap text-fg-3">AI draft · {{ provider }}</span>
        <span v-else class="flex-1" />

        <button v-if="working" type="button" class="btn shrink-0 bg-bad text-app max-md:min-h-[44px]" @click="ctl?.abort()">Stop</button>
        <template v-else-if="review">
          <button type="button" class="btn btn-ghost max-md:min-h-[44px]" @click="undo">Undo</button>
          <button type="button" class="btn btn-primary max-md:min-h-[44px]" @click="keep">Keep <Icon name="check" :size="14" /></button>
        </template>
        <div v-else class="ml-auto flex items-center gap-1.5">
          <button v-if="text || photo" type="button" class="btn btn-ghost max-md:min-h-[44px]" :disabled="sending" @click="discard">Discard</button>
          <button
            type="button"
            class="btn btn-primary max-md:min-h-[44px]"
            :disabled="!canSend"
            :title="gaps.length ? 'Fill in the highlighted gaps first' : undefined"
            @click="send"
          >
            <template v-if="copyMode">{{ copied ? "Copied" : "Copy and open Facebook" }} <Icon name="arrow-up-right" :size="14" /></template>
            <template v-else>{{ sending ? "Sending…" : isMessage ? "Send" : "Reply publicly" }} <Icon name="send" :size="14" /></template>
          </button>
        </div>
      </div>
    </div>

    <p v-if="review" class="text-cap text-fg-3">Send comes back once you keep or undo.</p>
    <AiStatus v-if="job.state.value === 'failed'" state="failed" :label="job.label.value" class="min-w-0" @retry="retry()" />
    <p v-if="stoppedNote" class="text-cap text-fg-3">The provider may still charge for this draft.</p>
    <p v-if="gapLine" :id="`${uid}-gap`" class="flex items-start gap-1.5 text-small text-warn"><Icon name="alert" class="mt-0.5 shrink-0" /> {{ gapLine }}</p>
    <slot />
    <p v-if="saveFailed" class="text-cap text-bad">Draft not saved</p>
    <template v-if="error">
      <p role="alert" class="flex items-start gap-1.5 text-small text-bad"><Icon name="alert" class="mt-0.5 shrink-0" /> {{ error }}</p>
      <div v-if="!copyMode" class="flex flex-wrap items-center gap-2">
        <button type="button" class="btn btn-secondary" @click="copy">{{ copied ? "Copied" : "Copy text" }}</button>
        <a v-if="openUrl" :href="openUrl" target="_blank" rel="noopener" class="btn btn-ghost">Open in Facebook <Icon name="arrow-up-right" /></a>
      </div>
    </template>

    <PhotoPicker v-if="canAttach" :open="photoOpen" :page-id="thread.pageId" :note="isMessage ? 'One photo per reply. Messenger sends it before your text.' : 'One photo per reply, posted together with your text.'" @close="photoOpen = false" @pick="setPhoto" />

    <Drawer :open="promptOpen" title="The AI's prompt" :subtitle="promptText?.provider" @close="promptOpen = false">
      <p v-if="promptError" role="alert" class="text-small text-bad">{{ promptError }}</p>
      <div v-else-if="!promptText" class="flex flex-col gap-2" aria-hidden="true"><span class="bone h-3 w-full" /><span class="bone h-3 w-4/5" /><span class="bone h-3 w-2/3" /></div>
      <template v-else>
        <h3 class="text-cap font-medium text-fg-2">Instructions</h3>
        <pre class="mt-1 mb-5 font-sans text-cap whitespace-pre-wrap text-fg-2">{{ promptText.system }}</pre>
        <h3 class="text-cap font-medium text-fg-2">This chat</h3>
        <pre class="mt-1 font-sans text-cap whitespace-pre-wrap text-fg-2">{{ promptText.prompt }}</pre>
      </template>
    </Drawer>
  </div>
</template>


<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { EMOJI_GROUPS, recentEmoji, rememberEmoji } from "../lib/emoji";
import { TEXT_STYLES, toPlain } from "../lib/fancyText";
import Drawer from "./Drawer.vue";
import Icon from "./Icon.vue";

/**
 * Emoji and Style buttons for a caption box (Figma 33). Emoji inserts at the cursor; Style restyles the selected words
 * with Unicode letters. In an Inbox reply (`reply`) they are icons, sized like the wand beside them. Edits go through the textarea itself (insertText), so v-model, undo and @input all follow.
 */
const props = defineProps<{ target: HTMLTextAreaElement | null; disabled?: boolean; reply?: boolean }>();
const buttonClass = computed(() =>
  props.reply ? "grid size-8 shrink-0 place-items-center rounded-md text-fg-2 hover:bg-hover hover:text-fg disabled:opacity-40 max-md:size-[44px]" : "btn btn-ghost",
);

// ---- Writing into the textarea --------------------------------------------------------------
function replaceRange(start: number, end: number, text: string, select = false) {
  const el = props.target;
  if (!el) return;
  el.focus();
  el.setSelectionRange(start, end);
  // insertText keeps the browser's undo history; setRangeText is the fallback where it's unsupported.
  if (!document.execCommand("insertText", false, text)) {
    el.setRangeText(text, start, end, "end");
    el.dispatchEvent(new Event("input", { bubbles: true }));
  }
  if (select) el.setSelectionRange(start, start + text.length);
}

// ---- Selection (Style works only on selected words) -------------------------------------------
const selection = ref<{ start: number; end: number } | null>(null);
function trackSelection() {
  const el = props.target;
  if (!el || document.activeElement !== el) return;
  selection.value = el.selectionEnd > el.selectionStart ? { start: el.selectionStart, end: el.selectionEnd } : null;
}
onMounted(() => document.addEventListener("selectionchange", trackSelection));
onBeforeUnmount(() => document.removeEventListener("selectionchange", trackSelection));
watch(() => props.target, () => (selection.value = null));

// ---- Style drawer --------------------------------------------------------------------------
const styleOpen = ref(false);
const picked = ref<{ start: number; end: number; text: string } | null>(null);
function openStyle() {
  const el = props.target;
  const s = selection.value;
  if (!el || !s) return;
  picked.value = { ...s, text: el.value.slice(s.start, s.end) };
  styleOpen.value = true;
}
const plain = computed(() => toPlain(picked.value?.text ?? ""));
const options = computed(() => [{ id: "plain", label: "Plain", text: plain.value }, ...TEXT_STYLES.map((s) => ({ id: s.id, label: s.label, text: s.apply(plain.value) }))]);
const shortQuote = computed(() => {
  const t = picked.value?.text.replace(/\s+/g, " ").trim() ?? "";
  return `“${t.length > 60 ? `${t.slice(0, 60)}…` : t}”`;
});
function applyStyle(text: string) {
  const p = picked.value;
  styleOpen.value = false;
  if (!p) return;
  void nextTick(() => replaceRange(p.start, p.end, text, true));
}

// ---- Emoji popover ---------------------------------------------------------------------------
const emojiOpen = ref(false);
const emojiButton = ref<HTMLButtonElement | null>(null);
const popover = ref<HTMLElement | null>(null);
const searchBox = ref<HTMLInputElement | null>(null);
const query = ref("");
const recent = ref<string[]>([]);
const group = ref("smileys");
const place = ref<Record<string, string>>({});
const phone = ref(false);

const groups = computed(() => [
  ...(recent.value.length ? [{ id: "recent", label: "Recent", icon: "🕘", items: recent.value.map((char) => ({ char, words: "" })) }] : []),
  ...EMOJI_GROUPS,
]);
const shown = computed(() => {
  const q = query.value.trim().toLowerCase();
  if (q) {
    const seen = new Set<string>();
    return EMOJI_GROUPS.flatMap((g) => g.items).filter((e) => e.words.includes(q) && !seen.has(e.char) && seen.add(e.char));
  }
  return groups.value.find((g) => g.id === group.value)?.items ?? [];
});
const heading = computed(() => (query.value.trim() ? "Results" : groups.value.find((g) => g.id === group.value)?.label));

function position() {
  const b = emojiButton.value?.getBoundingClientRect();
  phone.value = window.innerWidth < 768;
  if (!b) return;
  const w = 344;
  // A reply box sits at the bottom of the screen: open above all of it, so the text stays in view.
  const box = props.reply ? emojiButton.value?.closest("[data-reply-box]")?.getBoundingClientRect() : undefined;
  if (box) {
    const x: Record<string, string> = phone.value ? { left: "8px", right: "8px" } : { left: `${Math.max(8, Math.min(box.left, window.innerWidth - w - 8))}px` };
    return void (place.value = { ...x, bottom: `${window.innerHeight - box.top + 6}px`, maxHeight: `${Math.min(380, box.top - 16)}px` });
  }
  if (phone.value) return void (place.value = {});
  const h = 380;
  const left = Math.max(8, Math.min(b.left, window.innerWidth - w - 8));
  const below = window.innerHeight - b.bottom > h + 12;
  place.value = below ? { left: `${left}px`, top: `${b.bottom + 6}px` } : { left: `${left}px`, bottom: `${window.innerHeight - b.top + 6}px` };
}
function openEmoji() {
  recent.value = recentEmoji();
  group.value = recent.value.length ? "recent" : "smileys";
  query.value = "";
  active.value = 0;
  position();
  emojiOpen.value = true;
  void nextTick(() => searchBox.value?.focus());
}
function closeEmoji(returnFocus = true) {
  emojiOpen.value = false;
  if (returnFocus) emojiButton.value?.focus();
}
function insertEmoji(char: string, i: number) {
  const el = props.target;
  if (!el) return;
  replaceRange(el.selectionStart, el.selectionEnd, char);
  rememberEmoji(char);
  // Stay open for more; keep keyboard focus in the grid.
  active.value = i;
  void nextTick(() => focusCell(i));
}
function onOutside(e: Event) {
  const t = e.target as Node;
  if (emojiOpen.value && !popover.value?.contains(t) && !emojiButton.value?.contains(t)) closeEmoji(false);
}
watch(emojiOpen, (open) => {
  const fn = open ? "addEventListener" : "removeEventListener";
  document[fn]("pointerdown", onOutside, true);
  window[fn]("resize", position);
  window[fn]("scroll", position, true);
});
onBeforeUnmount(() => {
  document.removeEventListener("pointerdown", onOutside, true);
  window.removeEventListener("resize", position);
  window.removeEventListener("scroll", position, true);
});

// Roving focus in the grid: one tab stop, arrows move (8 per row).
const COLS = 8;
const active = ref(0);
const grid = ref<HTMLElement | null>(null);
watch(shown, () => (active.value = 0));
function focusCell(i: number) {
  (grid.value?.querySelectorAll<HTMLButtonElement>("button")[i] ?? null)?.focus();
}
function onGridKey(e: KeyboardEvent) {
  const n = shown.value.length;
  const step = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: COLS, ArrowUp: -COLS, Home: -n, End: n }[e.key];
  if (step === undefined) return;
  e.preventDefault();
  active.value = Math.max(0, Math.min(n - 1, active.value + step));
  focusCell(active.value);
}
function onPopoverKey(e: KeyboardEvent) {
  if (e.key === "Escape") {
    e.stopPropagation();
    closeEmoji();
  }
}
</script>

<template>
  <div class="flex items-center gap-1">
    <button
      ref="emojiButton"
      type="button"
      :class="[buttonClass, { 'bg-hover': reply && emojiOpen }]"
      :aria-label="reply ? 'Emoji' : undefined"
      :title="reply ? 'Emoji' : undefined"
      :disabled="disabled || !target"
      aria-haspopup="dialog"
      :aria-expanded="emojiOpen"
      @click="emojiOpen ? closeEmoji() : openEmoji()"
    >
      <Icon name="smile" :size="16" /><template v-if="!reply"> Emoji</template>
    </button>
    <span class="group/tip relative">
      <button
        type="button"
        :aria-disabled="!selection || disabled"
        :class="[buttonClass, { 'cursor-not-allowed opacity-50': !selection || disabled }]"
        :aria-label="reply ? 'Style text' : undefined"
        :title="reply && selection ? 'Style text' : undefined"
        @mousedown.prevent
        @click="!disabled && openStyle()"
      >
        <Icon name="bold" :size="16" /><template v-if="!reply"> Style</template>
      </button>
      <span
        v-if="!selection"
        role="tooltip"
        class="pointer-events-none absolute z-20 w-max max-w-56 rounded bg-fg px-2 py-1 text-cap text-app opacity-0 transition-opacity duration-150 group-hover/tip:opacity-100 group-focus-within/tip:opacity-100 motion-reduce:transition-none"
        :class="reply ? 'bottom-full left-0 mb-1' : 'top-full right-0 mt-1'"
      >
        Select words in the {{ reply ? "reply" : "caption" }} to style them.
      </span>
    </span>

    <Teleport to="body">
      <div
        v-if="emojiOpen"
        ref="popover"
        role="dialog"
        aria-label="Emoji"
        class="fixed z-50 flex flex-col gap-2 border border-line-strong bg-raised p-3 shadow-[0_8px_24px_rgba(0,0,0,0.35)]"
        :class="phone && !reply ? 'inset-x-0 bottom-0 max-h-[60vh] rounded-t-xl pb-[max(12px,env(safe-area-inset-bottom))]' : phone ? 'rounded-lg' : 'w-[344px] rounded-lg'"
        :style="place"
        @keydown="onPopoverKey"
      >
        <input ref="searchBox" v-model="query" type="search" class="field h-9 text-small max-md:text-base" placeholder="Search emoji" aria-label="Search emoji" />
        <div v-if="!query.trim()" class="flex gap-0.5 overflow-x-auto" role="tablist" aria-label="Emoji groups">
          <button
            v-for="g in groups"
            :key="g.id"
            type="button"
            role="tab"
            :aria-selected="group === g.id"
            :title="g.label"
            :aria-label="g.label"
            class="grid size-8 shrink-0 place-items-center rounded text-[17px] max-md:size-11"
            :class="group === g.id ? 'bg-hover' : 'hover:bg-hover/60'"
            @click="group = g.id"
          >
            {{ g.icon }}
          </button>
        </div>
        <p class="text-cap font-semibold text-fg-3">{{ heading }}</p>
        <p v-if="!shown.length" class="py-6 text-center text-small text-fg-3">No emoji match “{{ query.trim() }}”.</p>
        <div v-else ref="grid" class="grid max-h-52 grid-cols-8 gap-0.5 overflow-y-auto max-md:max-h-none" @keydown="onGridKey">
          <button
            v-for="(e, i) in shown"
            :key="e.char + i"
            type="button"
            :tabindex="i === active ? 0 : -1"
            :aria-label="e.words || e.char"
            class="grid aspect-square place-items-center rounded text-[22px] leading-none hover:bg-hover focus-visible:bg-hover"
            @click="insertEmoji(e.char, i)"
          >
            {{ e.char }}
          </button>
        </div>
        <p class="text-cap text-fg-3 max-md:hidden">Inserts at the cursor and stays open for more. Esc closes.</p>
      </div>
    </Teleport>

    <Drawer :open="styleOpen" title="Style text" :subtitle="shortQuote" @close="styleOpen = false">
      <ul class="-mx-5 -mt-2">
        <li v-for="o in options" :key="o.id">
          <button
            type="button"
            class="flex w-full items-center gap-4 px-5 py-2.5 text-left hover:bg-hover focus-visible:bg-hover max-md:min-h-12"
            @click="applyStyle(o.text)"
          >
            <span class="min-w-0 flex-1 truncate text-[18px] text-fg">{{ o.text }}</span>
            <span class="shrink-0 text-cap text-fg-3">{{ o.label }}</span>
          </button>
        </li>
      </ul>
      <p class="mt-4 border-t border-line pt-3 text-cap text-fg-3">
        {{
          reply
            ? "Screen readers may spell styled letters out, so keep important details plain."
            : "Styled letters aren't found by Facebook search and screen readers may spell them out. Keep names and search words plain."
        }}
      </p>
    </Drawer>
  </div>
</template>

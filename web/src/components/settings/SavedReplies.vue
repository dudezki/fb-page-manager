<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from "vue";
import { onBeforeRouteLeave, onBeforeRouteUpdate } from "vue-router";
import { useReorder } from "../../composables/useReorder";
import { INBOX_LIMITS, inboxApi, type SavedReply } from "../../lib/inboxApi";
import Icon from "../Icon.vue";
import EmptyState from "../EmptyState.vue";

/**
 * Settings → a Page → Saved replies (Figma 45): ready answers for the Inbox, with the person's name filled in. Saving or
 * deleting a reply saves the list; a new order waits for "Save order".
 */
const props = defineProps<{ pageId: string }>();

const list = ref<SavedReply[] | null>(null);
const loadError = ref<string | null>(null);
const savedOrder = ref("");
const busy = ref(false);
const error = ref<string | null>(null);
const order = () => (list.value ?? []).map((r) => r.id).join();
const moved = computed(() => !!list.value && order() !== savedOrder.value);

function take(replies: SavedReply[]) {
  list.value = replies;
  savedOrder.value = order();
}
async function load() {
  loadError.value = null;
  try {
    take((await inboxApi.savedReplies(props.pageId)).replies);
  } catch (e) {
    loadError.value = e instanceof Error ? e.message : String(e);
  }
}
onMounted(load);

async function persist(next: { name: string; text: string }[]) {
  busy.value = true;
  error.value = null;
  try {
    take((await inboxApi.setSavedReplies(props.pageId, next.map(({ name, text }) => ({ name, text })))).replies);
    return true;
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
    return false;
  } finally {
    busy.value = false;
  }
}

// ---- Add and edit, in place -----------------------------------------------------------------
/** `id` is null for a new reply. */
const editing = ref<{ id: string | null; name: string; text: string; was: string } | null>(null);
const nameBox = ref<HTMLInputElement | null>(null);
const textBox = ref<HTMLTextAreaElement | null>(null);
const changed = computed(() => !!editing.value && JSON.stringify([editing.value.name, editing.value.text]) !== editing.value.was);
const valid = computed(() => !!editing.value?.name.trim() && !!editing.value.text.trim());
const CHIPS = ["[name]", "[full name]", "[page]"];

async function edit(r: SavedReply | null) {
  if (changed.value && !confirm("Discard the changes to this reply?")) return;
  error.value = null;
  const name = r?.name ?? "";
  const text = r?.text ?? "";
  editing.value = { id: r?.id ?? null, name, text, was: JSON.stringify([name, text]) };
  await nextTick();
  nameBox.value?.focus();
}
function insert(chip: string) {
  const el = textBox.value;
  if (!el || !editing.value || editing.value.text.length + chip.length > INBOX_LIMITS.savedText) return;
  el.focus();
  if (!document.execCommand("insertText", false, chip)) {
    el.setRangeText(chip, el.selectionStart, el.selectionEnd, "end");
    el.dispatchEvent(new Event("input", { bubbles: true }));
  }
}
async function saveEdit() {
  const e = editing.value;
  if (!e || !valid.value || busy.value || !list.value) return;
  const next = e.id ? list.value.map((r) => (r.id === e.id ? { ...r, name: e.name, text: e.text } : r)) : [...list.value, { name: e.name, text: e.text }];
  if (await persist(next)) editing.value = null;
}
async function remove(r: SavedReply) {
  if (!list.value || !confirm(`Delete the saved reply “${r.name}”?`)) return;
  await persist(list.value.filter((x) => x.id !== r.id));
}

// ---- Order ----------------------------------------------------------------------------------
const { listEl, rowEls, drag, onGripKey, onGripDown, onGripMove, onGripUp, rowStyle, rowMotion, gripProps } = useReorder({
  name: "saved-reply",
  count: () => list.value?.length ?? 0,
  move: (from, to) => {
    const [r] = list.value!.splice(from, 1);
    list.value!.splice(to, 0, r!);
  },
});

const leave = () => !(moved.value || changed.value) || confirm("Leave without saving your saved replies?");
onBeforeRouteLeave(leave);
onBeforeRouteUpdate(leave);
const onUnload = (e: BeforeUnloadEvent) => {
  if (moved.value || changed.value) e.preventDefault();
};
window.addEventListener("beforeunload", onUnload);
onBeforeUnmount(() => window.removeEventListener("beforeunload", onUnload));
</script>

<template>
  <section class="border-t border-line pt-8" aria-labelledby="saved-replies-h">
    <h2 id="saved-replies-h" class="text-section font-semibold">Saved replies</h2>
    <p class="mt-1 max-w-[68ch] text-small text-fg-3">Ready answers for the Inbox, such as prices or delivery. AI drafts use their facts too.</p>

    <p v-if="loadError" role="alert" class="mt-4 text-small text-bad">
      Couldn't load the saved replies: {{ loadError }} <button type="button" class="underline underline-offset-2 hover:text-fg" @click="load">Try again</button>
    </p>
    <div v-else-if="!list" class="mt-4 space-y-3" aria-hidden="true"><span class="bone block h-11 w-full rounded" /><span class="bone block h-11 w-full rounded" /></div>
    <template v-else>
      <ul v-if="list.length" ref="listEl" class="mt-4 border-y border-line" :class="{ 'cursor-grabbing select-none': drag }" aria-label="Saved replies">
        <li
          v-for="(r, i) in list"
          :key="r.id"
          :ref="(el) => (rowEls[i] = el as HTMLElement)"
          class="group relative flex items-center gap-2 py-2"
          :class="[i ? 'border-t border-line' : '', rowMotion(i), drag?.from === i ? 'rounded-lg bg-raised shadow-[0_14px_36px_-10px_rgb(0_0_0/0.7)] ring-1 ring-line-strong' : '']"
          :style="rowStyle(i)"
        >
          <button
            type="button"
            v-bind="gripProps(i)"
            class="grid h-9 w-6 shrink-0 cursor-grab touch-none place-items-center rounded text-fg-3 hover:text-fg-2 focus-visible:text-fg active:cursor-grabbing"
            :aria-label="`Move ${r.name}, position ${i + 1} of ${list.length}. Use the up and down arrow keys.`"
            @keydown="onGripKey($event, i)"
            @pointerdown="onGripDown($event, i)"
            @pointermove="onGripMove"
            @pointerup="onGripUp"
            @pointercancel="onGripUp"
            @dragstart.prevent
          >
            <svg width="10" height="16" viewBox="0 0 10 16" fill="currentColor" aria-hidden="true">
              <circle v-for="n in 6" :key="n" :cx="n % 2 ? 2.5 : 7.5" :cy="3 + Math.floor((n - 1) / 2) * 5" r="1.3" />
            </svg>
          </button>
          <p class="min-w-0 flex-1">
            <span class="block truncate text-small font-medium">{{ r.name }}</span>
            <span class="block truncate text-cap text-fg-3">{{ r.text }}</span>
          </p>
          <button type="button" class="btn btn-ghost size-8 shrink-0 p-0" :aria-label="`Edit ${r.name}`" title="Edit" :disabled="busy" @click="edit(r)"><Icon name="edit" :size="16" /></button>
          <button type="button" class="btn btn-ghost size-8 shrink-0 p-0 hover:text-bad" :aria-label="`Delete ${r.name}`" title="Delete" :disabled="busy" @click="remove(r)"><Icon name="trash" :size="16" /></button>
        </li>
      </ul>

      <EmptyState v-if="!list.length && !editing" small graphic="messages" title="No saved replies yet" text="Keep answers you send often, ready in the reply box.">
        <button type="button" class="btn btn-secondary" :disabled="busy" @click="edit(null)">New saved reply</button>
      </EmptyState>

      <div v-else-if="editing" class="mt-4 grid gap-4" role="group" :aria-label="editing.id ? 'Edit saved reply' : 'New saved reply'" @keydown.esc.stop="!changed && (editing = null)">
        <label class="block">
          <span class="label">Name</span>
          <input ref="nameBox" v-model="editing.name" class="field" :maxlength="INBOX_LIMITS.savedName" placeholder="Price list" @keydown.enter.prevent="textBox?.focus()" />
        </label>
        <div>
          <label class="label" for="saved-reply-text">Reply</label>
          <textarea id="saved-reply-text" ref="textBox" v-model="editing.text" rows="4" class="field resize-y" :maxlength="INBOX_LIMITS.savedText" placeholder="Hi, [name]! Thank you for asking…" />
          <div class="mt-1.5 flex flex-wrap items-center gap-1.5">
            <button v-for="c in CHIPS" :key="c" type="button" class="rounded border border-line-strong px-2 py-1 text-cap text-fg-2 hover:bg-hover hover:text-fg" :aria-label="`Insert ${c}`" @mousedown.prevent @click="insert(c)">{{ c }}</button>
            <span class="text-cap text-fg-3">Any other [words] are blanks to fill in before sending.</span>
          </div>
        </div>
        <div class="flex items-center gap-2">
          <button type="button" class="btn btn-secondary" :disabled="!valid || !changed || busy" @click="saveEdit">{{ busy ? "Saving…" : "Save reply" }}</button>
          <button type="button" class="btn btn-ghost" :disabled="busy" @click="editing = null">Cancel</button>
        </div>
      </div>

      <div v-else class="mt-3 flex flex-wrap items-center gap-3">
        <button v-if="moved" type="button" class="btn btn-secondary" :disabled="busy" @click="persist(list)">{{ busy ? "Saving…" : "Save order" }}</button>
        <span v-if="moved" class="text-small text-fg-3">Unsaved changes</span>
        <button v-if="list.length < INBOX_LIMITS.savedCount" type="button" class="btn btn-ghost" :class="{ '-ml-3': !moved }" :disabled="busy" @click="edit(null)">+ New saved reply</button>
      </div>
      <p v-if="error" role="alert" class="mt-3 text-small text-bad">{{ error }}</p>
    </template>
  </section>
</template>

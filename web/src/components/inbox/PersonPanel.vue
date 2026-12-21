<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { INBOX_LIMITS, inboxApi, type ThreadDetail } from "../../lib/inboxApi";
import Avatar from "../Avatar.vue";
import { shortDate } from "./time";

/** Who the conversation is with: figures we actually have, and the team's notes the AI reads when drafting. */
const props = defineProps<{ detail: ThreadDetail; pageName: string; inDrawer?: boolean }>();

const notes = ref(props.detail.notes);
const state = ref<"saved" | "saving" | "failed">("saved");
let saved = props.detail.notes;
let timer: ReturnType<typeof setTimeout> | undefined;
let threadId = props.detail.thread.id;

watch(
  () => props.detail.thread.id,
  async (id) => {
    await flush(); // keep what was typed for the previous person
    threadId = id;
    notes.value = saved = props.detail.notes;
    state.value = "saved";
  },
);
watch(
  () => props.detail.notes,
  (n) => {
    if (notes.value === saved) notes.value = saved = n;
  },
);

async function flush() {
  clearTimeout(timer);
  if (notes.value === saved) return;
  const text = notes.value;
  state.value = "saving";
  try {
    await inboxApi.saveNotes(threadId, text);
    saved = text;
    state.value = "saved";
  } catch {
    state.value = "failed";
  }
}
function onInput() {
  state.value = "saving";
  clearTimeout(timer);
  timer = setTimeout(flush, 800);
}
onBeforeUnmount(() => void flush());

const p = computed(() => props.detail.person);
const name = computed(() => props.detail.thread.personName || "This person");
const canNote = computed(() => !!props.detail.thread.personId);
</script>

<template>
  <div class="flex flex-col gap-4" :class="{ 'px-4 py-4': !inDrawer }">
    <div v-if="!inDrawer" class="flex items-center gap-3">
      <Avatar :name="name" :src="detail.thread.personPicture" :size="40" />
      <p class="min-w-0 truncate text-body font-medium">{{ name }}</p>
    </div>

    <dl v-if="p.messages || p.comments" class="flex flex-col gap-3 text-small">
      <div v-if="p.messages">
        <dt class="text-cap text-fg-3">Messages</dt>
        <dd class="tnum">{{ p.messages }}<template v-if="p.firstMessageAt"> · first on {{ shortDate(p.firstMessageAt) }}</template></dd>
      </div>
      <div v-if="p.comments">
        <dt class="text-cap text-fg-3">Comments</dt>
        <dd class="tnum">
          {{ p.comments }} on {{ pageName }}'s posts<template v-if="p.hiddenComments"> · {{ p.hiddenComments }} hidden</template>
        </dd>
      </div>
    </dl>

    <hr v-if="p.messages || p.comments" class="border-line" :class="inDrawer ? '-mx-5' : '-mx-4'" />

    <label v-if="canNote" class="flex flex-col gap-2">
      <span class="flex items-baseline justify-between gap-2 text-small font-medium text-fg-2">
        Notes for replies
        <span class="text-cap font-normal" :class="state === 'failed' ? 'text-bad' : 'text-fg-3'" aria-live="polite">{{
          state === "saving" ? "Saving…" : state === "failed" ? "Couldn't save" : ""
        }}</span>
      </span>
      <textarea
        v-model="notes"
        class="field min-h-[120px] resize-y"
        :maxlength="INBOX_LIMITS.notes"
        placeholder="Prefers Taglish. Asked about the camera before."
        @input="onInput"
        @blur="flush"
      />
      <span class="text-cap text-fg-3">Everyone who manages {{ pageName }} sees these notes. The AI reads them when it drafts.</span>
    </label>
  </div>
</template>

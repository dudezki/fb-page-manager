<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { useAiJob } from "../../composables/useAiJob";
import { usd } from "../../format";
import { ApiError, INBOX_LIMITS, inboxApi, personOf, type Insight, type ThreadDetail } from "../../lib/inboxApi";
import AiStatus from "../AiStatus.vue";
import Avatar from "../Avatar.vue";
import Icon from "../Icon.vue";
import ChatStyleBars from "./ChatStyleBars.vue";
import ReadHeading from "./ReadHeading.vue";
import AiKeyNotice from "../AiKeyNotice.vue";
import { useAiReady } from "../../lib/aiReady";
import { shortDate } from "./time";

/** Who the conversation is with: figures we actually have, and the team's notes the AI reads when drafting. */
const props = defineProps<{ detail: ThreadDetail; pageName: string; inDrawer?: boolean }>();

const aiReady = useAiReady("text", () => props.detail.thread.pageId);
const notes = ref(props.detail.notes);
const state = ref<"saved" | "saving" | "failed">("saved");
let saved = props.detail.notes;
let timer: ReturnType<typeof setTimeout> | undefined;
let threadId = props.detail.thread.id;

watch(
  () => props.detail.thread.id,
  async (id) => {
    stopReading();
    await flush(); // keep what was typed for the previous person
    threadId = id;
    notes.value = saved = props.detail.notes;
    state.value = "saved";
    insight.value = props.detail.insight;
    style.value = props.detail.chatStyle;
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
onBeforeUnmount(() => {
  stopReading();
  void flush();
});

// ---- Read the chat: one AI request. How they chat is saved at once (Figma 65); notes are shown as changes and Keep
// saves them (Figma 45). With too few messages for the bars, the button stays with the notes and only they are read. ----
const job = useAiJob();
const reading = computed(() => job.state.value === "working");
const insight = ref(props.detail.insight);
const style = ref(props.detail.chatStyle);
/** The AI never describes YouTube's or Instagram's commenters or suggests notes on them: YouTube's rules, kept for both. The team can still write notes. */
const aiReads = computed(() => props.detail.thread.source === "facebook");
const enough = computed(() => !!style.value.reading || style.value.have >= style.value.needed);
const found = ref<Insight | null>(null);
const note = ref<string | null>(null);
/** Said in the heading row once a reading changed only the bars. */
const done = ref<string | null>(null);
let ctl: AbortController | null = null;
watch(
  () => props.detail.insight,
  (i) => (insight.value = i),
);
watch(
  () => props.detail.chatStyle,
  (s) => (style.value = s),
);
/** After a first reading it can be read again once they write more; with notes alone, cleared notes start over. */
const updating = computed(() => (enough.value ? !!style.value.reading : !!insight.value.readAt && !!notes.value.trim()));
const newItems = computed(() => (enough.value ? style.value.newItems : insight.value.newItems));
const canRead = computed(() => !reading.value && !found.value && (!updating.value || newItems.value > 0));
const action = computed(() => (!canRead.value || !aiReady.value ? null : !updating.value ? "Read the chat" : enough.value ? `Update · ${newItems.value} new` : "Update"));
/** "Vercel AI Gateway (anthropic/claude-sonnet-5)" → "claude-sonnet-5". */
const model = computed(() => found.value?.provider.match(/\(([^)]+)\)/)?.[1]?.split("/").pop() ?? found.value?.provider ?? "");

function stopReading() {
  ctl?.abort();
  ctl = null;
  job.clear();
  found.value = null;
  note.value = null;
  done.value = null;
}
async function read() {
  if (reading.value) return;
  const mine = (ctl = new AbortController());
  note.value = null;
  done.value = null;
  found.value = null;
  job.start(["Reading…", "Writing…"]); // short, because the timer and Stop share the row
  await flush(); // the AI starts from what is in the box
  try {
    if (state.value === "failed") throw new Error("Your notes couldn't be saved, so the chat wasn't read.");
    const r = await inboxApi.readChat(threadId, mine.signal);
    if (ctl !== mine) return;
    job.clear();
    style.value = r.chatStyle;
    if (r.lines.some((l) => l.kind !== "same")) found.value = r;
    else {
      const cost = r.costUsd === null ? "" : ` · ${usd(r.costUsd)}`;
      if (enough.value) done.value = `Updated${cost}`;
      else note.value = `Nothing new worth noting${cost}`;
      const kept = await inboxApi.saveNotes(threadId, r.notes, r.readThrough); // so the next Update reads on from here
      if (ctl === mine) insight.value = kept.insight;
    }
  } catch (e) {
    if (ctl !== mine) return; // another person was opened
    if (mine.signal.aborted || (e instanceof ApiError && e.status === 499)) {
      job.clear();
      note.value = "Stopped · nothing kept. The provider may still charge for this.";
    } else if (e instanceof ApiError && e.status === 409) {
      job.clear();
      note.value = e.message;
    } else job.fail(e instanceof Error ? e.message : String(e));
  } finally {
    if (ctl === mine) ctl = null;
  }
}
const keeping = ref(false);
async function keep() {
  const f = found.value;
  if (!f || keeping.value) return;
  keeping.value = true;
  const id = threadId;
  try {
    const r = await inboxApi.saveNotes(id, f.notes, f.readThrough);
    if (id !== threadId) return;
    notes.value = saved = f.notes;
    insight.value = r.insight;
    state.value = "saved";
    note.value = null;
    found.value = null;
  } catch (e) {
    if (id === threadId) note.value = `Couldn't save the notes: ${e instanceof Error ? e.message : String(e)}`;
  } finally {
    keeping.value = false;
  }
}
function undo() {
  found.value = null;
  note.value = null;
}

const p = computed(() => props.detail.person);
const name = computed(() => (props.detail.thread.source === "instagram" ? personOf(props.detail.thread) : props.detail.thread.personName || "This person"));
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
          {{ p.comments }} on {{ pageName }}'s {{ detail.thread.source === 'youtube' ? 'videos' : 'posts' }}<template v-if="p.hiddenComments"> · {{ p.hiddenComments }} hidden</template>
        </dd>
      </div>
    </dl>

    <hr v-if="p.messages || p.comments" class="border-line" :class="inDrawer ? '-mx-5' : '-mx-4'" />

    <template v-if="canNote && aiReads">
      <section class="flex flex-col gap-2" aria-labelledby="style-h">
        <ReadHeading v-if="enough" id="style-h" title="Chat psychology" :action="action" :again="updating" :done="done" :job="job" @read="read" @stop="ctl?.abort()" />
        <h3 v-else id="style-h" class="flex min-h-6 items-center text-small font-medium text-fg-2">Chat psychology</h3>
        <p v-if="!enough" class="tnum text-small text-fg-2">{{ style.have }} of {{ style.needed }} messages needed. Too early to tell.</p>
        <ChatStyleBars v-else-if="style.reading || reading" :reading="style.reading" :loading="reading" />
        <AiKeyNotice v-else-if="!aiReady" to="read chats with AI" />
        <p v-else class="text-small text-fg-2">See how this person chats and how to answer them.</p>
        <template v-if="enough">
          <AiStatus v-if="job.state.value === 'failed'" state="failed" :label="job.label.value" class="h-auto! whitespace-normal!" @retry="read" />
          <p v-if="note" role="status" class="text-cap text-fg-2">{{ note }}</p>
        </template>
      </section>
      <hr class="border-line" :class="inDrawer ? '-mx-5' : '-mx-4'" />
    </template>

    <section v-if="canNote" class="flex flex-col gap-2" aria-labelledby="notes-h">
      <h3 v-if="enough || !aiReads" id="notes-h" class="flex min-h-6 items-center text-small font-medium text-fg-2">Notes for replies</h3>
      <ReadHeading v-else id="notes-h" title="Notes for replies" :action="action" :again="updating" :job="job" @read="read" @stop="ctl?.abort()" />

      <template v-if="found">
        <ul class="field flex flex-col gap-1 text-small wrap-anywhere" aria-label="Suggested notes">
          <li v-for="(l, i) in found.lines" :key="i">
            <del v-if="l.kind === 'removed'" class="text-fg-3">{{ l.text }}</del>
            <ins v-else-if="l.kind === 'added'" class="text-accent no-underline"><span class="sr-only">New: </span>{{ l.text }}</ins>
            <template v-else>{{ l.text }}</template>
          </li>
        </ul>
        <div class="flex flex-wrap items-center justify-end gap-1.5">
          <span class="tnum min-w-0 basis-full truncate text-cap text-fg-3" :title="found.provider">{{ model }}{{ found.costUsd === null ? "" : ` · ${usd(found.costUsd)}` }}</span>
          <button type="button" class="btn btn-ghost max-md:min-h-[44px]" :disabled="keeping" @click="undo">Undo</button>
          <button type="button" class="btn btn-primary max-md:min-h-[44px]" :disabled="keeping" @click="keep">{{ keeping ? "Saving…" : "Keep" }} <Icon name="check" :size="14" /></button>
        </div>
      </template>

      <textarea
        v-else
        v-model="notes"
        class="field min-h-[120px] resize-y read-only:opacity-60 max-md:text-[16px]"
        :readonly="reading"
        aria-labelledby="notes-h"
        :maxlength="INBOX_LIMITS.notes"
        placeholder="Prefers Taglish. Asked about the camera before."
        @input="onInput"
        @blur="flush"
      />

      <template v-if="!enough && aiReads">
        <AiStatus v-if="job.state.value === 'failed'" state="failed" :label="job.label.value" class="h-auto! whitespace-normal!" @retry="read" />
        <p v-if="note" role="status" class="text-cap text-fg-2">{{ note }}</p>
        <p v-else-if="canRead && updating" class="tnum text-cap text-fg-2">{{ newItems }} new message{{ newItems === 1 ? "" : "s" }} since the AI last read this chat.</p>
      </template>
      <p v-if="state !== 'saved'" class="text-cap" :class="state === 'failed' ? 'text-bad' : 'text-fg-3'" aria-live="polite">{{ state === "failed" ? "Couldn't save" : "Saving…" }}</p>
      <p v-if="!found" class="text-cap text-fg-3">Everyone who manages {{ pageName }} sees these notes. The AI reads them when it drafts.</p>
    </section>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { useAiJob } from "../../composables/useAiJob";
import { usd } from "../../format";
import { ApiError, INBOX_LIMITS, inboxApi, type Insight, type ThreadDetail } from "../../lib/inboxApi";
import AiStatus from "../AiStatus.vue";
import Avatar from "../Avatar.vue";
import Icon from "../Icon.vue";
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
    stopReading();
    await flush(); // keep what was typed for the previous person
    threadId = id;
    notes.value = saved = props.detail.notes;
    state.value = "saved";
    insight.value = props.detail.insight;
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

// ---- Read the chat: the AI proposes notes, shown as changes; Keep saves them (Figma 45) --------
const job = useAiJob();
const reading = computed(() => job.state.value === "working");
const insight = ref(props.detail.insight);
const found = ref<Insight | null>(null);
const note = ref<string | null>(null);
let ctl: AbortController | null = null;
watch(
  () => props.detail.insight,
  (i) => (insight.value = i),
);
/** After a first reading only new messages are read; cleared notes start over. */
const updating = computed(() => !!insight.value.readAt && !!notes.value.trim());
const canRead = computed(() => !reading.value && !found.value && (!updating.value || insight.value.newItems > 0));
const plural = (n: number) => `${n} ${updating.value ? "new " : ""}message${n === 1 ? "" : "s"}`;
/** "Vercel AI Gateway (anthropic/claude-sonnet-5)" → "claude-sonnet-5". */
const model = computed(() => found.value?.provider.match(/\(([^)]+)\)/)?.[1]?.split("/").pop() ?? found.value?.provider ?? "");

function stopReading() {
  ctl?.abort();
  ctl = null;
  job.clear();
  found.value = null;
  note.value = null;
}
async function read() {
  if (reading.value) return;
  const mine = (ctl = new AbortController());
  note.value = null;
  found.value = null;
  const n = updating.value ? insight.value.newItems : Math.min(200, props.detail.person.messages + props.detail.person.comments);
  job.start([n ? `Reading ${plural(n)}…` : "Reading the chat…", "Writing notes…"]);
  await flush(); // the AI starts from what is in the box
  try {
    if (state.value === "failed") throw new Error("Your notes couldn't be saved, so the chat wasn't read.");
    const r = await inboxApi.readChat(threadId, mine.signal);
    if (ctl !== mine) return;
    job.clear();
    if (r.lines.some((l) => l.kind !== "same")) found.value = r;
    else {
      note.value = `Nothing new worth noting${r.costUsd === null ? "" : ` · ${usd(r.costUsd)}`}`;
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

    <section v-if="canNote" class="flex flex-col gap-2" aria-labelledby="notes-h">
      <div class="flex min-h-6 items-center justify-between gap-2">
        <h3 id="notes-h" class="text-small font-medium text-fg-2">Notes for replies</h3>
        <button
          v-if="canRead"
          type="button"
          class="flex shrink-0 items-center gap-1.5 text-small font-medium text-accent hover:underline max-md:min-h-[44px]"
          title="The AI reads this chat and suggests notes"
          @click="read"
        >
          <Icon :name="updating ? 'refresh' : 'wand'" :size="14" /> {{ updating ? "Update" : "Read the chat" }}
        </button>
      </div>

      <div v-if="reading" class="flex flex-col gap-2">
        <div class="field flex min-h-[120px] flex-col gap-2.5 pt-3" aria-hidden="true">
          <span class="bone h-2.5 w-11/12" /><span class="bone h-2.5 w-3/4" /><span class="bone h-2.5 w-5/6" /><span class="bone h-2.5 w-1/2" />
        </div>
        <div class="flex flex-wrap items-center gap-2">
          <AiStatus state="working" :steps="job.steps.value" :started-at="job.startedAt.value" class="min-w-0 basis-full" />
          <button type="button" class="btn ml-auto shrink-0 bg-bad text-app max-md:min-h-[44px]" @click="ctl?.abort()">Stop</button>
        </div>
      </div>

      <template v-else-if="found">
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
        class="field min-h-[120px] resize-y max-md:text-[16px]"
        aria-labelledby="notes-h"
        :maxlength="INBOX_LIMITS.notes"
        placeholder="Prefers Taglish. Asked about the camera before."
        @input="onInput"
        @blur="flush"
      />

      <AiStatus v-if="job.state.value === 'failed'" state="failed" :label="job.label.value" class="h-auto! whitespace-normal!" @retry="read" />
      <p v-if="note" role="status" class="text-cap text-fg-2">{{ note }}</p>
      <p v-else-if="canRead && updating" class="tnum text-cap text-fg-2">{{ plural(insight.newItems) }} since the AI last read this chat.</p>
      <p v-if="state !== 'saved'" class="text-cap" :class="state === 'failed' ? 'text-bad' : 'text-fg-3'" aria-live="polite">{{ state === "failed" ? "Couldn't save" : "Saving…" }}</p>
      <p v-if="!reading && !found" class="text-cap text-fg-3">Everyone who manages {{ pageName }} sees these notes. The AI reads them when it drafts.</p>
    </section>
  </div>
</template>

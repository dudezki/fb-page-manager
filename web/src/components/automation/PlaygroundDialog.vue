<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from "vue";
import { useStopGeneration } from "../../lib/stopGeneration";
import { seconds } from "../../lib/aiModels";
import { automationApi, KIND, replyCost, type ChatState, type Graph, type PlaygroundResult } from "../../lib/automationApi";
import AiStatus from "../AiStatus.vue";
import Dropdown from "../Dropdown.vue";
import Icon from "../Icon.vue";
import AiKeyNotice from "../AiKeyNotice.vue";
import { useAiReady } from "../../lib/aiReady";
import Modal from "../Modal.vue";

/**
 * The Playground (Figma 52, B): the owner writes as a customer and the draft answers, with the path each message took
 * beside it. Nothing is sent or saved; closing it forgets the chat. `prepare` saves the draft's last edits first.
 */
const props = defineProps<{ open: boolean; pageId: string; graph: Graph | null; prepare?: () => Promise<void> }>();
const emit = defineEmits<{ close: [] }>();

type AsIf = "now" | "open" | "closed";
interface Turn {
  text: string;
  result: PlaygroundResult | null;
}
const fresh = (): ChatState => ({ notes: "", tags: [], quote: {} });
const turns = ref<Turn[]>([]);
const text = ref("");
const aiReady = useAiReady("text", () => props.pageId);
const asIf = ref<AsIf>("open");
const working = ref(false);
const startedAt = ref(0);
const error = ref<string | null>(null);
const note = ref("");
const picked = ref<number | null>(null);
const log = ref<HTMLElement | null>(null);
const { begin, stop } = useStopGeneration();
const ASIF: { value: AsIf; label: string }[] = [
  { value: "open", label: "As if: in business hours" },
  { value: "closed", label: "As if: outside business hours" },
  { value: "now", label: "As if: now" },
];


const shown = computed(() => {
  const i = picked.value ?? turns.value.findLastIndex((t) => t.result);
  const r = turns.value[i]?.result;
  return r ? { n: i + 1, r } : null;
});
const facts = computed(() => {
  const r = shown.value?.r;
  return r ? [r.model, r.model ? replyCost(r.costUsd) : "No AI used", seconds(r.ms)].filter(Boolean).join(" · ") : "";
});

/** What the customer would see before this reply on a Page that is On. */
const live = computed(() => {
  const shows = (c: "seen" | "typing") => props.graph?.nodes.some((n) => n.kind === "agent" && n.config.capabilities[c] && shown.value?.r.path.some((p) => p.id === n.id));
  const [seen, typing] = [shows("seen") && "“Seen”", shows("typing") && "“typing…”"];
  return `Shown here only. Live, the customer would see ${[seen, typing, "this reply"].filter(Boolean).join(", then ")}.`;
});

function startOver() {
  stop();
  turns.value = [];
  picked.value = null;
  error.value = null;
  note.value = "";
}
async function down() {
  await nextTick();
  log.value?.scrollTo({ top: log.value.scrollHeight });
}
async function send() {
  const message = text.value.trim();
  if (!message || working.value) return;
  text.value = "";
  turns.value.push({ text: message, result: null });
  await run();
}
async function run() {
  const mine = turns.value;
  working.value = true;
  error.value = null;
  note.value = "";
  picked.value = null;
  startedAt.value = Date.now();
  void down();
  const signal = begin();
  try {
    await props.prepare?.();
    const state = mine.findLast((t) => t.result)?.result?.state ?? fresh();
    const messages = mine.flatMap((t) => [{ fromPage: false, text: t.text }, ...(t.result?.reply && !t.result.held ? [{ fromPage: true, text: t.result.reply }] : [])]);
    const r = await automationApi.playground(props.pageId, { messages: messages.slice(-40), state, asIf: asIf.value }, signal);
    if (turns.value === mine) mine.at(-1)!.result = r;
  } catch (e) {
    if (turns.value !== mine) return;
    if (signal.aborted) {
      note.value = "Stopped · no answer kept. The provider may still charge for this.";
      text.value ||= mine.pop()?.text ?? "";
    } else error.value = e instanceof Error ? e.message : String(e);
  } finally {
    working.value = false;
    void down();
  }
}
watch(
  () => props.open,
  (on) => !on && startOver(),
);
onBeforeUnmount(stop);
</script>

<template>
  <Modal v-slot="{ titleId }" :open="open" title="Playground" width="1000px" full @close="emit('close')">
    <header class="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-line py-2.5 pr-3 pl-4">
      <Icon name="play" class="text-fg-2" />
      <h2 :id="titleId" class="text-section font-semibold">Playground</h2>
      <p class="min-w-0 flex-1 text-cap text-fg-3 max-md:order-last max-md:w-full max-md:flex-none">Runs your draft. Nothing is sent to anyone, and nothing is saved to the Inbox.</p>
      <Dropdown v-model="asIf" label="Time" :options="ASIF" class="max-md:ml-auto" />
      <button type="button" class="btn btn-ghost size-8 p-0 max-md:size-11" aria-label="Close" @click="emit('close')"><Icon name="x" /></button>
    </header>

    <div class="grid min-h-0 flex-1 grid-cols-[430px_minmax(0,1fr)] max-lg:grid-cols-2 max-md:grid-cols-[minmax(0,1fr)] max-md:grid-rows-[minmax(0,3fr)_minmax(0,2fr)]">
      <section class="flex min-h-0 min-w-0 flex-col border-line md:border-r" aria-label="Chat">
        <div class="flex h-11 shrink-0 items-center border-b border-line px-4">
          <h3 class="flex-1 text-small font-medium">You are the customer</h3>
          <button v-if="turns.length" type="button" class="text-small font-medium text-accent hover:underline max-md:min-h-11" @click="startOver">Start over</button>
        </div>
        <div ref="log" class="flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto overscroll-contain p-4" aria-live="polite">
          <template v-for="(t, i) in turns" :key="i">
            <p class="max-w-[80%] self-end rounded-xl bg-accent-soft px-3 py-2 text-small whitespace-pre-line text-fg wrap-anywhere">{{ t.text }}</p>
            <template v-if="t.result">
              <button
                v-if="t.result.reply"
                type="button"
                class="max-w-[80%] self-start rounded-xl border bg-surface px-3 py-2 text-left text-small whitespace-pre-line text-fg wrap-anywhere"
                :class="shown?.n === i + 1 && turns.length > 1 ? 'border-line-strong' : 'border-line'"
                :aria-label="`${t.result.reply} Show what happened to message ${i + 1}`"
                @click="picked = i"
              >
                {{ t.result.reply }}
              </button>
              <p v-if="t.result.held" class="flex items-start gap-1.5 text-cap text-warn"><Icon name="alert" :size="14" class="mt-px" /> This would not be sent: {{ t.result.held }}. The team gets it as a draft.</p>
              <p v-else-if="t.result.handedOver" class="flex items-start gap-1.5 text-cap text-warn"><Icon name="user" :size="14" class="mt-px" /> Handed over: {{ t.result.handedOver }}</p>
            </template>
          </template>
          <div v-if="working" class="flex items-center gap-3">
            <AiStatus state="working" :steps="['Checking the conditions…', 'Reading what it knows…', 'Writing the reply…', 'Checking the reply…']" :started-at="startedAt" class="min-w-0 flex-1" />
            <button type="button" class="btn bg-bad text-app hover:brightness-110" @click="stop">Stop</button>
          </div>
          <div v-else-if="error" role="alert" class="flex items-center gap-3 text-small text-bad">
            <span class="min-w-0 flex-1">Couldn’t run it. {{ error }}</span><button type="button" class="btn btn-secondary" @click="run">Try again</button>
          </div>
          <p v-else-if="note" role="status" class="text-cap text-fg-3">{{ note }}</p>
        </div>
        <AiKeyNotice v-if="!aiReady" to="try this workflow" class="m-4" />
        <form v-else class="flex shrink-0 gap-2 border-t border-line px-4 py-2.5" @submit.prevent="send">
          <label class="min-w-0 flex-1"><span class="sr-only">Message</span><input v-model="text" data-autofocus maxlength="2000" class="field h-9 max-md:h-11" placeholder="Type what a customer might say" autocomplete="off" /></label>
          <button type="submit" class="btn btn-secondary h-9" :disabled="working || !text.trim() || !!error">Send</button>
        </form>
      </section>

      <section class="flex min-h-0 min-w-0 flex-col max-md:border-t max-md:border-line" aria-label="What happened">
        <div class="flex h-11 shrink-0 items-center gap-3 border-b border-line px-4">
          <h3 class="min-w-0 flex-1 truncate text-small font-medium">{{ shown ? `What happened to message ${shown.n}` : "What happened" }}</h3>
          <span class="tnum shrink-0 text-cap text-fg-3">{{ facts }}</span>
        </div>
        <ol v-if="shown" class="min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain p-4">
          <li v-for="p in shown.r.path" :key="p.id" class="flex gap-2.5">
            <Icon :name="KIND[p.kind].icon" :size="14" class="mt-0.5" :class="p.kind === 'agent' ? 'text-accent' : 'text-fg-2'" />
            <span class="min-w-0"><span class="block text-small font-medium text-fg">{{ p.title }}</span><span class="block text-cap text-fg-2 wrap-anywhere">{{ p.detail }}</span></span>
          </li>
          <li v-if="shown.r.reply" class="flex gap-2.5">
            <Icon :name="shown.r.held ? 'alert' : 'send'" :size="14" class="mt-0.5" :class="shown.r.held ? 'text-warn' : 'text-fg-2'" />
            <span class="min-w-0"><span class="block text-small font-medium text-fg">Reply</span><span class="block text-cap" :class="shown.r.held ? 'text-warn' : 'text-fg-2'">{{ shown.r.held ? `Held back: ${shown.r.held}.` : live }}</span></span>
          </li>
          <li v-if="shown.r.notReached.length" class="flex gap-2.5 text-fg-3"><Icon name="minus" :size="14" class="mt-0.5" /><span class="text-small">Not reached: {{ shown.r.notReached.map((k) => KIND[k].label).join(", ") }}</span></li>
        </ol>
        <p v-else class="p-4 text-small text-fg-3">The path each message takes shows here.</p>
      </section>
    </div>
  </Modal>
</template>

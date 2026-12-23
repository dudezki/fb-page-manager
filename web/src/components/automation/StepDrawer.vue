<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { useAiModels } from "../../lib/aiModels";
import {
  automationApi,
  nameOf,
  EXIT_LABEL,
  exitsOf,
  KIND,
  modelName,
  replyCost,
  TESTS,
  WORD_TESTS,
  type AgentConfig,
  type AutomationDetail,
  type ConditionTest,
  type Exit,
  type Graph,
  type Problem,
  type Step,
} from "../../lib/automationApi";
import AiTextBox from "../AiTextBox.vue";
import Dropdown from "../Dropdown.vue";
import Icon from "../Icon.vue";
import Modal from "../Modal.vue";
import TextModelPicker from "../settings/TextModelPicker.vue";
import ListField from "./ListField.vue";
import SwitchRow from "./SwitchRow.vue";

/**
 * Everything about one step, beside the canvas (Figma 52). Not modal: the canvas stays in use. It edits the draft's
 * step in place, and the builder saves the draft. "Goes to" does with a keyboard what dragging a connector does.
 */
const props = defineProps<{ step: Step; graph: Graph; detail: AutomationDetail; problems: Problem[]; deletable: boolean }>();
const emit = defineEmits<{ close: []; connect: [exit: Exit, to: string | null]; remove: [] }>();

/** The keyboard goes where the person looks. Delete still removes the step they just opened, as it does on the canvas. */
const drawer = ref<HTMLElement | null>(null);
onMounted(() => drawer.value?.focus({ preventScroll: true }));
function onKey(e: KeyboardEvent) {
  if (e.key === "Escape") emit("close");
  else if ((e.key === "Delete" || e.key === "Backspace") && e.target === drawer.value && props.deletable) emit("remove");
  else return;
  e.preventDefault();
}

const { gateway, gatewayLoading, loadGateway } = useAiModels();
const pageId = computed(() => props.detail.page.id);
const tests = computed(() => {
  const now = props.step.kind === "condition" ? props.step.config.test : null;
  return (Object.keys(TESTS) as ConditionTest[]).filter((t) => t === now || !WORD_TESTS.includes(t)).map((value) => ({ value, label: TESTS[value] }));
});
const DAYS = [
  [1, "Mon"],
  [2, "Tue"],
  [3, "Wed"],
  [4, "Thu"],
  [5, "Fri"],
  [6, "Sat"],
  [0, "Sun"],
] as const;
const toggleDay = (days: number[], d: number) => (days.includes(d) ? days.splice(days.indexOf(d), 1) : days.push(d));

const replies = computed(() => props.detail.savedReplies.map((r) => ({ value: r.id, label: r.name })));
function pickReply(id: string) {
  if (props.step.kind !== "saved_reply") return;
  props.step.config.replyId = id;
  props.step.config.name = props.detail.savedReplies.find((r) => r.id === id)?.name.slice(0, 60) ?? "";
}

const write = computed(() => {
  const config = props.step.config as AgentConfig;
  return {
    steps: ["Reading persona…", "Reading insights…", "Writing…"],
    fetch: async (signal: AbortSignal) => {
      const r = await automationApi.instructions(pageId.value, { current: config.instructions, config: { capabilities: config.capabilities, details: config.details } }, signal);
      return { text: r.text, meta: { sources: r.sources, model: r.model, cost: replyCost(r.costUsd) } };
    },
  };
});

const prompt = ref<{ system: string; prompt: string } | null>(null);
const promptOpen = ref(false);
const promptError = ref(false);
async function showPrompt(config: AgentConfig) {
  prompt.value = null;
  promptError.value = false;
  promptOpen.value = true;
  try {
    prompt.value = await automationApi.prompt(pageId.value, config);
  } catch {
    promptError.value = true;
  }
}

const exits = computed(() => exitsOf(props.step));
const ctx = computed(() => ({ modelOf: (id: string) => (id ? modelName(id) : props.detail.ai.name) }));
const targets = computed(() => [
  { value: "", label: "Nothing yet" },
  ...props.graph.nodes.filter((n) => n.id !== props.step.id && n.kind !== "trigger").map((n) => ({ value: n.id, label: nameOf(n, ctx.value) })),
]);
const goesTo = (x: Exit) => props.graph.edges.find((e) => e.from === props.step.id && e.exit === x)?.to ?? "";
const clampReplies = (c: AgentConfig) => (c.repliesPerChat = Math.min(50, Math.max(1, Math.round(Number(c.repliesPerChat) || 1))));
</script>

<template>
  <aside ref="drawer" tabindex="-1" class="flex w-[334px] shrink-0 flex-col border-l border-line-strong bg-raised outline-none" @keydown="onKey" :aria-label="`${KIND[step.kind].label} step`">
    <header class="flex h-12 shrink-0 items-center gap-2 pr-3 pl-[18px]">
      <Icon :name="KIND[step.kind].icon" :size="15" :class="step.kind === 'agent' ? 'text-accent' : 'text-fg-2'" />
      <h2 class="flex-1 text-section font-semibold">{{ KIND[step.kind].label }}</h2>
      <button type="button" class="btn btn-ghost size-8 p-0" aria-label="Close" @click="emit('close')"><Icon name="x" /></button>
    </header>

    <!-- `relative`: hidden labels are placed against this scrolling area, so they can’t stretch the page. -->
    <div class="relative min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain px-[18px] pt-1 pb-4 [scrollbar-width:thin]">
      <p v-for="p in problems" :key="p.message" class="flex gap-2 text-small text-warn"><Icon name="alert" :size="14" class="mt-0.5" />{{ p.message }}</p>

      <template v-if="step.kind === 'trigger'">
        <p class="text-small text-fg-2">Starts the workflow for each new message, only in the 24 hours after the customer writes.</p>
        <p class="text-small text-fg-2">It stays quiet once someone on your team replies or takes over, or when the person asks to stop. A chat you haven’t picked up yet still gets answers.</p>
      </template>

      <template v-else-if="step.kind === 'condition'">
        <div><span class="label" aria-hidden="true">Check</span><Dropdown v-model="step.config.test" label="Check" :options="tests" class="w-full justify-between" /></div>
        <p v-if="step.config.test === 'asks_person'" class="text-small text-fg-2">Matches set words, so typos and other wordings get past it. The Agent already decides this, so you can delete this step.</p>
        <template v-else-if="step.config.test === 'business_hours'">
          <fieldset>
            <legend class="label">Open on</legend>
            <div class="flex rounded-md border border-line-strong">
              <button
                v-for="[d, l] in DAYS"
                :key="d"
                type="button"
                :aria-pressed="step.config.hours.days.includes(d)"
                class="h-8 flex-1 border-line-strong text-cap font-medium outline-offset-[-2px] first:rounded-l-[5px] last:rounded-r-[5px] not-first:border-l"
                :class="step.config.hours.days.includes(d) ? 'bg-accent-soft text-accent' : 'text-fg-3 hover:text-fg'"
                @click="toggleDay(step.config.hours.days, d)"
              >
                {{ l }}
              </button>
            </div>
          </fieldset>
          <div class="grid grid-cols-2 gap-3">
            <label><span class="label">From</span><input v-model="step.config.hours.from" type="time" required class="field [color-scheme:dark]" /></label>
            <label><span class="label">To</span><input v-model="step.config.hours.to" type="time" required class="field [color-scheme:dark]" /></label>
          </div>
          <p class="text-cap text-fg-3">{{ detail.timezone }} time</p>
        </template>
        <template v-else-if="step.config.test === 'keywords'">
          <p class="text-small text-fg-2">Matches exact words, so typos get past it. An Agent understands what people mean: say what to do in its instructions instead.</p>
          <ListField v-model="step.config.keywords" label="Words or phrases" hint="One per line. Any of them counts." :max="30" :item-max="60" />
        </template>
        <label v-else-if="step.config.test === 'has_tag'" class="block"><span class="label">Tag</span><input v-model="step.config.tag" maxlength="30" class="field" /></label>
      </template>

      <template v-else-if="step.kind === 'agent'">
        <AiTextBox :key="step.id" v-model="step.config.instructions" label="Instructions" noun="instructions" heading view-key="agent-instructions" :rows="6" :page-id="pageId" :write="write" placeholder="What should it help customers with?" />
        <div>
          <span class="label" aria-hidden="true">Model</span>
          <TextModelPicker v-if="detail.ai.provider === 'gateway'" v-model="step.config.model" label="Model" :list="gateway" :loading="gatewayLoading" :default-id="detail.ai.model" @retry="loadGateway" />
          <p v-else class="text-small text-fg-2">{{ detail.ai.name }}, from <RouterLink :to="{ name: 'settings-page', params: { pageId } }" class="text-accent hover:underline">this Page’s settings</RouterLink></p>
        </div>
        <label class="block">
          <span class="label">Replies per chat</span>
          <span class="flex items-center gap-2.5 text-small text-fg-2"><input v-model.number="step.config.repliesPerChat" type="number" min="1" max="50" class="field tnum w-18" @blur="clampReplies(step.config)" />a day, then it hands over</span>
        </label>
      </template>

      <template v-else-if="step.kind === 'saved_reply'">
        <div v-if="replies.length">
          <span class="label" aria-hidden="true">Saved reply</span>
          <Dropdown :model-value="step.config.replyId ?? ''" label="Saved reply" :options="replies" placeholder="Choose a saved reply" class="w-full justify-between" @update:model-value="pickReply" />
        </div>
        <p v-else class="text-small text-fg-2">This Page has no saved replies. Write one from the reply box in the Inbox.</p>
        <SwitchRow v-model="step.config.thenWait" label="Then wait for a person" />
      </template>

      <template v-else-if="step.kind === 'collect'">
        <ListField v-model="step.config.details" label="Details to collect" hint="One per line. It asks until it has them all." :max="10" :item-max="40" />
        <div v-if="detail.ai.provider === 'gateway'">
          <span class="label" aria-hidden="true">Model</span>
          <TextModelPicker v-model="step.config.model" label="Model" :list="gateway" :loading="gatewayLoading" :default-id="detail.ai.model" @retry="loadGateway" />
        </div>
      </template>

      <label v-else-if="step.kind === 'tag'" class="block"><span class="label">Tag</span><input v-model="step.config.tag" maxlength="30" class="field" placeholder="Quote" /></label>
      <label v-else-if="step.kind === 'note'" class="block"><span class="label">Note</span><textarea v-model="step.config.text" maxlength="500" rows="4" class="field leading-relaxed" placeholder="Added to the notes on the customer" /></label>

      <template v-else-if="step.kind === 'handover'">
        <label class="block"><span class="label">Tell the customer</span><textarea v-model="step.config.message" maxlength="600" rows="3" class="field leading-relaxed" /><span class="mt-1 block text-cap text-fg-3">Leave empty to hand over without a message.</span></label>
        <SwitchRow v-model="step.config.summary" label="Write a summary in the notes" />
      </template>

      <div v-if="exits.length" class="space-y-3 border-t border-line pt-4">
        <div v-for="x in exits" :key="x">
          <span class="label" aria-hidden="true">{{ x === "next" ? "Goes to" : `${EXIT_LABEL[x]} goes to` }}</span>
          <Dropdown :model-value="goesTo(x)" :label="x === 'next' ? 'Goes to' : `${EXIT_LABEL[x]} goes to`" :options="targets" class="w-full justify-between" @update:model-value="(to: string) => emit('connect', x, to || null)" />
        </div>
      </div>
    </div>

    <footer v-if="step.kind === 'agent' || deletable" class="flex h-11 shrink-0 items-center border-t border-line px-[18px] text-small">
      <button v-if="step.kind === 'agent'" type="button" class="font-medium text-accent hover:underline" @click="showPrompt(step.config)">Show the full prompt</button>
      <button v-if="deletable" type="button" class="ml-auto text-fg-2 hover:text-bad" @click="emit('remove')">Delete step</button>
    </footer>

    <Modal v-slot="{ titleId }" :open="promptOpen" title="The full prompt" width="760px" @close="promptOpen = false">
      <header class="flex items-center gap-3 border-b border-line py-2.5 pr-3 pl-4"><h2 :id="titleId" class="flex-1 text-section font-semibold">The full prompt</h2><button type="button" class="btn btn-ghost size-8 p-0" aria-label="Close" @click="promptOpen = false"><Icon name="x" /></button></header>
      <div class="min-h-[320px] overflow-y-auto p-4" tabindex="0">
        <p v-if="promptError" role="alert" class="text-small text-bad">Couldn’t load the prompt.</p>
        <pre v-else-if="prompt" class="font-mono text-cap leading-relaxed whitespace-pre-wrap text-fg-2 wrap-anywhere">{{ prompt.system }}

{{ prompt.prompt }}</pre>
        <p v-else class="text-small text-fg-3">Loading…</p>
      </div>
    </Modal>
  </aside>
</template>

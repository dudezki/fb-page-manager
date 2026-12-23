<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from "vue";
import { onBeforeRouteLeave, onBeforeRouteUpdate } from "vue-router";
import { api, type Page, type PageSettings, type Settings } from "../../api";
import { ago } from "../../format";
import { providerName, useAiModels } from "../../lib/aiModels";
import { aiOwner } from "../../lib/aiLock";
import { useAppStore } from "../../stores/app";
import AiTextBox from "../AiTextBox.vue";
import Icon from "../Icon.vue";
import SectionsSkeleton from "../skeletons/SectionsSkeleton.vue";
import { useSkeleton } from "../../composables/useSkeleton";
import ChoiceCards from "./ChoiceCards.vue";
import InstructionField from "./InstructionField.vue";
import AiGatewayKey from "./AiGatewayKey.vue";
import AiKeyNotice from "../AiKeyNotice.vue";
import { useAiReady } from "../../lib/aiReady";
import TextModelPicker from "./TextModelPicker.vue";
import MessengerWebhook from "./MessengerWebhook.vue";
import SavedReplies from "./SavedReplies.vue";

/** Everything that belongs to one Page: persona and role, caption instruction, rules, model and time zone. */
const props = defineProps<{ page: Page }>();

/** The Page ID and its webhook URL, each copyable: both are pasted into the Page's Meta app. */
const idRows = computed(() => [
  { label: "Page ID", value: props.page.id },
  { label: "Webhook URL", value: `${location.origin}/api/webhooks/meta/${encodeURIComponent(props.page.id)}` },
]);
const copiedRow = ref<string | null>(null);
let copiedTimer: ReturnType<typeof setTimeout> | undefined;
async function copyRow(row: { label: string; value: string }) {
  await navigator.clipboard.writeText(row.value);
  copiedRow.value = row.label;
  clearTimeout(copiedTimer);
  copiedTimer = setTimeout(() => (copiedRow.value = null), 1500);
}
const store = useAppStore();
const { ollama, gateway, gatewayLoading, loadGateway } = useAiModels();
/** The workspace's Gateway model, used here while this Page has picked Gateway but no model. */
const defaultGatewayModel = computed(() => workspace.value?.gatewayModel || null);

const MAX_RULES = 10;
/** Longest single rule; the server checks the same limit (MAX_RULE_CHARS in server/src/ai/polish.ts). */
const MAX_RULE_CHARS = 1000;
const CATEGORIES = [
  "AI fantasy films",
  "AI persona and lifestyle",
  "Short films and series",
  "Animation and cartoons",
  "Music and performance",
  "Comedy and skits",
  "Education and explainers",
  "News and commentary",
  "Gaming",
  "Brand or business",
];
const roles = computed(
  () =>
    [
      { value: "persona", title: "Speaks as the persona", desc: "First person, in the persona's own voice. For creator and character Pages." },
      { value: "narrator", title: "Speaks about the content", desc: "Narrator or studio voice. For film and series Pages." },
    ] as const,
);

const s = ref<PageSettings | null>(null);
// Heights of the loaded sections at desktop width, for a Page on the workspace instruction with no saved replies and
// no AI Gateway key of its own.
const pageSections = [
  { title: "Persona and role", note: 2, body: 394.25 },
  { title: "Caption instruction", note: 2, body: 280.25 },
  { title: "Rules for this Page", note: 1, body: 181.25 },
  { title: "Model and time zone", note: 1, body: 100.75 },
  { title: "Saved replies", note: 1, body: 28.5 },
  { title: "AI Gateway key", note: 0, body: 84.75 },
  { title: "Inbox webhook", note: 2, body: 277.75 },
];
const rulesText = ref("");
const workspace = ref<Settings | null>(null);
const loadError = ref<string | null>(null);
const skeleton = useSkeleton(() => !s.value && !loadError.value);
const savedJson = ref("");
const drafting = ref(false);
const saveBusy = ref(false);
const saveMsg = ref<{ ok: boolean; text: string } | null>(null);

const rules = computed(() =>
  rulesText.value
    .split("\n")
    .map((r) => r.trim())
    .filter(Boolean),
);
const snapshot = () => JSON.stringify([s.value, rules.value]);
const dirty = computed(() => !!s.value && snapshot() !== savedJson.value);
const categories = computed(() => (s.value?.category && !CATEGORIES.includes(s.value.category) ? [s.value.category, ...CATEGORIES] : CATEGORIES));
const zones = computed(() => {
  const list = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.("timeZone") ?? [];
  return ["UTC", ...list.filter((z) => z !== "UTC")];
});
/** Claude and Ollama need the workspace's key; a choice already made stays listed. The Gateway is always there: a Page can have its own key. */
const offered = (p: "anthropic" | "ollama") => s.value?.aiProvider === p || !!store.me?.app.aiReady.includes(p);
const aiReady = useAiReady("text", () => props.page.id);
const workspaceAi = computed(() => (store.me ? `${providerName[store.me.app.aiProvider]}, ${store.me.app.aiModel || "no model set"}` : ""));
const problem = computed(() => {
  if (!s.value) return null;
  if (rules.value.length > MAX_RULES) return `Remove ${rules.value.length - MAX_RULES} of the rules; a Page can have ${MAX_RULES}.`;
  const long = rules.value.findIndex((r) => r.length > MAX_RULE_CHARS);
  if (long >= 0)
    return `Rule ${long + 1} is ${rules.value[long]!.length.toLocaleString()} characters; keep each rule to ${MAX_RULE_CHARS.toLocaleString()} or fewer.`;
  if (s.value.instructionMode === "custom" && s.value.systemInstruction.trim().length < 20)
    return "Write the custom instruction, generate one with AI, or switch to the workspace default.";
  return null;
});
const draftDate = computed(() =>
  s.value?.instructionDraft ? new Date(s.value.instructionDraft.at).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : "",
);

onMounted(async () => {
  try {
    const [mine, app] = await Promise.all([api.pageSettings(props.page.id), api.settings()]);
    s.value = mine.settings;
    workspace.value = app.settings;
    rulesText.value = props.page.captionRules.join("\n");
    savedJson.value = snapshot();
  } catch (e) {
    loadError.value = e instanceof Error ? e.message : String(e);
  }
});

// "Generate with AI" drafts in place, in the custom instruction box; Discard restores the mode it started from.
const field = ref<InstanceType<typeof InstructionField> | null>(null);
let modeBefore: PageSettings["instructionMode"] = "custom";
async function generateInstruction() {
  if (!s.value) return;
  modeBefore = s.value.instructionMode;
  s.value.instructionMode = "custom";
  await nextTick();
  void field.value?.start();
}
function acceptDraft(postCount: number) {
  if (!s.value) return;
  s.value.instructionDraft = { at: new Date().toISOString(), posts: postCount };
  saveMsg.value = null;
}
function discardDraft() {
  if (s.value) s.value.instructionMode = modeBefore;
}

function copyDefault() {
  if (!s.value || !workspace.value) return;
  s.value.systemInstruction = workspace.value.systemInstruction;
  s.value.instructionDraft = null;
}

async function save() {
  if (!s.value || problem.value) return;
  saveBusy.value = true;
  saveMsg.value = null;
  try {
    const r = await api.savePageSettings(props.page.id, s.value, rules.value);
    s.value = r.settings;
    rulesText.value = r.page.captionRules.join("\n");
    savedJson.value = snapshot();
    saveMsg.value = { ok: true, text: "Saved." };
    void store.refresh();
  } catch (e) {
    saveMsg.value = { ok: false, text: e instanceof Error ? e.message : String(e) };
  } finally {
    saveBusy.value = false;
  }
}

// ---- Connection ----
const pageBusy = ref(false);
const pageMsg = ref<{ ok: boolean; text: string } | null>(null);
async function pageAction(fn: () => Promise<unknown>, done: string) {
  pageBusy.value = true;
  pageMsg.value = null;
  try {
    await fn();
    pageMsg.value = { ok: true, text: done };
    await store.refresh();
  } catch (e) {
    pageMsg.value = { ok: false, text: e instanceof Error ? e.message : String(e) };
  } finally {
    pageBusy.value = false;
  }
}

// ---- Don't lose unsaved work ----
const leave = () => !dirty.value || window.confirm(`Leave without saving the changes to ${props.page.name}?`);
onBeforeRouteLeave(leave);
onBeforeRouteUpdate(leave);
const beforeUnload = (e: BeforeUnloadEvent) => {
  if (dirty.value) e.preventDefault();
};
window.addEventListener("beforeunload", beforeUnload);
onBeforeUnmount(() => window.removeEventListener("beforeunload", beforeUnload));
</script>

<template>
  <div>
    <header class="flex flex-wrap items-center gap-3">
      <!-- On desktop the avatar spans the name, status, Page ID and webhook rows (20 + 18 + 4 + 28 + 28 px). -->
      <img v-if="page.pictureUrl" :src="page.pictureUrl" alt="" class="size-10 self-start rounded-md object-cover md:size-[98px] md:rounded-lg" />
      <span v-else class="grid size-10 place-items-center self-start rounded-md bg-raised text-fg-3 md:size-[98px] md:rounded-lg"><Icon name="play" /></span>
      <div class="min-w-[200px] flex-1">
        <h2 class="text-section font-semibold">{{ page.name }}</h2>
        <p class="flex items-start gap-1.5 text-small" :class="page.connected ? 'text-fg-3' : 'text-warn'">
          <span class="mt-1.5 size-1.5 shrink-0 rounded-full" :class="page.connected ? 'bg-ok' : 'bg-warn'" aria-hidden="true" />
          {{
            page.connected
              ? `Connected · token added ${ago(page.tokenAddedAt)} · synced ${page.lastSyncedAt ? ago(page.lastSyncedAt) : "not yet"}`
              : "No token. Connect it again under Workspace defaults."
          }}
        </p>
        <dl class="mt-1 grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-2 text-cap text-fg-3">
          <template v-for="row in idRows" :key="row.label">
            <dt>{{ row.label }}</dt>
            <dd class="flex min-w-0 items-center gap-1">
              <span class="truncate font-mono text-fg-2">{{ row.value }}</span>
              <button
                type="button"
                class="grid size-7 shrink-0 place-items-center rounded-md text-fg-3 hover:bg-raised hover:text-fg max-md:size-11"
                :aria-label="copiedRow === row.label ? `${row.label} copied` : `Copy ${row.label.toLowerCase()}`"
                :title="copiedRow === row.label ? 'Copied' : 'Copy'"
                @click="copyRow(row)"
              >
                <Icon :name="copiedRow === row.label ? 'check' : 'copy'" :size="14" :class="{ 'text-ok': copiedRow === row.label }" />
              </button>
            </dd>
          </template>
        </dl>
      </div>
      <template v-if="page.connected">
        <button type="button" class="btn btn-secondary" :disabled="pageBusy" @click="pageAction(() => api.sync(page.id), 'Synced.')">
          <Icon name="refresh" :class="{ 'animate-spin': pageBusy }" /> Sync now
        </button>
        <button
          type="button"
          class="btn btn-ghost text-bad"
          :disabled="pageBusy"
          @click="pageAction(() => api.disconnect(page.id), 'Token removed. Stats, history and these settings are kept.')"
        >
          Remove token
        </button>
      </template>
    </header>
    <p v-if="page.syncError" class="notice notice-warn mt-3 whitespace-pre-line">{{ page.syncError }}</p>
    <p v-if="pageMsg" role="status" class="mt-2 text-small" :class="pageMsg.ok ? 'result-ok' : 'result-bad'">{{ pageMsg.text }}</p>

    <p v-if="loadError" role="alert" class="notice notice-bad mt-8">Couldn't load this Page's settings: {{ loadError }}</p>
    <SectionsSkeleton v-else-if="skeleton" class="mt-8" label="Loading this Page's settings…" :sections="pageSections" />

    <form v-else-if="s" class="fade-in mt-8 space-y-8" @submit.prevent="save">
      <section class="border-t border-line pt-8" aria-labelledby="persona-h">
        <h2 id="persona-h" class="text-section font-semibold">Persona and role</h2>
        <p class="mt-1 max-w-[68ch] text-small text-fg-3">
          Who this Page is and how the AI writes for it. Used in every caption for this Page and read when the AI drafts the instruction.
        </p>
        <div class="mt-4 grid gap-4 sm:grid-cols-2">
          <label class="block">
            <span class="label">Category</span>
            <select v-model="s.category" class="field">
              <option value="">Not set</option>
              <option v-for="c in categories" :key="c" :value="c">{{ c }}</option>
            </select>
            <span class="mt-1.5 block text-cap text-fg-3">What the Page posts. The starting point for an AI draft.</span>
          </label>
          <label class="block">
            <span class="label">Caption language</span>
            <input v-model="s.language" type="text" maxlength="60" class="field" placeholder="Same as the description" />
            <span class="mt-1.5 block text-cap text-fg-3">Leave empty to follow the language you write the description in.</span>
          </label>
        </div>
        <label class="mt-4 block">
          <span class="label">Persona</span>
          <textarea v-model="s.persona" rows="3" maxlength="2000" class="field" placeholder="Who is speaking, their personality and what they care about" />
        </label>
        <div class="mt-4">
          <span class="label" aria-hidden="true">AI role</span>
          <ChoiceCards v-model="s.aiRole" :name="`role-${page.id}`" legend="AI role" :options="roles" />
        </div>
        <label class="mt-4 block">
          <span class="label">Audience</span>
          <input v-model="s.audience" type="text" maxlength="300" class="field" placeholder="Who the captions talk to" />
        </label>
      </section>

      <section class="border-t border-line pt-8" aria-labelledby="instr-h">
        <div class="flex flex-wrap items-start gap-x-4 gap-y-3">
          <div class="min-w-[240px] flex-1">
            <h2 id="instr-h" class="text-section font-semibold">Caption instruction</h2>
            <p class="mt-1 max-w-[68ch] text-small text-fg-3">
              The system instruction behind every caption on this Page. The persona above and the rules below are added on top.
            </p>
          </div>
          <button v-if="aiReady" type="button" class="btn btn-ai" :disabled="drafting || aiOwner !== null" @click="generateInstruction">
            <Icon name="wand" /> Generate with AI
          </button>
        </div>
        <AiKeyNotice v-if="!aiReady" class="mt-4" to="write this instruction with AI" />

        <fieldset class="mt-4 inline-flex gap-0.5 rounded-md bg-raised p-0.5 disabled:opacity-60" :disabled="drafting">
          <legend class="sr-only">Which instruction this Page uses</legend>
          <label
            v-for="o in [
              { v: 'default', t: 'Workspace default' },
              { v: 'custom', t: 'Custom for this Page' },
            ] as const"
            :key="o.v"
            class="cursor-pointer rounded-sm px-3 py-1 text-small font-medium has-focus-visible:outline-2 has-focus-visible:outline-accent"
            :class="s.instructionMode === o.v ? 'bg-app text-fg' : 'text-fg-2 hover:text-fg'"
          >
            <input v-model="s.instructionMode" type="radio" :name="`mode-${page.id}`" :value="o.v" class="sr-only" />
            {{ o.t }}
          </label>
        </fieldset>

        <template v-if="s.instructionMode === 'custom'">
          <InstructionField
            ref="field"
            v-model="s.systemInstruction"
            :page-id="page.id"
            :settings="s"
            :rules="rules.slice(0, MAX_RULES)"
            @busy="drafting = $event"
            @accepted="acceptDraft"
            @discarded="discardDraft"
          />
          <div class="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1">
            <p class="min-w-[200px] flex-1 text-cap text-fg-3">
              <template v-if="s.instructionDraft">
                Started from an AI draft on {{ draftDate
                }}{{ s.instructionDraft.posts ? `, based on ${s.instructionDraft.posts} posts` : ", without post insights" }}.
              </template>
            </p>
            <button type="button" class="btn btn-ghost h-8 text-small" :disabled="drafting" @click="copyDefault">Copy from workspace default</button>
          </div>
        </template>
        <template v-else>
          <pre
            class="mt-3 max-h-[220px] overflow-y-auto rounded-md border border-line bg-surface px-3 py-2.5 font-mono text-cap leading-relaxed whitespace-pre-wrap text-fg-2"
            tabindex="0"
            aria-label="Workspace default instruction, read only"
            >{{ workspace?.systemInstruction }}</pre>
          <p class="mt-1.5 text-cap text-fg-3">
            Read only here. Edit it under <RouterLink :to="{ name: 'settings' }" class="text-fg-2 underline hover:text-fg">Workspace defaults</RouterLink
            >{{ aiReady ? ", switch to Custom, or use Generate with AI to write one for this Page." : ", or switch to Custom." }}
          </p>
        </template>
      </section>

      <section class="border-t border-line pt-8" aria-labelledby="rules-h">
        <h2 id="rules-h" class="text-section font-semibold">Rules for this Page</h2>
        <p class="mt-1 max-w-[68ch] text-small text-fg-3">Short, hard rules the AI must always follow here. One per line, up to {{ MAX_RULES }}.</p>
        <AiTextBox
          v-model="rulesText"
          class="mt-4"
          label="Rules, one per line"
          noun="rules"
          view-key="page-rules"
          :rows="6"
          :maxlength="MAX_RULES * (MAX_RULE_CHARS + 1)"
          placeholder="One rule per line, e.g. Always credit the studio as @EmberWorks"
          :page-id="page.id"
          :ai="s"
        />
        <p class="mt-1.5 text-cap" :class="rules.length > MAX_RULES ? 'text-warn' : 'text-fg-3'">{{ rules.length }} of {{ MAX_RULES }} rules</p>
      </section>

      <section class="border-t border-line pt-8" aria-labelledby="model-h">
        <h2 id="model-h" class="text-section font-semibold">Model and time zone</h2>
        <p class="mt-1 max-w-[68ch] text-small text-fg-3">Both follow the workspace default unless this Page needs something different.</p>
        <div class="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-2">
          <div>
            <label class="block">
              <span class="label">AI for this Page</span>
              <select v-model="s.aiProvider" class="field" @change="s.aiModel = ''">
                <option :value="null">Workspace default · {{ workspaceAi }}</option>
                <option v-if="offered('anthropic')" value="anthropic">Claude</option>
                <option v-if="offered('ollama')" value="ollama">Ollama</option>
                <option value="gateway">Vercel AI Gateway</option>
              </select>
            </label>
            <TextModelPicker
              v-if="s.aiProvider === 'gateway'"
              v-model="s.aiModel"
              class="mt-2"
              label="Model for this Page"
              :list="gateway"
              :loading="gatewayLoading"
              :default-id="defaultGatewayModel"
              @retry="loadGateway"
            />
            <label v-else-if="s.aiProvider" class="mt-2 block">
              <span class="sr-only">{{ providerName[s.aiProvider] }} model for this Page</span>
              <input
                v-model="s.aiModel"
                type="text"
                :list="`models-${page.id}`"
                maxlength="100"
                spellcheck="false"
                autocomplete="off"
                class="field font-mono"
                placeholder="Model, or empty for the workspace's"
              />
              <datalist :id="`models-${page.id}`"><option v-for="m in s.aiProvider === 'ollama' ? (ollama?.models ?? []) : []" :key="m" :value="m" /></datalist>
            </label>
            <span class="mt-1.5 block text-cap text-fg-3">Writes this Page's captions, instruction drafts, Home strategy and thumbnail prompts.</span>
          </div>
          <label class="block">
            <span class="label">Time zone</span>
            <select v-model="s.timezone" class="field">
              <option :value="null">Workspace default · {{ workspace?.timezone }}</option>
              <option v-for="z in zones" :key="z" :value="z">{{ z }}</option>
            </select>
            <span class="mt-1.5 block text-cap text-fg-3">Used for this Page's best posting times and heatmap.</span>
          </label>
        </div>
      </section>

      <SavedReplies :page-id="page.id" />

      <AiGatewayKey :page-id="page.id" :page-name="page.name" />

      <MessengerWebhook :page-id="page.id" :page-name="page.name" />

      <div class="sticky bottom-0 flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-line bg-app/95 py-3 backdrop-blur-sm">
        <button class="btn btn-primary" :disabled="saveBusy || !dirty || !!problem">{{ saveBusy ? "Saving…" : "Save Page settings" }}</button>
        <p v-if="problem" class="text-small text-warn">{{ problem }}</p>
        <p v-else-if="saveMsg && !(saveMsg.ok && dirty)" role="status" class="text-small" :class="saveMsg.ok ? 'result-ok' : 'result-bad'">{{ saveMsg.text }}</p>
        <p v-else-if="dirty" class="text-small text-fg-3">Unsaved changes</p>
      </div>
    </form>
  </div>
</template>

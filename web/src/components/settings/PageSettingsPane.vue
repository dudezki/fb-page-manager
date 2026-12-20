<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from "vue";
import { onBeforeRouteLeave, onBeforeRouteUpdate } from "vue-router";
import { api, type Page, type PageSettings, type Settings } from "../../api";
import { ago } from "../../format";
import { providerName, useAiModels } from "../../lib/aiModels";
import { useAppStore } from "../../stores/app";
import Icon from "../Icon.vue";
import SectionsSkeleton from "../skeletons/SectionsSkeleton.vue";
import { useSkeleton } from "../../composables/useSkeleton";
import ChoiceCards from "./ChoiceCards.vue";
import InstructionField from "./InstructionField.vue";

/** Everything that belongs to one Page: persona and role, caption instruction, rules, model and time zone. */
const props = defineProps<{ page: Page }>();
const store = useAppStore();
const { modelsFor } = useAiModels();

const MAX_RULES = 10;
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
const pageSections = [
  { title: "Persona and role" },
  { title: "Caption instruction", fields: 1, tall: true },
  { title: "Rules for this Page", fields: 1 },
  { title: "Model and time zone" },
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
const workspaceAi = computed(() => (store.me ? `${providerName[store.me.app.aiProvider]}, ${store.me.app.aiModel || "no model set"}` : ""));
const problem = computed(() => {
  if (!s.value) return null;
  if (rules.value.length > MAX_RULES) return `Remove ${rules.value.length - MAX_RULES} of the rules; a Page can have ${MAX_RULES}.`;
  if (rules.value.some((r) => r.length > 300)) return "Keep each rule under 300 characters.";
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
      <img v-if="page.pictureUrl" :src="page.pictureUrl" alt="" class="size-10 rounded-md object-cover" />
      <span v-else class="grid size-10 place-items-center rounded-md bg-raised text-fg-3"><Icon name="play" /></span>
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
    <p v-if="page.syncError" class="mt-3 rounded-md bg-warn-soft px-3 py-2 text-cap whitespace-pre-line text-warn">{{ page.syncError }}</p>
    <p v-if="pageMsg" role="status" class="mt-2 text-small" :class="pageMsg.ok ? 'text-ok' : 'text-bad'">{{ pageMsg.text }}</p>

    <p v-if="loadError" role="alert" class="mt-8 rounded-md bg-bad-soft px-3 py-2 text-small text-bad">Couldn't load this Page's settings: {{ loadError }}</p>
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
          <button type="button" class="btn btn-ai" :disabled="drafting" @click="generateInstruction"><Icon name="wand" /> Generate with AI</button>
        </div>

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
            Read only here. Edit it under <RouterLink :to="{ name: 'settings' }" class="text-fg-2 underline hover:text-fg">Workspace defaults</RouterLink>,
            switch to Custom, or use Generate with AI to write one for this Page.
          </p>
        </template>
      </section>

      <section class="border-t border-line pt-8" aria-labelledby="rules-h">
        <h2 id="rules-h" class="text-section font-semibold">Rules for this Page</h2>
        <p class="mt-1 max-w-[68ch] text-small text-fg-3">Short, hard rules the AI must always follow here. One per line, up to {{ MAX_RULES }}.</p>
        <label class="mt-4 block">
          <span class="sr-only">Rules, one per line</span>
          <textarea v-model="rulesText" rows="4" class="field" placeholder="One rule per line, e.g. Always credit the studio as @EmberWorks" />
        </label>
        <p class="mt-1.5 text-cap" :class="rules.length > MAX_RULES ? 'text-warn' : 'text-fg-3'">{{ rules.length }} of {{ MAX_RULES }} rules</p>
      </section>

      <section class="border-t border-line pt-8" aria-labelledby="model-h">
        <h2 id="model-h" class="text-section font-semibold">Model and time zone</h2>
        <p class="mt-1 max-w-[68ch] text-small text-fg-3">Both follow the workspace default unless this Page needs something different.</p>
        <div class="mt-4 grid gap-4 sm:grid-cols-2">
          <div>
            <label class="block">
              <span class="label">AI for this Page</span>
              <select v-model="s.aiProvider" class="field">
                <option :value="null">Workspace default · {{ workspaceAi }}</option>
                <option value="anthropic">Claude</option>
                <option value="ollama">Ollama</option>
                <option value="gateway">Vercel AI Gateway</option>
              </select>
            </label>
            <label v-if="s.aiProvider" class="mt-2 block">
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
              <datalist :id="`models-${page.id}`"><option v-for="m in modelsFor(s.aiProvider)" :key="m" :value="m" /></datalist>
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

      <div class="sticky bottom-0 flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-line bg-app/95 py-3 backdrop-blur-sm">
        <button class="btn btn-primary" :disabled="saveBusy || !dirty || !!problem">{{ saveBusy ? "Saving…" : "Save Page settings" }}</button>
        <p v-if="problem" class="text-small text-warn">{{ problem }}</p>
        <p v-else-if="saveMsg && !(saveMsg.ok && dirty)" role="status" class="text-small" :class="saveMsg.ok ? 'text-ok' : 'text-bad'">{{ saveMsg.text }}</p>
        <p v-else-if="dirty" class="text-small text-fg-3">Unsaved changes</p>
      </div>
    </form>
  </div>
</template>

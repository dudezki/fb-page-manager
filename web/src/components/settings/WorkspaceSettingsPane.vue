<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { api, type AiKey, type AiProviderId, type Settings } from "../../api";
import { loadOllama, useAiModels } from "../../lib/aiModels";
import { useAppStore } from "../../stores/app";
import AiTextBox from "../AiTextBox.vue";
import SectionsSkeleton from "../skeletons/SectionsSkeleton.vue";
import { useSkeleton } from "../../composables/useSkeleton";
import AiKeysSection from "./AiKeysSection.vue";
import ChoiceCards from "./ChoiceCards.vue";
import TextModelPicker from "./TextModelPicker.vue";

const store = useAppStore();
const { ollama, gateway, gatewayLoading, loadGateway } = useAiModels();
/** The saved default, which the picker marks; the form may hold another one until it is saved. */
const savedGatewayModel = ref<string | null>(null);
const rememberDefault = (s: Settings) => (savedGatewayModel.value = s.gatewayModel || null);

// ---- Defaults ----
const settings = ref<Settings | null>(null);
const keys = ref<AiKey[]>([]);
const builtInInstruction = ref("");
const loadError = ref<string | null>(null);
const skeleton = useSkeleton(() => !settings.value && !loadError.value);
// Heights of the loaded sections at desktop width. Only Default AI varies: the Gateway picker is taller than a model box.
const sections = computed(() => [
  { title: "AI keys", note: 1, body: 166 },
  { title: "Default AI", note: 3, body: store.me?.app.aiReady.length === 0 ? 47 : store.me?.app.aiProvider === "gateway" ? 184.25 : 168.25 },
  { title: "Time zone", note: 1, body: 38 },
  { title: "Motion videos", note: 2, body: 38 },
  { title: "Default caption instruction", note: 2, body: 335.5 },
]);
const saveBusy = ref(false);
const saveMsg = ref<{ ok: boolean; text: string } | null>(null);
const zones = computed(() => {
  const list = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.("timeZone") ?? [];
  return ["UTC", ...list.filter((z) => z !== "UTC")];
});
const browserZone = Intl.DateTimeFormat().resolvedOptions().timeZone;

const providers = computed(
  () =>
    [
      { value: "anthropic", title: "Claude", desc: "Direct to Anthropic with your own API key" },
      { value: "ollama", title: "Ollama", desc: ollama.value?.cloud ? "Ollama Cloud with your own API key" : "Local Ollama server" },
      { value: "gateway", title: "Vercel AI Gateway", desc: "Many models through one account, billed on Vercel" },
    ] as const satisfies readonly { value: AiProviderId; title: string; desc: string }[],
);
/** Only what this workspace has a key for can be its default. */
const usable = computed(() => providers.value.filter((p) => keys.value.some((k) => k.provider === p.value && k.source)));
const chosen = computed(() => usable.value.find((p) => p.value === settings.value?.aiProvider) ?? null);

/** A key was added or removed: the default AI may have moved to it, and the lists and buttons elsewhere follow. */
function keysChanged(provider: AiProviderId, aiProvider: AiProviderId) {
  if (settings.value && !chosen.value) settings.value.aiProvider = aiProvider;
  if (provider === "ollama") loadOllama();
  void store.refresh();
}
const modelKey = { anthropic: "anthropicModel", ollama: "ollamaModel", gateway: "gatewayModel" } as const;
const modelHint = computed(() => {
  const s = settings.value;
  if (!s) return "";
  if (s.aiProvider === "anthropic") return "claude-haiku-5-5 is the low-cost default.";
  return `${ollama.value?.models ? `${ollama.value.models.length} models available at ${ollama.value.url}.` : `Couldn't list models from ${ollama.value?.url ?? "Ollama"}.`} Check your Ollama plan for which ones are free.`;
});

onMounted(async () => {
  try {
    const [r, k] = await Promise.all([api.settings(), api.aiKeys()]);
    keys.value = k.keys;
    settings.value = r.settings;
    rememberDefault(r.settings);
    builtInInstruction.value = r.defaultInstruction;
  } catch (e) {
    loadError.value = e instanceof Error ? e.message : String(e);
  }
});

/** The star in the list saves the default at once and leaves the rest of the form as it is. */
async function makeDefault(id: string) {
  if (!settings.value) return;
  saveMsg.value = null;
  try {
    const saved = (await api.saveSettings({ aiProvider: "gateway", gatewayModel: id })).settings;
    rememberDefault(saved);
    settings.value.gatewayModel = saved.gatewayModel;
    void store.refresh();
  } catch (e) {
    saveMsg.value = { ok: false, text: e instanceof Error ? e.message : String(e) };
  }
}

async function save() {
  if (!settings.value) return;
  saveBusy.value = true;
  saveMsg.value = null;
  try {
    // The AI budget is saved from AI spend and budget; leaving it out keeps a change made there since this form loaded.
    const { aiBudgetUsd: _usd, aiBudgetWarnPct: _pct, aiBudgetWhenOver: _over, ...defaults } = settings.value;
    settings.value = (await api.saveSettings(defaults)).settings;
    rememberDefault(settings.value);
    saveMsg.value = { ok: true, text: "Defaults saved." };
    void store.refresh();
  } catch (e) {
    saveMsg.value = { ok: false, text: e instanceof Error ? e.message : String(e) };
  } finally {
    saveBusy.value = false;
  }
}
</script>

<template>
  <div class="space-y-8">
    <header>
      <h2 class="text-section font-semibold">Workspace defaults</h2>
      <p class="mt-0.5 max-w-[68ch] text-small text-fg-3">
        Used by every Page that has not set its own. Changing a default never overwrites a Page's custom settings.
      </p>
    </header>

    <p v-if="loadError" role="alert" class="notice notice-bad">Couldn't load the defaults: {{ loadError }}</p>

    <SectionsSkeleton v-if="skeleton" label="Loading the defaults…" :sections="sections" />
    <template v-else-if="settings">
    <AiKeysSection v-model="keys" class="fade-in" @changed="keysChanged" />
    <form class="fade-in space-y-8" @submit.prevent="save">
      <section class="border-t border-line pt-8" aria-labelledby="ai-h">
        <h2 id="ai-h" class="text-section font-semibold">Default AI</h2>
        <p class="mt-1 max-w-[68ch] text-small text-fg-3">
          One choice for everything the AI writes: captions, instruction drafts, the Home strategy and thumbnail prompts. A Page can pick its own under Model
          and time zone, and that choice then covers all of these for that Page. Thumbnail images are always drawn through Vercel AI Gateway.
        </p>
        <p v-if="!usable.length" class="mt-4 rounded-lg border border-line bg-surface px-4 py-3.5 text-body">Add a key above to choose the default AI.</p>
        <ChoiceCards v-else v-model="settings.aiProvider" class="mt-4" name="provider" legend="Default AI provider" :options="usable" />
        <div v-if="chosen?.value === 'gateway'" class="mt-4 max-w-[420px]">
          <span class="label" aria-hidden="true">Vercel AI Gateway model</span>
          <TextModelPicker
            v-model="settings.gatewayModel"
            label="Vercel AI Gateway model"
            :list="gateway"
            :loading="gatewayLoading"
            :default-id="savedGatewayModel"
            can-make-default
            @make-default="makeDefault"
            @retry="loadGateway"
          />
          <span class="mt-1.5 block text-cap text-fg-3">Used by every Page that has not picked its own.</span>
        </div>
        <label v-else-if="chosen" class="mt-4 block max-w-[420px]">
          <span class="label">{{ chosen.title }} model</span>
          <input
            v-model="settings[modelKey[settings.aiProvider]]"
            type="text"
            list="default-models"
            spellcheck="false"
            autocomplete="off"
            class="field font-mono"
            placeholder="model name"
          />
          <datalist id="default-models"><option v-for="m in settings.aiProvider === 'ollama' ? (ollama?.models ?? []) : []" :key="m" :value="m" /></datalist>
          <span class="mt-1.5 block text-cap text-fg-3">{{ modelHint }}</span>
        </label>
      </section>

      <section class="border-t border-line pt-8" aria-labelledby="tz-h">
        <h2 id="tz-h" class="text-section font-semibold">Time zone</h2>
        <p class="mt-1 text-small text-fg-3">Used for best posting times and the weekday heatmap.</p>
        <div class="mt-4 flex flex-wrap items-center gap-2">
          <select v-model="settings.timezone" class="field max-w-[320px]" aria-label="Time zone">
            <option v-for="z in zones" :key="z" :value="z">{{ z }}</option>
          </select>
          <button v-if="settings.timezone !== browserZone" type="button" class="btn btn-ghost h-8 text-small" @click="settings.timezone = browserZone">
            Use {{ browserZone }}
          </button>
        </div>
      </section>

      <section class="border-t border-line pt-8" aria-labelledby="motion-h">
        <h2 id="motion-h" class="text-section font-semibold">Motion videos</h2>
        <p class="mt-1 max-w-[68ch] text-small text-fg-3">
          Most Upload → Motion may spend each calendar month, charged to your AI Gateway credit. Set 0 to turn it off.
        </p>
        <label class="mt-4 flex max-w-[220px] items-center gap-2">
          <span class="text-body text-fg-3">$</span>
          <input
            v-model.number="settings.motionMonthlyCapUsd"
            type="number"
            min="0"
            max="1000"
            step="1"
            inputmode="decimal"
            class="field tnum"
            aria-label="Monthly limit for motion videos, in US dollars"
          />
          <span class="text-small whitespace-nowrap text-fg-3">a month</span>
        </label>
      </section>

      <section class="border-t border-line pt-8" aria-labelledby="si-h">
        <h2 id="si-h" class="text-section font-semibold">Default caption instruction</h2>
        <p class="mt-1 max-w-[68ch] text-small text-fg-3">
          The starting instruction for Pages without their own. Each Page's persona and rules are added on top.
        </p>
        <AiTextBox
          v-model="settings.systemInstruction"
          class="mt-4"
          label="Default caption instruction"
          noun="instruction"
          view-key="workspace-instruction"
          :rows="16"
          :maxlength="12000"
          mono
        />
        <button
          v-if="settings.systemInstruction !== builtInInstruction"
          type="button"
          class="btn btn-ghost mt-1 h-8 text-small"
          @click="settings.systemInstruction = builtInInstruction"
        >
          Restore the built-in default
        </button>
      </section>

      <div class="sticky bottom-0 flex items-center gap-3 border-t border-line bg-app/95 py-3 backdrop-blur-sm">
        <button class="btn btn-primary" :disabled="saveBusy">{{ saveBusy ? "Saving…" : "Save defaults" }}</button>
        <p v-if="saveMsg" role="status" class="text-small" :class="saveMsg.ok ? 'result-ok' : 'result-bad'">{{ saveMsg.text }}</p>
      </div>
    </form>
    </template>
  </div>
</template>

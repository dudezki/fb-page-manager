<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { api, type AiProviderId, type Settings } from "../../api";
import { useAiModels } from "../../lib/aiModels";
import { useAppStore } from "../../stores/app";
import Icon from "../Icon.vue";
import SectionsSkeleton from "../skeletons/SectionsSkeleton.vue";
import { useSkeleton } from "../../composables/useSkeleton";
import ChoiceCards from "./ChoiceCards.vue";

const store = useAppStore();
const { ollama, gateway, modelsFor } = useAiModels();

// ---- Connect a Page ----
const token = ref("");
const connectBusy = ref(false);
const connectMsg = ref<{ ok: boolean; text: string } | null>(null);

async function connect() {
  connectBusy.value = true;
  connectMsg.value = null;
  try {
    const { pages } = await api.connect(token.value.trim());
    token.value = ""; // never kept in the browser
    connectMsg.value = { ok: true, text: `Connected ${pages.map((p) => p.name).join(", ")}. Open it in the list to give it a persona. Stats sync in the next few minutes.` };
    await store.refresh();
  } catch (e) {
    connectMsg.value = { ok: false, text: e instanceof Error ? e.message : String(e) };
  } finally {
    connectBusy.value = false;
  }
}

// ---- Defaults ----
const settings = ref<Settings | null>(null);
const builtInInstruction = ref("");
const loadError = ref<string | null>(null);
const skeleton = useSkeleton(() => !settings.value && !loadError.value);
const sections = [{ title: "Default AI" }, { title: "Time zone", fields: 1 }, { title: "Default caption instruction", fields: 0, tall: true }];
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
const modelKey = { anthropic: "anthropicModel", ollama: "ollamaModel", gateway: "gatewayModel" } as const;
const modelHint = computed(() => {
  const s = settings.value;
  if (!s) return "";
  if (s.aiProvider === "anthropic") return "claude-haiku-5-5 is the low-cost default.";
  if (s.aiProvider === "gateway") {
    return gateway.value ? `${gateway.value.length} text models available. Written as creator/model, for example anthropic/claude-haiku-5-5.` : "Couldn't list Gateway models. Type one as creator/model.";
  }
  return `${ollama.value?.models ? `${ollama.value.models.length} models available at ${ollama.value.url}.` : `Couldn't list models from ${ollama.value?.url ?? "Ollama"}.`} Check your Ollama plan for which ones are free.`;
});

onMounted(async () => {
  try {
    const r = await api.settings();
    settings.value = r.settings;
    builtInInstruction.value = r.defaultInstruction;
  } catch (e) {
    loadError.value = e instanceof Error ? e.message : String(e);
  }
});

async function save() {
  if (!settings.value) return;
  saveBusy.value = true;
  saveMsg.value = null;
  try {
    settings.value = (await api.saveSettings(settings.value)).settings;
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
      <p class="mt-0.5 max-w-[68ch] text-small text-fg-3">Used by every Page that has not set its own. Changing a default never overwrites a Page's custom settings.</p>
    </header>

    <section id="connect" class="border-t border-line pt-8" aria-labelledby="connect-h">
      <h2 id="connect-h" class="text-section font-semibold">Connect a Page</h2>
      <p class="mt-1 max-w-[68ch] text-small text-fg-3">
        Paste a Page access token, or a user token that manages your Pages. It is checked with Facebook, encrypted and stored on the server. It is never shown
        again or sent to anyone's browser.
      </p>
      <form class="mt-4 flex flex-wrap gap-2" @submit.prevent="connect">
        <label class="sr-only" for="fb-token">Facebook access token</label>
        <input id="fb-token" v-model="token" type="password" autocomplete="off" spellcheck="false" placeholder="Paste token" class="field min-w-[240px] flex-1 font-mono" />
        <button class="btn btn-primary h-[38px]" :disabled="connectBusy || token.trim().length < 20"><Icon name="link" /> {{ connectBusy ? "Checking…" : "Connect" }}</button>
      </form>
      <p v-if="connectMsg" role="status" class="mt-2 rounded-md px-3 py-2 text-small" :class="connectMsg.ok ? 'bg-ok-soft text-ok' : 'bg-bad-soft text-bad'">{{ connectMsg.text }}</p>
      <p class="mt-2 text-cap text-fg-3">Needs pages_show_list, pages_read_engagement, pages_manage_posts and read_insights. Graph API {{ store.me?.app.graphVersion }}.</p>
    </section>

    <p v-if="loadError" role="alert" class="rounded-md bg-bad-soft px-3 py-2 text-small text-bad">Couldn't load the defaults: {{ loadError }}</p>

    <SectionsSkeleton v-if="skeleton" label="Loading the defaults…" :sections="sections" />
    <form v-else-if="settings" class="fade-in space-y-8" @submit.prevent="save">
      <section class="border-t border-line pt-8" aria-labelledby="ai-h">
        <h2 id="ai-h" class="text-section font-semibold">Default AI</h2>
        <p class="mt-1 max-w-[68ch] text-small text-fg-3">
          One choice for everything the AI writes: captions, instruction drafts, the Home strategy and thumbnail prompts. A Page can pick its own under Model
          and time zone, and that choice then covers all of these for that Page. Thumbnail images are always drawn through Vercel AI Gateway.
        </p>
        <ChoiceCards v-model="settings.aiProvider" class="mt-4" name="provider" legend="Default AI provider" :options="providers" />
        <label class="mt-4 block max-w-[420px]">
          <span class="label">{{ providers.find((p) => p.value === settings!.aiProvider)!.title }} model</span>
          <input v-model="settings[modelKey[settings.aiProvider]]" type="text" list="default-models" spellcheck="false" autocomplete="off" class="field font-mono" placeholder="model name" />
          <datalist id="default-models"><option v-for="m in modelsFor(settings.aiProvider)" :key="m" :value="m" /></datalist>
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
          <button v-if="settings.timezone !== browserZone" type="button" class="btn btn-ghost h-8 text-small" @click="settings.timezone = browserZone">Use {{ browserZone }}</button>
        </div>
      </section>

      <section class="border-t border-line pt-8" aria-labelledby="si-h">
        <h2 id="si-h" class="text-section font-semibold">Default caption instruction</h2>
        <p class="mt-1 max-w-[68ch] text-small text-fg-3">The starting instruction for Pages without their own. Each Page's persona and rules are added on top.</p>
        <label class="mt-4 block">
          <span class="sr-only">Default caption instruction</span>
          <textarea v-model="settings.systemInstruction" rows="16" spellcheck="false" class="field font-mono text-cap leading-relaxed" />
        </label>
        <button v-if="settings.systemInstruction !== builtInInstruction" type="button" class="btn btn-ghost mt-1 h-8 text-small" @click="settings.systemInstruction = builtInInstruction">
          Restore the built-in default
        </button>
      </section>

      <div class="sticky bottom-0 flex items-center gap-3 border-t border-line bg-app/95 py-3 backdrop-blur-sm">
        <button class="btn btn-primary" :disabled="saveBusy">{{ saveBusy ? "Saving…" : "Save defaults" }}</button>
        <p v-if="saveMsg" role="status" class="text-small" :class="saveMsg.ok ? 'text-ok' : 'text-bad'">{{ saveMsg.text }}</p>
      </div>
    </form>
  </div>
</template>

import { ref } from "vue";
import { api, type AiProviderId, type TextModelSpeeds, type TextModelsReply } from "../api";

/** Model lists for the AI settings screens, fetched once per visit and shared by both panes. */
const ollama = ref<{ url: string; cloud: boolean; models: string[] | null } | null>(null);
const gateway = ref<TextModelsReply | null>(null);
const gatewayLoading = ref(false);
let loaded = false;
/** Read apart from the list, which it must not hold up. Null until it arrives, and when it can't be read. */
export const modelSpeeds = ref<TextModelSpeeds | null>(null);
export const modelSpeedsLoading = ref(false);

async function loadSpeeds() {
  modelSpeedsLoading.value = true;
  try {
    modelSpeeds.value = await api.textModelSpeeds();
  } catch {
    /* the list still works; it shows no speeds */
  } finally {
    modelSpeedsLoading.value = false;
  }
}

async function loadGateway() {
  gatewayLoading.value = true;
  if (!modelSpeedsLoading.value) void loadSpeeds();
  try {
    gateway.value = await api.textModels();
  } catch {
    gateway.value = null;
  } finally {
    gatewayLoading.value = false;
  }
}

export const loadOllama = () => void api.ollamaModels().then((r) => (ollama.value = r), () => null);

export function useAiModels() {
  if (!loaded) {
    loaded = true;
    loadOllama();
  }
  // Stars change as captions are rated, so each visit asks again and shows the last list meanwhile.
  if (!gatewayLoading.value) void loadGateway();
  return { ollama, gateway, gatewayLoading, loadGateway };
}

export const providerName: Record<AiProviderId, string> = { anthropic: "Claude", ollama: "Ollama", gateway: "Vercel AI Gateway" };

/** "6.5 s" under ten seconds, whole seconds from there. */
export const seconds = (ms: number) => `${ms < 9950 ? Number((ms / 1000).toFixed(1)) : Math.round(ms / 1000)} s`;

export const PRIVACY_NOTE = {
  trains: "The provider may keep and train on your text.",
  unclear: "The provider doesn't promise not to train on your text.",
} as const;

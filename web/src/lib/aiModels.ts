import { ref } from "vue";
import { api, type AiProviderId, type TextModelsReply } from "../api";

/** Model lists for the AI settings screens, fetched once per visit and shared by both panes. */
const ollama = ref<{ url: string; cloud: boolean; models: string[] | null } | null>(null);
const gateway = ref<TextModelsReply | null>(null);
const gatewayLoading = ref(false);
let loaded = false;

async function loadGateway() {
  gatewayLoading.value = true;
  try {
    gateway.value = await api.textModels();
  } catch {
    gateway.value = null;
  } finally {
    gatewayLoading.value = false;
  }
}

export function useAiModels() {
  if (!loaded) {
    loaded = true;
    void api.ollamaModels().then((r) => (ollama.value = r), () => null);
  }
  // Stars change as captions are rated, so each visit asks again and shows the last list meanwhile.
  if (!gatewayLoading.value) void loadGateway();
  return { ollama, gateway, gatewayLoading, loadGateway };
}

export const providerName: Record<AiProviderId, string> = { anthropic: "Claude", ollama: "Ollama", gateway: "Vercel AI Gateway" };

export const PRIVACY_NOTE = {
  trains: "The provider may keep and train on your text.",
  unclear: "The provider doesn't promise not to train on your text.",
} as const;

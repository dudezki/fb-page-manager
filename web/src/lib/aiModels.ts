import { ref } from "vue";
import { api, type AiProviderId } from "../api";

/** Model lists for the AI settings screens, fetched once per visit and shared by both panes. */
const ollama = ref<{ url: string; cloud: boolean; models: string[] | null } | null>(null);
const gateway = ref<string[] | null>(null);
let loaded: Promise<void> | null = null;

export function useAiModels() {
  loaded ??= Promise.all([
    api.ollamaModels().then((r) => (ollama.value = r), () => null),
    api.gatewayModels().then((r) => (gateway.value = r.models), () => null),
  ]).then(() => undefined);
  const modelsFor = (p: AiProviderId): string[] => (p === "ollama" ? (ollama.value?.models ?? []) : p === "gateway" ? (gateway.value ?? []) : []);
  return { ollama, gateway, modelsFor };
}

export const providerName: Record<AiProviderId, string> = { anthropic: "Claude", ollama: "Ollama", gateway: "Vercel AI Gateway" };

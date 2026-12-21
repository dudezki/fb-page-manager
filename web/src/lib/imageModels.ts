import { computed, ref, watch } from "vue";
import { api, type ImageModel } from "../api";

/**
 * Artwork models, as the owner set them in Settings → Artwork models. Loaded once per visit and shared
 * by every picker. Drafts made with a model that has since been removed keep a readable name.
 */
export type ImageModelId = string;

export interface ImageModelOption {
  id: ImageModelId;
  label: string;
  /** AI Gateway id, e.g. "meta/muse-image-2.0"; empty when unknown. */
  gateway: string;
  /** Gateway owner, e.g. "bfl", "google"; picks the logo. */
  provider: string;
  description: string;
  price: string;
  /** Can be given reference images (a character's set). */
  references: boolean;
}

/** Names for drafts whose model is no longer in the list (the seven models the app started with; FLUX 3.1 is retired). */
const LEGACY: Record<string, string> = {
  "flux-3.1": "FLUX 3.1",
  "gpt-image-2": "GPT Image 2",
  "nano-banana-2": "Nano Banana 2",
  "kling-4": "Kling 4.0",
  "muse-2": "Muse 2.0",
  "mai-image-2.7": "MAI Image 2.7",
  "minimax-h3": "MiniMax H3",
};

const list = ref<ImageModelOption[]>([]);
const workspaceDefault = ref<string>("");
const loaded = ref(false);
const loadError = ref<string | null>(null);
let loading: Promise<void> | null = null;

export const toOption = (m: ImageModel): ImageModelOption => ({
  id: m.id,
  label: m.label || m.name,
  gateway: m.gateway,
  provider: m.owner,
  description: m.description,
  price: m.price ?? "Price not listed",
  references: m.references,
});

function apply(r: { models: ImageModel[]; defaultId: string }) {
  list.value = r.models.filter((m) => m.available).map(toOption);
  workspaceDefault.value = r.defaultId;
  loaded.value = true;
  loadError.value = null;
}

/** Loads the list once; call again with force after Settings saves it. */
export function loadImageModels(force = false) {
  if (force) loading = null;
  loading ??= api.imageModels().then(apply, (e) => {
    loading = null;
    loadError.value = e instanceof Error ? e.message : String(e);
  });
  return loading;
}
export const setImageModels = apply;

export const IMAGE_MODELS = list;
export const modelById = (id: string): ImageModelOption | undefined =>
  list.value.find((m) => m.id === id) ??
  (LEGACY[id] || id.includes("/")
    ? { id, label: LEGACY[id] ?? id.split("/")[1]!, gateway: id.includes("/") ? id : "", provider: id.split("/")[0] ?? "", description: "", price: "", references: false }
    : undefined);

const PLACEHOLDER: ImageModelOption = { id: "", label: "Image model", gateway: "", provider: "", description: "", price: "", references: false };

/**
 * The model chosen for the next generation, starting on the workspace default. Making a model the
 * default saves it for the whole workspace (owner only), the same default Settings shows.
 */
export function useImageModelChoice() {
  void loadImageModels();
  const imageModel = ref<ImageModelId>(workspaceDefault.value);
  const defaultModel = computed<ImageModelId>({
    get: () => workspaceDefault.value,
    set: (id) => {
      const before = workspaceDefault.value;
      workspaceDefault.value = id; // optimistic; put back if the save fails
      api.setDefaultImageModel(id).then(apply, () => (workspaceDefault.value = before));
    },
  });
  // Once the list arrives (or changes), keep the choice on a model that's still offered.
  watch([list, workspaceDefault], () => {
    if (!list.value.some((m) => m.id === imageModel.value))
      imageModel.value = list.value.some((m) => m.id === workspaceDefault.value) ? workspaceDefault.value : (list.value[0]?.id ?? "");
  });
  const currentModel = computed(() => list.value.find((m) => m.id === imageModel.value) ?? PLACEHOLDER);
  const reset = () => {
    imageModel.value = list.value.some((m) => m.id === workspaceDefault.value) ? workspaceDefault.value : (list.value[0]?.id ?? imageModel.value);
  };
  return { imageModel, defaultModel, currentModel, reset, modelsLoaded: loaded, modelsError: loadError, hasModels: computed(() => list.value.length > 0) };
}

/** "$0.196", "1.5¢", or null when the cost isn't known. */
export function formatCost(usd: number | null): string | null {
  if (usd == null) return null;
  return usd < 0.1 ? `${(usd * 100).toFixed(usd < 0.01 ? 2 : 1)}¢` : `$${usd.toFixed(3)}`;
}

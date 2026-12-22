import { computed, onScopeDispose, ref, watch } from "vue";
import { ApiError } from "../api";
import { addPiece, keepEntry, listNames, setLayered, useWardrobe, type Added } from "../lib/wardrobe";
import { wardrobeApi, type CustomOutfit, type OutfitPick, type OutfitPiece } from "../lib/wardrobeApi";

export type OutfitMode = "preset" | "custom";
const EMPTY: CustomOutfit = { pieces: [], layered: false };

/**
 * The outfit being picked in the Photo setup drawer, before "Use these". A whole outfit and a custom one are kept side
 * by side, so looking at the other mode loses nothing; the mode on show wins when both hold something.
 */
export function useOutfitDraft() {
  const { items, outfits, attributes } = useWardrobe();
  const mode = ref<OutfitMode>("preset");
  const outfit = ref<string | null>(null);
  const colour = ref<string | null>(null);
  const presetOccasion = ref<string | null>(null);
  const custom = ref<CustomOutfit>(EMPTY);
  const customOccasion = ref<string | null>(null);
  /** The piece whose options are open. */
  const openPiece = ref<string | null>(null);

  function start(p: OutfitPick) {
    mode.value = p.outfitCustom ? "custom" : "preset";
    outfit.value = p.outfit;
    colour.value = p.outfitColour;
    presetOccasion.value = p.outfitCustom ? null : p.outfitOccasion;
    custom.value = p.outfitCustom ?? EMPTY;
    customOccasion.value = p.outfitCustom ? p.outfitOccasion : null;
    openPiece.value = null;
    notice.value = null;
  }

  /** Which of the two "Use these" takes. */
  const active = computed<OutfitMode | null>(() => {
    const has = { preset: !!outfit.value, custom: custom.value.pieces.length > 0 };
    const other = mode.value === "preset" ? "custom" : "preset";
    return has[mode.value] ? mode.value : has[other] ? other : null;
  });
  const pickOf = (m: OutfitMode | null): OutfitPick => {
    const saved = m === "preset" && !!outfits.value.get(outfit.value ?? "")?.custom;
    return {
      outfit: m === "preset" ? outfit.value : null,
      outfitColour: m === "preset" && !saved ? colour.value : null,
      outfitCustom: m === "custom" ? custom.value : null,
      outfitOccasion: m === "preset" ? presetOccasion.value : m === "custom" ? customOccasion.value : null,
    };
  };
  const result = computed(() => pickOf(active.value));

  // ---- Picking ----
  /** What the last pick replaced, with a way back. */
  const notice = ref<{ text: string; undo: CustomOutfit; layer: CustomOutfit | null } | null>(null);
  function take(a: Added, text: (names: string) => string) {
    const before = custom.value;
    custom.value = a.next;
    notice.value = a.replaced.length ? { text: text(listNames(a.replaced.map((i) => i.name))), undo: before, layer: a.layered } : null;
  }
  function togglePiece(id: string) {
    if (custom.value.pieces.some((p) => p.id === id)) return removePiece(id);
    const item = items.value.get(id);
    if (!item) return;
    take(addPiece(custom.value, item, items.value), (names) => `${item.name} replaces ${names}.`);
    openPiece.value = item.canChange.length ? id : null;
  }
  function removePiece(id: string) {
    custom.value = { ...custom.value, pieces: custom.value.pieces.filter((p) => p.id !== id) };
    if (openPiece.value === id) openPiece.value = null;
    notice.value = null;
  }
  function change(id: string, patch: Partial<OutfitPiece>) {
    custom.value = { ...custom.value, pieces: custom.value.pieces.map((p) => (p.id === id ? { ...p, ...patch } : p)) };
  }
  const layer = (on: boolean) => take(setLayered(custom.value, on, items.value), (names) => `${names} came off.`);
  function undo(to: CustomOutfit) {
    custom.value = to;
    notice.value = null;
    if (!to.pieces.some((p) => p.id === openPiece.value)) openPiece.value = null;
  }
  function pickOutfit(id: string) {
    outfit.value = outfit.value === id ? null : id;
    colour.value = null;
    const o = outfits.value.get(id);
    if (o?.custom) presetOccasion.value = outfit.value ? o.occasion : null;
  }
  /** Opens a saved outfit's pieces for changes. */
  function editSaved() {
    const o = outfits.value.get(outfit.value ?? "");
    if (!o?.custom) return;
    custom.value = { layered: o.custom.layered, pieces: o.custom.pieces.map((p) => ({ ...p })) };
    customOccasion.value = presetOccasion.value;
    notice.value = null;
    mode.value = "custom";
  }
  function clear() {
    if (mode.value === "custom") {
      custom.value = EMPTY;
      customOccasion.value = null;
      openPiece.value = null;
      notice.value = null;
    } else {
      outfit.value = colour.value = presetOccasion.value = null;
    }
  }

  // ---- The prompt, written by the server ----
  const preview = ref<{ line: string; keep: string } | null>(null);
  /** `retry`: the request failed; otherwise the server refused the outfit and says why. */
  const previewError = ref<{ text: string; retry: boolean } | null>(null);
  const previewing = ref(false);
  let run: AbortController | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const shown = computed(() => {
    const p = pickOf(mode.value);
    return p.outfit || p.outfitCustom?.pieces.length ? p : null;
  });
  async function loadPreview() {
    clearTimeout(timer);
    run?.abort();
    const pick = shown.value;
    previewError.value = null;
    if (!pick) {
      preview.value = null;
      previewing.value = false;
      return;
    }
    const mine = (run = new AbortController());
    previewing.value = true;
    try {
      const { text } = await wardrobeApi.preview(pick, mine.signal);
      if (!mine.signal.aborted) preview.value = text;
    } catch (e) {
      if (mine.signal.aborted) return;
      preview.value = null;
      const refused = e instanceof ApiError && e.status === 400;
      previewError.value = refused ? { text: e.message, retry: false } : { text: "Couldn't load the prompt preview.", retry: true };
    } finally {
      if (!mine.signal.aborted) previewing.value = false;
    }
  }
  /** On only while the outfit tab is open, so nothing is asked for in the background. */
  const watching = ref(false);
  watch([shown, watching], ([now], [before]) => {
    clearTimeout(timer);
    if (!watching.value) return void run?.abort();
    if (!now) return void loadPreview();
    if (!before) preview.value = null;
    previewing.value = true;
    timer = setTimeout(loadPreview, 200);
  });
  onScopeDispose(() => {
    clearTimeout(timer);
    run?.abort();
  });

  // ---- Save as preset ----
  const naming = ref(false);
  const name = ref("");
  const saving = ref(false);
  const saveError = ref<{ text: string; taken: boolean } | null>(null);
  watch(name, () => (saveError.value = null));
  function askName() {
    name.value = "";
    saveError.value = null;
    naming.value = true;
  }
  async function save(replace = false) {
    if (!name.value.trim() || saving.value) return;
    saving.value = true;
    saveError.value = null;
    try {
      const { outfit: saved } = await wardrobeApi.save({ name: name.value.trim(), custom: custom.value, occasion: customOccasion.value, replace });
      keepEntry("outfits", saved);
      naming.value = false;
      outfit.value = saved.id;
      colour.value = null;
      presetOccasion.value = saved.occasion;
      mode.value = "preset";
    } catch (e) {
      saveError.value = { text: e instanceof Error ? e.message : String(e), taken: e instanceof ApiError && e.status === 409 };
    } finally {
      saving.value = false;
    }
  }

  return {
    mode, outfit, colour, presetOccasion, custom, customOccasion, openPiece, start, active, result,
    notice, togglePiece, removePiece, change, layer, undo, pickOutfit, editSaved, clear,
    preview, previewError, previewing, loadPreview, watching,
    naming, name, saving, saveError, askName, save, items, outfits, attributes,
  };
}
export type OutfitDraft = ReturnType<typeof useOutfitDraft>;

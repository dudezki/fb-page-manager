import { defineStore } from "pinia";
import { computed, ref } from "vue";
import { api, type Batch, type Me, type Page } from "../api";

const PAGE_KEY = "pm.selectedPage"; // only a Page id, never a token

export const useAppStore = defineStore("app", () => {
  const me = ref<Me | null>(null);
  const pages = ref<Page[]>([]);
  const batches = ref<Batch[]>([]);
  const selectedPageId = ref<string | null>(localStorage.getItem(PAGE_KEY));
  const loadError = ref<string | null>(null);
  /** True once the first list of uploads has arrived (or failed), so "No uploads yet" never shows while loading. */
  const batchesLoaded = ref(false);

  const isOwner = computed(() => me.value?.user.role === "owner");
  const selectedPage = computed(() => pages.value.find((p) => p.id === selectedPageId.value) ?? pages.value[0] ?? null);
  /** Movies waiting for the owner: uploaded or edited, not yet posted. */
  const newBatches = computed(() => batches.value.filter((b) => b.status === "new"));

  function selectPage(id: string) {
    selectedPageId.value = id;
    localStorage.setItem(PAGE_KEY, id);
  }

  /** Loads the signed-in user. Returns false when nobody is signed in. */
  async function loadMe() {
    try {
      me.value = await api.me();
      return true;
    } catch {
      me.value = null;
      return false;
    }
  }

  async function refresh() {
    try {
      const [m, p, b] = await Promise.all([api.me(), api.pages(), api.batches()]);
      me.value = m;
      pages.value = p;
      batches.value = b;
      loadError.value = null;
    } catch (e) {
      loadError.value = e instanceof Error ? e.message : String(e);
    } finally {
      batchesLoaded.value = true;
    }
  }

  function upsertBatch(b: Batch) {
    const i = batches.value.findIndex((x) => x.id === b.id);
    if (i >= 0) batches.value[i] = b;
    else batches.value.unshift(b);
  }

  function removeBatch(id: string) {
    batches.value = batches.value.filter((b) => b.id !== id);
  }

  /** Clears everything tied to the account (on sign-out or a different user signing in). */
  function reset() {
    me.value = null;
    pages.value = [];
    batches.value = [];
    batchesLoaded.value = false;
    loadError.value = null;
  }

  return { me, pages, batches, batchesLoaded, selectedPage, newBatches, loadError, isOwner, selectPage, loadMe, refresh, upsertBatch, removeBatch, reset };
});

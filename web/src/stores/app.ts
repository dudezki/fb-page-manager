import { defineStore } from "pinia";
import { computed, ref } from "vue";
import type { Design } from "../lib/coverText";
import { spendApi, type SpendBudget } from "../lib/spendApi";
import { api, ApiError, type Batch, type ListedPage, type Me } from "../api";

const PAGE_KEY = "pm.selectedPage"; // only a Page id, never a token
/** "1" while this browser is likely signed in. Only picks what a reload draws first; the server decides access. */
const SIGNED_IN_KEY = "pm.signedIn";

export const useAppStore = defineStore("app", () => {
  const me = ref<Me | null>(null);
  const pages = ref<ListedPage[]>([]);
  const batches = ref<Batch[]>([]);
  const selectedPageId = ref<string | null>(localStorage.getItem(PAGE_KEY));
  const loadError = ref<string | null>(null);
  /** True once the first list of uploads has arrived (or failed), so "No uploads yet" never shows while loading. */
  const batchesLoaded = ref(false);

  /** The month's AI budget, for the warning on every screen. Null until read, and for contributors. */
  const aiBudget = ref<SpendBudget | null>(null);

  const isOwner = computed(() => me.value?.user.role === "owner");
  const selectedPage = computed(() => pages.value.find((p) => p.id === selectedPageId.value) ?? pages.value[0] ?? null);
  /** The current Page's uploads. Ones without a Page yet belong to no list, so they show in all of them. */
  const pageBatches = computed(() => batches.value.filter((b) => !b.pageId || !selectedPage.value || b.pageId === selectedPage.value.id));
  /** Movies on this Page waiting for the owner: uploaded or edited, not yet posted. */
  const newBatches = computed(() => pageBatches.value.filter((b) => b.status === "new"));

  function selectPage(id: string) {
    selectedPageId.value = id;
    localStorage.setItem(PAGE_KEY, id);
  }

  const wasSignedIn = () => localStorage.getItem(SIGNED_IN_KEY) === "1";

  /** Loads the signed-in user. Returns false when nobody is signed in. */
  async function loadMe() {
    try {
      me.value = await api.me();
      localStorage.setItem(SIGNED_IN_KEY, "1");
      return true;
    } catch (e) {
      me.value = null;
      // A dropped connection says nothing about the session, so only a refusal clears the hint.
      if (e instanceof ApiError && e.status === 401) localStorage.removeItem(SIGNED_IN_KEY);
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

  /** Quiet on failure: the last known state stays, and the server refuses paused requests either way. */
  async function refreshBudget() {
    if (!isOwner.value) return;
    const b = await spendApi.budget().catch(() => null);
    if (b && isOwner.value) aiBudget.value = b;
  }

  /** Keeps `design` as this person's starting text setup for the Page's thumbnails. */
  async function saveThumbnailDefault(pageId: string, design: Design) {
    await api.saveThumbnailDefault(pageId, design);
    if (me.value) me.value = { ...me.value, thumbnailDefaults: [{ pageId, design }, ...me.value.thumbnailDefaults.filter((d) => d.pageId !== pageId)] };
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
    localStorage.removeItem(SIGNED_IN_KEY);
    me.value = null;
    pages.value = [];
    batches.value = [];
    aiBudget.value = null;
    batchesLoaded.value = false;
    loadError.value = null;
  }

  return { me, pages, batches, batchesLoaded, selectedPage, pageBatches, newBatches, aiBudget, refreshBudget, saveThumbnailDefault, loadError, isOwner, selectPage, wasSignedIn, loadMe, refresh, upsertBatch, removeBatch, reset };
});

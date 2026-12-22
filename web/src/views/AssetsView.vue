<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { useRouter } from "vue-router";
import { aiImageUrl, api, type Character } from "../api";
import AssetGenerator from "../components/AssetGenerator.vue";
import Drawer from "../components/Drawer.vue";
import Icon from "../components/Icon.vue";
import { bytes, usd, when } from "../format";
import { assetsApi, type Asset, type AssetFilter, type AssetList } from "../lib/assetsApi";
import { formatCost, modelById } from "../lib/imageModels";
import { useAppStore } from "../stores/app";

/**
 * Every image stored for the selected Page: photos made for posts, character images and uploads.
 * Pick one to see where it came from and re-use it: start a post with it, or add it to a character's reference set.
 */
const store = useAppStore();
const router = useRouter();
const page = computed(() => store.selectedPage);

const FILTERS: { key: AssetFilter; label: string }[] = [
  { key: "all", label: "All" },
  { key: "post", label: "Post photos" },
  { key: "generated", label: "Generated" },
  { key: "character", label: "Character" },
  { key: "upload", label: "Uploads" },
  { key: "used", label: "Used in posts" },
];
const filter = ref<AssetFilter>("all");
const search = ref("");
const data = ref<AssetList | null>(null);
const loading = ref(false);
const error = ref<string | null>(null);
const selectedId = ref<string | null>(null);
const selected = computed(() => data.value?.assets.find((a) => a.id === selectedId.value) ?? null);
const characters = ref<Character[]>([]);

let ctl: AbortController | null = null;
async function load(append = false) {
  const p = page.value;
  if (!p) return;
  ctl?.abort();
  ctl = new AbortController();
  loading.value = true;
  error.value = null;
  try {
    const before = append ? data.value?.assets.at(-1)?.createdAt : undefined;
    const r = await assetsApi.list(p.id, { filter: filter.value, q: search.value.trim() || undefined, before }, ctl.signal);
    data.value = append && data.value ? { ...r, assets: [...data.value.assets, ...r.assets] } : r;
    if (!append && !r.assets.some((a) => a.id === selectedId.value)) selectedId.value = r.assets[0]?.id ?? null;
  } catch (e) {
    if (!ctl.signal.aborted) error.value = e instanceof Error ? e.message : String(e);
  } finally {
    loading.value = false;
  }
}
watch(
  () => page.value?.id,
  async (id) => {
    data.value = null;
    selectedId.value = null;
    characters.value = [];
    if (!id) return;
    void load();
    characters.value = (await api.characters(id).catch(() => ({ characters: [] }))).characters;
  },
  { immediate: true },
);
watch(filter, () => load());
let searchTimer: ReturnType<typeof setTimeout> | undefined;
watch(search, () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => load(), 300);
});
onBeforeUnmount(() => {
  clearTimeout(searchTimer);
  ctl?.abort();
});

/** The tile's one line: what the image is, or where it went. */
const label = (a: Asset) =>
  a.usedIn
    ? `In post · ${new Date(a.usedIn.postedAt).toLocaleDateString(undefined, { month: "short", day: "numeric" })}`
    : a.source === "upload"
      ? "Uploaded"
      : a.purpose === "character"
        ? (a.characterName ?? "Character")
        : a.generated
          ? "Generated"
          : "Post photo";
const details = (a: Asset) =>
  [
    a.source === "upload" ? "Uploaded" : (modelById(a.model ?? "")?.label ?? a.model),
    a.refsUsed ? `${a.refsUsed} refs` : "",
    a.aspect ?? "",
    formatCost(a.costUsd) ?? "",
    when(a.createdAt),
  ]
    .filter(Boolean)
    .join(" · ");
const ASPECT: Record<string, string> = { "16:9": "aspect-video", "9:16": "aspect-[9/16]", "1:1": "aspect-square", "4:5": "aspect-[4/5]" };

// ---- Actions ------------------------------------------------------------------------------
const busy = ref<string | null>(null);
async function act(name: string, fn: () => Promise<void>) {
  if (busy.value) return;
  busy.value = name;
  error.value = null;
  try {
    await fn();
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    busy.value = null;
  }
}
const useInPost = (a: Asset) =>
  act("post", async () => {
    const { post } = await assetsApi.newPost(page.value!.id, a.id);
    await router.push({ name: "post", params: { id: post.id } });
  });
const addToSet = (a: Asset, c: Character) =>
  act(`set:${c.id}`, async () => {
    const { character } = await assetsApi.addToSet(page.value!.id, a.id, c.id);
    characters.value = characters.value.map((x) => (x.id === c.id ? character : x));
    await load();
  });
const remove = (a: Asset) =>
  act("delete", async () => {
    if (!confirm("Delete this image? It can't be brought back.")) return;
    await assetsApi.remove(page.value!.id, a.id);
    const list = data.value!.assets;
    const i = list.findIndex((x) => x.id === a.id);
    selectedId.value = list[i + 1]?.id ?? list[i - 1]?.id ?? null;
    await load();
  });

// ---- Generate asset (Figma 31): New Post's generator in a drawer; Upload is its second tab ----
const generatorOpen = ref(false);
const generatorBusy = ref(false);
async function onSaved(id: string) {
  await load();
  if (data.value?.assets.some((a) => a.id === id)) selectedId.value = id;
}

/** Keyboard: arrows move the selection through the grid in reading order. */
function onKey(e: KeyboardEvent, a: Asset) {
  const list = data.value?.assets ?? [];
  const i = list.findIndex((x) => x.id === a.id);
  const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
  if (!step) return;
  const next = list[i + step];
  if (!next) return;
  e.preventDefault();
  selectedId.value = next.id;
  (document.getElementById(`asset-${next.id}`) as HTMLElement | null)?.focus();
}
</script>

<template>
  <header class="mb-4 flex flex-wrap items-end gap-3 md:mb-5">
    <h1 class="flex-1 text-page font-semibold">Assets</h1>
    <button class="btn btn-primary" :disabled="!page" @click="generatorOpen = true"><Icon name="sparkles" /> Generate asset</button>
  </header>

  <p v-if="!page" class="text-small text-fg-3">Connect a Page in Settings first.</p>
  <p v-if="error" role="alert" class="mb-4 rounded-md bg-bad-soft px-3 py-2 text-small text-bad">{{ error }}</p>

  <template v-if="page">
    <div class="mb-4 flex flex-wrap items-center gap-2">
      <div role="radiogroup" aria-label="Show" class="flex flex-wrap gap-2">
        <button
          v-for="f in FILTERS"
          :key="f.key"
          role="radio"
          :aria-checked="filter === f.key"
          class="flex h-8 items-center gap-1.5 rounded-full border px-3 text-small max-md:h-11"
          :class="filter === f.key ? 'border-accent bg-accent-soft text-fg' : 'border-line text-fg-2 hover:text-fg'"
          @click="filter = f.key"
        >
          {{ f.label }} <span v-if="data" class="tnum text-cap text-fg-3">{{ data.counts[f.key] }}</span>
        </button>
      </div>
      <label class="relative ml-auto flex items-center max-md:w-full">
        <span class="sr-only">Search prompts</span>
        <Icon name="search" :size="16" class="pointer-events-none absolute left-2.5 text-fg-3" />
        <input v-model="search" type="search" placeholder="Search prompts" class="field h-8 w-60 pl-8 max-md:h-11 max-md:w-full max-md:text-[16px]" />
      </label>
    </div>

    <div class="grid gap-8 lg:grid-cols-[minmax(0,1fr)_300px]">
      <div class="min-w-0">
        <ul v-if="!data" class="grid grid-cols-[repeat(auto-fill,minmax(140px,1fr))] gap-3" aria-hidden="true">
          <li v-for="i in 12" :key="i" class="bone aspect-[4/5] rounded-md" />
        </ul>
        <template v-else-if="data.assets.length">
          <ul class="grid grid-cols-[repeat(auto-fill,minmax(140px,1fr))] gap-x-3 gap-y-4" aria-label="Images">
            <li v-for="a in data.assets" :key="a.id" class="min-w-0">
              <button
                :id="`asset-${a.id}`"
                type="button"
                class="block w-full overflow-hidden rounded-md bg-raised outline-offset-2"
                :class="[ASPECT[a.aspect ?? ''] ?? 'aspect-[4/5]', a.id === selectedId ? 'ring-2 ring-accent' : 'hover:opacity-90']"
                :aria-pressed="a.id === selectedId"
                :aria-label="`${label(a)}: ${a.prompt || 'no description'}`"
                @click="selectedId = a.id"
                @keydown="onKey($event, a)"
              >
                <img :src="aiImageUrl(a.id)" alt="" loading="lazy" class="size-full object-cover" />
              </button>
              <p class="mt-1.5 truncate text-cap" :class="a.source === 'upload' ? 'text-fg-3' : 'text-fg-2'">{{ label(a) }}</p>
            </li>
          </ul>
          <button v-if="data.more" class="btn btn-ghost mt-4" :disabled="loading" @click="load(true)">{{ loading ? "Loading…" : "More…" }}</button>
        </template>
        <p v-else class="py-6 text-small text-fg-3">
          {{ search.trim() ? `No images match “${search.trim()}”.` : filter === "all" ? "No images yet. Generate one, or make one in Posts or Characters." : "No images here." }}
        </p>
      </div>

      <!-- The selected image: where it came from and what you can do with it. -->
      <aside v-if="selected" class="flex flex-col gap-3.5 lg:sticky lg:top-6 lg:self-start" aria-label="Selected image">
        <img :src="aiImageUrl(selected.id)" alt="" class="w-full rounded-lg bg-raised object-contain" />
        <p v-if="selected.prompt" class="text-small">{{ selected.prompt }}</p>
        <p class="text-cap text-fg-3">{{ details(selected) }}</p>
        <a
          v-if="selected.usedIn"
          :href="selected.usedIn.permalink ?? undefined"
          target="_blank"
          rel="noopener"
          class="flex items-center gap-1.5 text-cap font-medium text-fg-2 hover:text-fg"
        >
          <Icon name="link" :size="14" />
          <span class="truncate">Used in “{{ selected.usedIn.caption.split("\n")[0] || "a post" }}” · {{ when(selected.usedIn.postedAt) }}</span>
        </a>
        <RouterLink v-else-if="selected.draftId" :to="{ name: 'post', params: { id: selected.draftId } }" class="text-cap font-medium text-fg-2 hover:text-fg">
          In a draft · open it
        </RouterLink>
        <div class="flex flex-wrap gap-2">
          <button class="btn btn-secondary" :disabled="!!busy" @click="useInPost(selected)">{{ busy === "post" ? "Starting…" : "Use in new post" }}</button>
          <a class="btn btn-ghost" :href="aiImageUrl(selected.id)" :download="`asset-${selected.id.slice(0, 8)}.jpg`"><Icon name="download" /> Download</a>
        </div>
        <div class="flex flex-wrap gap-2">
          <button
            v-for="c in characters.filter((c) => !(selected!.characterId === c.id && selected!.inSet))"
            :key="c.id"
            class="btn btn-ghost"
            :disabled="!!busy || c.setIds.length >= 8"
            :title="c.setIds.length >= 8 ? `${c.name}'s set is full (8)` : undefined"
            @click="addToSet(selected, c)"
          >
            <Icon name="user" /> {{ busy === `set:${c.id}` ? "Adding…" : `Add to ${c.name}'s set` }}
          </button>
          <button v-if="!selected.usedIn" class="btn btn-ghost hover:text-bad" :disabled="!!busy" @click="remove(selected)"><Icon name="x" /> Delete</button>
        </div>
        <p v-if="selected.usedIn" class="text-cap text-fg-3">Images used in a post can't be deleted here.</p>
      </aside>
    </div>

    <footer v-if="data" class="sticky bottom-0 -mx-4 mt-8 flex flex-wrap gap-x-4 border-t border-line bg-sidebar px-4 py-2.5 text-cap md:-mx-6 md:px-6 lg:-mx-8 lg:px-8">
      <span class="flex-1 text-fg-2">{{ data.counts.all }} image{{ data.counts.all === 1 ? "" : "s" }} on {{ page.name }} · {{ bytes(data.bytes) }}</span>
      <span class="text-fg-3">AI images this month: {{ data.thisMonth.images }} · {{ usd(data.thisMonth.costUsd) }}</span>
    </footer>
  </template>

  <Drawer :open="generatorOpen" title="Generate asset" :locked="generatorBusy" @close="generatorOpen = false">
    <AssetGenerator
      v-if="generatorOpen && page"
      :page-id="page.id"
      :characters="characters"
      @saved="onSaved"
      @busy="generatorBusy = $event"
    />
  </Drawer>
</template>

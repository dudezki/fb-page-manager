<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { aiImageUrl, api, MAX_PHOTOS, type Character } from "../api";
import AssetGenerator from "../components/AssetGenerator.vue";
import CharactersPane from "../components/assets/CharactersPane.vue";
import Drawer from "../components/Drawer.vue";
import Icon from "../components/Icon.vue";
import StatusBar from "../components/StatusBar.vue";
import IconButton from "../components/IconButton.vue";
import { bytes, usd, when } from "../format";
import { assetsApi, type Asset, type AssetFilter, type AssetList, type ReuseStart } from "../lib/assetsApi";
import { formatCost, modelById } from "../lib/imageModels";
import { useAppStore } from "../stores/app";
import EmptyState from "../components/EmptyState.vue";
import NoPage from "../components/NoPage.vue";

/**
 * Every image stored for the selected Page: photos made for posts, character images and uploads.
 * Pick one to see where it came from and re-use it: start a post with it, or add it to a character's reference set.
 *
 * Two tabs, each with its own address: Images (`assets`) and Characters (`characters`, see CharactersPane).
 * The Page's characters are loaded for both (Images offers them, the tab counts them); images only for Images.
 */
const store = useAppStore();
const route = useRoute();
const router = useRouter();
const page = computed(() => store.selectedPage);
const tab = computed<"images" | "characters">(() => (route.name === "characters" ? "characters" : "images"));
const pane = ref<InstanceType<typeof CharactersPane> | null>(null);

const FILTERS: { key: AssetFilter; label: string }[] = [
  { key: "all", label: "All" },
  { key: "post", label: "Post photos" },
  { key: "generated", label: "Generated" },
  { key: "character", label: "Character" },
  { key: "upload", label: "Uploads" },
  { key: "used", label: "Used in posts" },
];
const TABS = [
  { key: "images", label: "Images", to: "assets" },
  { key: "characters", label: "Characters", to: "characters" },
] as const;
const filter = ref<AssetFilter>("all");
const search = ref("");
const data = ref<AssetList | null>(null);
const loading = ref(false);
const error = ref<string | null>(null);
const selectedId = ref<string | null>(null);
const selected = computed(() => data.value?.assets.find((a) => a.id === selectedId.value) ?? null);
const characters = ref<Character[]>([]);
const charactersLoaded = ref(false);
// Declared here because the watchers below run at once and reset them.
const selecting = ref(false);
const picks = ref<string[]>([]);
const note = ref<string | null>(null);
const generatorOpen = ref(false);
const generatorBusy = ref(false);
const reusing = ref<ReuseStart | null>(null);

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
    charactersLoaded.value = false;
    if (!id) return;
    try {
      const r = await api.characters(id);
      if (page.value?.id === id) characters.value = r.characters;
    } catch (e) {
      // Images works without them; the Characters tab has nothing else to show.
      if (page.value?.id === id && tab.value === "characters") error.value = e instanceof Error ? e.message : String(e);
    } finally {
      if (page.value?.id === id) charactersLoaded.value = true;
    }
  },
  { immediate: true },
);
// Images load when their tab is showing, and again on coming back: Characters may have made or deleted some.
watch(
  [() => page.value?.id, tab],
  () => {
    stopSelecting();
    generatorOpen.value = false;
    error.value = null;
    if (tab.value === "images") void load();
    else ctl?.abort();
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
/** Only photos made by AI for posts have a setup; character images are made another way. */
const reusable = (a: Asset) => a.source === "ai" && a.purpose === "post";
const reuse = (a: Asset) =>
  act("reuse", async () => {
    const pageId = page.value!.id;
    const r = await assetsApi.setup(pageId, a.id);
    if (page.value?.id !== pageId) return;
    reusing.value = { ...r, original: a };
    generatorOpen.value = true;
  });
function openGenerator() {
  reusing.value = null;
  generatorOpen.value = true;
}
const addToSet = (a: Asset, c: Character) =>
  act(`set:${c.id}`, async () => {
    const { character } = await assetsApi.addToSet(page.value!.id, a.id, c.id);
    characters.value = characters.value.map((x) => (x.id === c.id ? character : x));
    await load();
  });
const remove = (a: Asset) =>
  act("delete", async () => {
    if (!confirm(a.draftId ? "Delete this image? The draft using it keeps its own copy, which then shows here." : "Delete this image? It can't be brought back.")) return;
    await assetsApi.remove(page.value!.id, a.id);
    const list = data.value!.assets;
    const i = list.findIndex((x) => x.id === a.id);
    selectedId.value = list[i + 1]?.id ?? list[i - 1]?.id ?? null;
    await load();
  });

// Characters this image can join (not one whose set already holds it).
const setTargets = computed(() => (selected.value ? characters.value.filter((c) => !(selected.value!.characterId === c.id && selected.value!.inSet)) : []));
const setMenu = ref(false);
watch(selectedId, () => (setMenu.value = false));
function onMenuBlur(e: FocusEvent) {
  if (!(e.currentTarget as HTMLElement).contains(e.relatedTarget as Node | null)) setMenu.value = false;
}
const useInMotion = (a: Asset) => router.push({ name: "new-batch", query: { tab: "motion", asset: a.id } });

// ---- Select several for one post (Figma 34) ------------------------------------------------
// Numbers show the order the photos will have. Shift-click picks a range; a long press starts selecting on phones.
function startSelecting(first?: Asset) {
  selecting.value = true;
  picks.value = first ? [first.id] : [];
  note.value = null;
}
function stopSelecting() {
  selecting.value = false;
  picks.value = [];
  note.value = null;
}
let anchor: string | null = null;
function togglePick(a: Asset, e?: MouseEvent) {
  note.value = null;
  const list = data.value?.assets ?? [];
  if (e?.shiftKey && anchor) {
    const i = list.findIndex((x) => x.id === anchor);
    const j = list.findIndex((x) => x.id === a.id);
    const range = list.slice(Math.min(i, j), Math.max(i, j) + 1).map((x) => x.id);
    const add = range.filter((id) => !picks.value.includes(id));
    const room = MAX_PHOTOS - picks.value.length;
    picks.value = [...picks.value, ...add.slice(0, room)];
    if (add.length > room) note.value = `A post holds up to ${MAX_PHOTOS} photos.`;
    return;
  }
  anchor = a.id;
  if (picks.value.includes(a.id)) picks.value = picks.value.filter((id) => id !== a.id);
  else if (picks.value.length >= MAX_PHOTOS) note.value = `A post holds up to ${MAX_PHOTOS} photos.`;
  else picks.value = [...picks.value, a.id];
}
function onTile(a: Asset, e: MouseEvent) {
  if (pressed) return void (pressed = false); // the long press already picked it
  if (selecting.value) togglePick(a, e);
  else selectedId.value = a.id;
}
// Long press (touch only) enters select mode with that image picked.
let pressTimer: ReturnType<typeof setTimeout> | undefined;
let pressed = false;
function onPressStart(e: PointerEvent, a: Asset) {
  if (e.pointerType !== "touch" || selecting.value) return;
  pressTimer = setTimeout(() => {
    pressed = true;
    startSelecting(a);
    navigator.vibrate?.(10);
  }, 500);
}
const onPressEnd = () => clearTimeout(pressTimer);
function onEsc(e: KeyboardEvent) {
  if (e.key === "Escape" && selecting.value) stopSelecting();
}
window.addEventListener("keydown", onEsc);
onBeforeUnmount(() => window.removeEventListener("keydown", onEsc));
const useSelected = () =>
  act("post", async () => {
    const { post } = await assetsApi.newPostFrom(page.value!.id, picks.value);
    await router.push({ name: "post", params: { id: post.id } });
  });

// ---- Generate asset (Figma 31): New Post's generator in a drawer; Upload is its second tab ----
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
/** The Page has no images at all, as against none for this filter or search. */
const noImages = computed(() => !!data.value && !data.value.counts.all && !search.value.trim() && filter.value === "all");
</script>

<template>
  <header class="mb-4 flex flex-wrap items-end gap-3 md:mb-5">
    <h1 class="flex-1 text-page font-semibold">Assets</h1>
    <button v-if="tab === 'characters'" class="btn btn-primary" :disabled="!pane || pane.isNew" @click="pane?.startNew()"><Icon name="user" /> New character</button>
    <template v-else>
      <button v-if="page && !noImages" class="btn btn-ghost" :aria-pressed="selecting" @click="selecting ? stopSelecting() : startSelecting()">
        {{ selecting ? "Done selecting" : "Select" }}
      </button>
      <button class="btn btn-primary" :disabled="!page" @click="openGenerator"><Icon name="sparkles" /> Generate asset</button>
    </template>
  </header>

  <!-- Links, not buttons: each tab has its own address. RouterLink marks the current one (aria-current="page"). -->
  <nav aria-label="Assets" class="mb-4 flex gap-1 border-b border-line">
    <RouterLink
      v-for="t in TABS"
      :key="t.key"
      :to="{ name: t.to }"
      class="-mb-px flex h-9 items-center gap-1.5 border-b-2 px-3 text-small max-md:h-11"
      :class="tab === t.key ? 'border-accent font-medium text-fg' : 'border-transparent text-fg-2 hover:text-fg'"
    >
      {{ t.label }}
      <span v-if="t.key === 'images' ? data : page && charactersLoaded" class="tnum text-cap text-fg-3">{{ t.key === "images" ? data?.counts.all : characters.length }}</span>
    </RouterLink>
  </nav>

  <NoPage v-if="!page" />
  <p v-if="error" role="alert" class="notice notice-bad mb-4">{{ error }}</p>

  <template v-if="page && tab === 'characters'">
    <CharactersPane v-if="charactersLoaded" ref="pane" :key="page.id" v-model:characters="characters" :page="page" />
    <!-- The list's rows while the characters load, so the pane does not open on an empty form and then change. -->
    <div v-else class="grid gap-8 md:grid-cols-[220px_minmax(0,1fr)]" aria-hidden="true">
      <div class="flex flex-col gap-0.5"><span v-for="i in 3" :key="i" class="bone h-10 rounded-md" /></div>
    </div>
  </template>

  <template v-else-if="page">
    <!-- Nothing to filter or search while the Page has no images. -->
    <div v-if="!noImages" class="mb-4 flex flex-wrap items-center gap-2">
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

    <div class="grid gap-8" :class="{ 'lg:grid-cols-[minmax(0,1fr)_300px]': !data || data.assets.length }">
      <div class="min-w-0">
        <ul v-if="!data" class="grid grid-cols-[repeat(auto-fill,minmax(140px,1fr))] gap-3" aria-hidden="true">
          <li v-for="i in 12" :key="i" class="bone aspect-[4/5] rounded-md" />
        </ul>
        <template v-else-if="data.assets.length">
          <ul class="grid grid-cols-[repeat(auto-fill,minmax(140px,1fr))] gap-x-3 gap-y-4" aria-label="Images">
            <li v-for="a in data.assets" :key="a.id" class="relative min-w-0">
              <button
                :id="`asset-${a.id}`"
                type="button"
                class="block w-full touch-manipulation overflow-hidden rounded-md bg-raised outline-offset-2 select-none [-webkit-touch-callout:none]"
                :class="[
                  ASPECT[a.aspect ?? ''] ?? 'aspect-[4/5]',
                  (selecting ? picks.includes(a.id) : a.id === selectedId) ? 'ring-2 ring-accent' : 'hover:opacity-90',
                ]"
                :aria-pressed="selecting ? picks.includes(a.id) : a.id === selectedId"
                :aria-label="
                  selecting && picks.includes(a.id)
                    ? `Photo ${picks.indexOf(a.id) + 1} of ${picks.length}: ${label(a)}`
                    : `${label(a)}: ${a.prompt || 'no description'}`
                "
                @click="onTile(a, $event)"
                @keydown="onKey($event, a)"
                @pointerdown="onPressStart($event, a)"
                @pointerup="onPressEnd"
                @pointerleave="onPressEnd"
                @pointercancel="onPressEnd"
                @contextmenu="selecting || pressed ? $event.preventDefault() : undefined"
              >
                <img :src="aiImageUrl(a.id)" alt="" loading="lazy" draggable="false" class="size-full object-cover" />
              </button>
              <span
                v-if="selecting"
                class="pointer-events-none absolute top-2 right-2 grid size-6 place-items-center rounded-full text-cap font-semibold tnum"
                :class="picks.includes(a.id) ? 'bg-accent text-accent-on' : 'border-2 border-white/85 bg-black/25'"
                aria-hidden="true"
              >
                {{ picks.includes(a.id) ? picks.indexOf(a.id) + 1 : "" }}
              </span>
              <p class="mt-1.5 truncate text-cap" :class="a.source === 'upload' ? 'text-fg-3' : 'text-fg-2'">{{ label(a) }}</p>
            </li>
          </ul>
          <button v-if="data.more" class="btn btn-ghost mt-4" :disabled="loading" @click="load(true)">{{ loading ? "Loading…" : "More…" }}</button>
        </template>
        <EmptyState v-else-if="noImages" graphic="images" title="No images yet" text="Images made here, in posts or in Characters are kept here.">
          <button type="button" class="btn btn-secondary max-md:h-11" @click="openGenerator">Generate asset</button>
        </EmptyState>
        <EmptyState v-else graphic="no-match" :title="search.trim() ? `No images match “${search.trim()}”` : 'No images here'">
          <button type="button" class="btn btn-secondary max-md:h-11" @click="((search = ''), (filter = 'all'))">{{ search.trim() ? "Clear search" : "Show all" }}</button>
        </EmptyState>
      </div>

      <!-- The selected image: where it came from and what you can do with it. -->
      <aside v-if="selected && !selecting" class="flex flex-col gap-3.5 lg:sticky lg:top-6 lg:self-start" aria-label="Selected image">
        <!-- Actions on top, icons with tooltips (one group; Delete stands apart). -->
        <div class="flex items-center gap-2">
          <div role="toolbar" aria-label="Image actions" class="flex divide-x divide-line rounded-md border border-line max-md:flex-1 max-md:[&_.size-10]:size-[44px]">
            <button
              v-if="reusable(selected)"
              type="button"
              class="flex h-10 items-center justify-center gap-2 rounded-l-[5px] bg-hover px-3 text-small font-medium text-fg hover:bg-line-strong disabled:opacity-50 max-md:h-[44px] max-md:flex-1"
              :disabled="!!busy"
              @click="reuse(selected)"
            >
              <Icon :name="busy === 'reuse' ? 'refresh' : 'reuse'" :class="{ 'animate-spin motion-reduce:animate-none': busy === 'reuse' }" /> Reuse
            </button>
            <IconButton label="Use in new post" :disabled="!!busy" @click="useInPost(selected)">
              <Icon :name="busy === 'post' ? 'refresh' : 'square-plus'" :class="{ 'animate-spin motion-reduce:animate-none': busy === 'post' }" />
            </IconButton>
            <IconButton v-if="store.isOwner" label="Use in Motion" :disabled="!!busy" @click="useInMotion(selected)">
              <Icon name="film" />
            </IconButton>
            <div v-if="setTargets.length" class="relative" @focusout="onMenuBlur" @keydown.esc="setMenu = false">
              <IconButton
                v-if="setTargets.length === 1"
                :label="setTargets[0]!.setIds.length >= 8 ? `${setTargets[0]!.name}'s set is full (8)` : `Add to ${setTargets[0]!.name}'s set`"
                :disabled="!!busy || setTargets[0]!.setIds.length >= 8"
                @click="addToSet(selected, setTargets[0]!)"
              >
                <Icon :name="busy?.startsWith('set:') ? 'refresh' : 'user'" :class="{ 'animate-spin motion-reduce:animate-none': busy?.startsWith('set:') }" />
              </IconButton>
              <template v-else>
                <IconButton label="Add to a character's set" :disabled="!!busy" :pressed="setMenu" @click="setMenu = !setMenu">
                  <Icon :name="busy?.startsWith('set:') ? 'refresh' : 'user'" :class="{ 'animate-spin motion-reduce:animate-none': busy?.startsWith('set:') }" />
                </IconButton>
                <ul v-if="setMenu" class="absolute top-full left-0 z-30 mt-1.5 min-w-48 rounded-md bg-raised py-1 shadow-lg ring-1 ring-line-strong" aria-label="Add to a character's set">
                  <li v-for="c in setTargets" :key="c.id">
                    <button
                      type="button"
                      class="flex w-full items-center justify-between gap-3 px-3 py-2 text-left text-small hover:bg-hover disabled:opacity-40"
                      :disabled="c.setIds.length >= 8"
                      @click="((setMenu = false), addToSet(selected, c))"
                    >
                      {{ c.name }} <span class="tnum text-cap text-fg-3">{{ c.setIds.length >= 8 ? "Full" : `${c.setIds.length}/8` }}</span>
                    </button>
                  </li>
                </ul>
              </template>
            </div>
            <a
              class="group/tip relative grid size-10 place-items-center text-fg-2 hover:bg-hover hover:text-fg"
              :href="aiImageUrl(selected.id)"
              :download="`asset-${selected.id.slice(0, 8)}.jpg`"
              aria-label="Download"
            >
              <Icon name="download" />
              <span
                class="pointer-events-none absolute top-full left-1/2 z-30 mt-1.5 -translate-x-1/2 rounded-md bg-raised px-2 py-1 text-cap whitespace-nowrap text-fg opacity-0 shadow-lg ring-1 ring-line-strong transition-opacity duration-150 group-hover/tip:opacity-100 group-focus-visible/tip:opacity-100 motion-reduce:transition-none"
                aria-hidden="true"
                >Download</span
              >
            </a>
          </div>
          <span class="ml-auto rounded-md border border-line max-md:[&_.size-10]:size-[44px]">
            <IconButton
              :label="selected.usedIn ? 'In a post on Facebook, so it stays' : 'Delete'"
              :disabled="!!busy || !!selected.usedIn"
              danger
              align="end"
              @click="remove(selected)"
            >
              <Icon name="trash" />
            </IconButton>
          </span>
        </div>

        <img :src="aiImageUrl(selected.id)" alt="" class="w-full rounded-lg bg-raised object-contain" />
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
        <RouterLink v-else-if="selected.scheduledId" :to="{ name: 'post', params: { id: selected.scheduledId } }" class="text-cap font-medium text-fg-2 hover:text-fg">
          In a scheduled post · open it
        </RouterLink>
        <RouterLink v-else-if="selected.draftId" :to="{ name: 'post', params: { id: selected.draftId } }" class="text-cap font-medium text-fg-2 hover:text-fg">
          In a draft · open it
        </RouterLink>
        <p v-if="selected.prompt" class="text-small text-fg-2">{{ selected.prompt }}</p>
      </aside>
    </div>

    <StatusBar v-if="data && selecting">
      <span class="flex-1 text-small text-fg-2" role="status">
        <template v-if="note"><span class="text-warn">{{ note }}</span></template>
        <template v-else-if="picks.length"><span class="tnum">{{ picks.length }}</span> selected · up to {{ MAX_PHOTOS }} in one post</template>
        <template v-else>Pick the photos in the order you want them.</template>
      </span>
      <button v-if="picks.length" class="btn btn-ghost" @click="((picks = []), (note = null))">Clear</button>
      <button class="btn btn-primary max-md:flex-1" :disabled="!picks.length || !!busy" @click="useSelected">
        {{ busy === "post" ? "Starting…" : picks.length > 1 ? `Use ${picks.length} in new post` : "Use in new post" }}
      </button>
    </StatusBar>
    <StatusBar v-else-if="data">
      <span class="flex-1 text-fg-2">{{ data.counts.all }} image{{ data.counts.all === 1 ? "" : "s" }} on {{ page.name }} · {{ bytes(data.bytes) }}</span>
      <span>AI images this month: {{ data.thisMonth.images }} · {{ usd(data.thisMonth.costUsd) }}</span>
    </StatusBar>
  </template>

  <Drawer :open="generatorOpen" title="Generate asset" wide :locked="generatorBusy" @close="generatorOpen = false">
    <AssetGenerator
      v-if="generatorOpen && page"
      :page-id="page.id"
      :characters="characters"
      :reuse="reusing"
      @saved="onSaved"
      @busy="generatorBusy = $event"
      @post="(id) => ((generatorOpen = false), useInPost({ id } as Asset))"
      @motion="(id) => ((generatorOpen = false), useInMotion({ id } as Asset))"
    />
  </Drawer>
</template>

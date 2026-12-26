<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from "vue";
import { aiImageUrl } from "../../api";
import { assetsApi, type Asset } from "../../lib/assetsApi";
import Drawer from "../Drawer.vue";
import Icon from "../Icon.vue";

/** Picks one photo from the Page's Assets, for a reply (Figma 45) or as an artwork's reference photo (Figma 87). */
const props = withDefaults(defineProps<{ open: boolean; pageId: string; note: string; title?: string; action?: string }>(), { title: "Attach a photo", action: "Attach" });
const emit = defineEmits<{ close: []; pick: [string] }>();

const assets = ref<Asset[] | null>(null);
const more = ref(false);
const error = ref<string | null>(null);
const q = ref("");
const picked = ref<string | null>(null);
const loadingMore = ref(false);
let ctl: AbortController | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;

async function load(before?: string) {
  ctl?.abort();
  const mine = (ctl = new AbortController());
  error.value = null;
  loadingMore.value = !!before;
  if (!before) assets.value = null;
  try {
    const r = await assetsApi.list(props.pageId, { filter: "all", q: q.value.trim() || undefined, before }, mine.signal);
    if (ctl !== mine) return;
    assets.value = before ? [...(assets.value ?? []), ...r.assets] : r.assets;
    more.value = r.more;
  } catch (e) {
    if (ctl === mine && !mine.signal.aborted) error.value = e instanceof Error ? e.message : String(e);
  } finally {
    if (ctl === mine) loadingMore.value = false;
  }
}
function search() {
  clearTimeout(timer);
  timer = setTimeout(() => {
    picked.value = null;
    void load();
  }, 300);
}
watch(
  () => props.open,
  (open) => {
    clearTimeout(timer);
    if (!open) return void ctl?.abort();
    q.value = "";
    picked.value = null;
    void load();
  },
);
onBeforeUnmount(() => {
  clearTimeout(timer);
  ctl?.abort();
});
const name = (a: Asset) => a.prompt || (a.source === "upload" ? "Uploaded image" : "Image");
</script>

<template>
  <Drawer :open="open" :title="title" @close="emit('close')">
    <label class="mb-4 flex items-center gap-2 rounded-md border border-line-strong bg-app px-3 focus-within:border-accent">
      <Icon name="search" :size="16" class="shrink-0 text-fg-3" />
      <span class="sr-only">Search Assets</span>
      <input v-model="q" type="search" class="h-9 w-full bg-transparent text-small outline-none placeholder:text-fg-3 max-md:h-[44px] max-md:text-[16px]" placeholder="Search Assets" @input="search" />
    </label>

    <p v-if="error" role="alert" class="text-small text-bad">
      Couldn't load Assets: {{ error }} <button type="button" class="underline underline-offset-2 hover:text-fg" @click="load()">Try again</button>
    </p>
    <ul v-else-if="!assets" class="grid grid-cols-3 gap-2 md:grid-cols-4" aria-hidden="true">
      <li v-for="i in 12" :key="i" class="bone aspect-[4/5] rounded-md" />
    </ul>
    <p v-else-if="!assets.length" class="py-4 text-small text-fg-3">{{ q.trim() ? `No image matches “${q.trim()}”.` : "No images in Assets yet." }}</p>
    <template v-else>
      <ul class="grid grid-cols-3 gap-2 md:grid-cols-4" aria-label="Images in Assets">
        <li v-for="a in assets" :key="a.id" class="relative">
          <button
            type="button"
            class="block aspect-[4/5] w-full overflow-hidden rounded-md bg-raised"
            :class="picked === a.id ? 'ring-2 ring-accent' : 'hover:opacity-90'"
            :aria-pressed="picked === a.id"
            :aria-label="name(a)"
            :title="name(a)"
            @click="picked = picked === a.id ? null : a.id"
            @dblclick="emit('pick', a.id)"
          >
            <img :src="aiImageUrl(a.id)" alt="" loading="lazy" class="size-full object-cover" />
          </button>
          <span v-if="picked === a.id" class="pointer-events-none absolute top-1 right-1 grid size-5 place-items-center rounded-full bg-accent text-accent-on" aria-hidden="true"><Icon name="check" :size="12" /></span>
        </li>
      </ul>
      <button v-if="more" type="button" class="btn btn-ghost mt-3 w-full max-md:min-h-[44px]" :disabled="loadingMore" @click="load(assets.at(-1)!.createdAt)">{{ loadingMore ? "Loading…" : "Show more" }}</button>
    </template>

    <template #footer>
      <p class="flex min-w-0 flex-1 items-center text-cap text-fg-3">{{ note }}</p>
      <button type="button" class="btn btn-primary max-md:min-h-[44px]" :disabled="!picked" @click="picked && emit('pick', picked)">{{ action }}</button>
    </template>
  </Drawer>
</template>

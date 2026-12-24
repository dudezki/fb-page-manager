<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { aiImageUrl, api, type AiImage, type Character, type Page, type PhotoPost, type PostedMeta, type PostStats } from "../api";
import Drawer from "./Drawer.vue";
import Icon from "./Icon.vue";
import ModelLogo from "./ModelLogo.vue";
import ImagePeek from "./ImagePeek.vue";
import StarRating from "./StarRating.vue";
import { formatCost, modelById } from "../lib/imageModels";

/**
 * A posted or scheduled photo post as a read-only record: what it cost, the prompt, the image and the drafts that weren't
 * used, the character's reference images, the caption, and the post as people see it on Facebook. Sections
 * with nothing to show are left out.
 */
const props = defineProps<{
  post: PhotoPost;
  page: Page;
  images: AiImage[];
  character: Character | null;
  posted: PostedMeta | null;
}>();
const emit = defineEmits<{ rate: [AiImage, number | null]; gone: [] }>();

// Live numbers from Facebook: one request each time the post is opened (photo posts aren't synced).
const stats = ref<PostStats | null>(null);
const statsError = ref<string | null>(null);
const statsLoading = ref(false);
async function loadStats() {
  statsLoading.value = true;
  statsError.value = null;
  try {
    stats.value = (await api.photoPostStats(props.post.id)).stats;
    if (stats.value.gone) emit("gone");
  } catch (e) {
    statsError.value = e instanceof Error ? e.message : String(e);
  } finally {
    statsLoading.value = false;
  }
}
const scheduled = computed(() => props.post.status === "scheduled");
onMounted(() => {
  if (!scheduled.value) void loadStats(); // nothing to count until it is live
});
const n = (v: number) => v.toLocaleString();
const plural = (v: number, one: string, many: string) => `${n(v)} ${v === 1 ? one : many}`;
/** Engagement counts in Facebook's own order; ones Facebook didn't give are left out. */
const counts = computed(() => {
  const s = stats.value;
  if (!s || s.gone) return [];
  return [
    s.reactions != null ? plural(s.reactions, "reaction", "reactions") : "",
    s.comments != null ? plural(s.comments, "comment", "comments") : "",
    s.shares != null ? plural(s.shares, "share", "shares") : "",
  ].filter(Boolean);
});
const reach = computed(() => {
  const s = stats.value;
  if (!s || s.gone) return [];
  return [s.views != null ? plural(s.views, "view", "views") : "", s.viewers != null ? plural(s.viewers, "person reached", "people reached") : ""].filter(Boolean);
});
/** The sent images grouped under one name each: a character's pictures share theirs. */
const sentGroups = computed(() => {
  const out: { key: string; label: string; kind: string; ids: string[] }[] = [];
  for (const r of sentRefs.value) {
    const last = out.at(-1);
    if (last && last.kind === r.kind && last.label === r.label) last.ids.push(r.id);
    else out.push({ key: r.id, label: r.label, kind: r.kind, ids: [r.id] });
  }
  return out;
});
// How many 48px tiles fit across the row; the biggest group gives up the rest to a "+N" tile.
const madeRow = ref<HTMLElement | null>(null);
const fit = ref(99);
let rowWatch: ResizeObserver | null = null;
const measure = () => {
  const w = madeRow.value?.clientWidth ?? 0;
  // Tiles are 48px with 6px between; groups sit 12px apart.
  if (w) fit.value = Math.max(2, Math.floor((w - (sentGroups.value.length - 1) * 6 + 6) / 54));
};
onMounted(() => {
  rowWatch = new ResizeObserver(measure);
  if (madeRow.value) rowWatch.observe(madeRow.value);
});
watch(madeRow, (el) => el && rowWatch?.observe(el));
onBeforeUnmount(() => rowWatch?.disconnect());
const shownGroups = computed(() => {
  const groups = sentGroups.value.map((g) => ({ ...g, more: 0 }));
  const total = sentRefs.value.length;
  if (total <= fit.value) return groups;
  const big = groups.reduce((a, b) => (b.ids.length > a.ids.length ? b : a));
  const hide = Math.min(big.ids.length - 1, total - fit.value + 1); // +1: the "+N" tile takes a place
  if (hide < 1) return groups;
  big.ids = big.ids.slice(0, big.ids.length - hide);
  big.more = hide;
  return groups;
});

// The full prompt, in a drawer: what the model got, with the person's own words picked out.
const promptOpen = ref(false);
/** The image's model from the art models list: its maker's logo and Gateway id, as the model picker shows them. */
const chosenModel = computed(() => (chosen.value?.model ? modelById(chosen.value.model) : undefined));
const copied = ref<"" | "Copied" | "Couldn't copy">("");
const promptParts = computed(() => {
  const full = chosen.value?.prompt ?? "";
  const mine = props.post.prompt.trim();
  const at = mine ? full.indexOf(mine) : -1;
  return at < 0 ? { before: full, mine: "", after: "" } : { before: full.slice(0, at), mine, after: full.slice(at + mine.length) };
});
const promptFacts = computed(() => {
  const i = chosen.value;
  if (!i) return [];
  return [
    formatCost(i.costUsd) ? { value: formatCost(i.costUsd)!, label: "Cost" } : null,
    i.tokensIn != null || i.tokensOut != null ? { value: `${(i.tokensIn ?? 0).toLocaleString()} / ${(i.tokensOut ?? 0).toLocaleString()}`, label: "Tokens in / out" } : null,
    { value: String(i.refsUsed), label: i.refsUsed === 1 ? "Reference image" : "Reference images" },
    { value: i.aspect ?? props.post.aspect, label: STYLE_LABELS[props.post.style] },
  ].filter((f): f is { value: string; label: string } => !!f);
});
/** The character's reference images, as many as went with the prompt. */
/** What went with the chosen image's prompt, labelled. Older images only know a count, which was always the character's. */
const sentRefs = computed<{ id: string; label: string; kind: "character" | "clothes" | "background" | "other" }[]>(() => {
  const i = chosen.value;
  if (!i?.refsUsed) return [];
  const ids = i.refIds.length ? i.refIds : (props.character?.setIds.slice(0, i.refsUsed) ?? []);
  return ids.map((id) => {
    if (id === props.post.clothesId) return { id, label: "Clothes", kind: "clothes" };
    if (id === props.post.backgroundId) return { id, label: "Background", kind: "background" };
    if (props.character?.setIds.includes(id) || !i.refIds.length) return { id, label: props.character?.name ?? "Character", kind: "character" };
    return { id, label: "Reference", kind: "other" };
  });
});
let copyTimer: ReturnType<typeof setTimeout> | undefined;
async function copyPrompt() {
  if (!chosen.value?.prompt) return;
  try {
    await navigator.clipboard.writeText(chosen.value.prompt);
    copied.value = "Copied";
  } catch {
    copied.value = "Couldn't copy"; // clipboard blocked by the browser
  }
  clearTimeout(copyTimer);
  copyTimer = setTimeout(() => (copied.value = ""), 2000);
}
const checked = computed(() => (stats.value ? new Date(stats.value.checkedAt).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }) : ""));

const STYLE_LABELS: Record<PhotoPost["style"], string> = { phone: "Phone photo", editorial: "Editorial", as_written: "As written" };
const ASPECT_CLASS: Record<PhotoPost["aspect"], string> = { "16:9": "aspect-video", "9:16": "aspect-[9/16]", "1:1": "aspect-square", "4:5": "aspect-[4/5]" };

const chosen = computed(() => props.images.find((i) => i.id === props.post.imageId) ?? null);
const others = computed(() => props.images.filter((i) => i.id !== props.post.imageId));
const made = computed(() => props.images.filter((i) => i.source === "ai"));
const isAi = computed(() => chosen.value?.source === "ai");
const modelLabel = (id: string | null) => (id ? (modelById(id)?.label ?? id) : null);
const totalCost = computed(() => {
  const costs = made.value.map((i) => i.costUsd).filter((c): c is number => c != null);
  return costs.length ? costs.reduce((a, b) => a + b, 0) : null;
});
const othersCost = computed(() => {
  const costs = others.value.map((i) => i.costUsd).filter((c): c is number => c != null);
  return costs.length ? formatCost(costs.reduce((a, b) => a + b, 0)) : null;
});

/** The text Facebook got (caption plus hashtags); older posts fall back to the caption. */
const text = computed(() => (props.posted?.message || props.post.caption).trim());
const preview = computed(() => {
  const short = text.value.length > 140 ? `${text.value.slice(0, 140).replace(/\s+\S*$/, "")}…` : text.value;
  return { text: short, more: text.value.length > 140 };
});

/** One line of facts: said here once, not again under the prompt. */
const facts = computed(() => {
  const out: { value: string; label: string }[] = [];
  if (totalCost.value != null) out.push({ label: "Cost", value: formatCost(totalCost.value)! });
  if (made.value.length) out.push({ label: made.value.length === 1 ? "Image made" : "Images made", value: String(made.value.length) });
  if (isAi.value && chosen.value?.model) out.push({ label: "Model", value: modelLabel(chosen.value.model)! });
  else if (chosen.value?.source === "upload") out.push({ label: "Image", value: "Uploaded" });
  out.push({ label: "Shape", value: props.post.aspect });
  if (isAi.value) out.push({ label: "Style", value: STYLE_LABELS[props.post.style] });
  if (props.character) out.push({ label: "Character", value: props.character.name });
  return out;
});

const when = (iso: string) =>
  new Date(iso).toLocaleString(undefined, { month: "short", day: "numeric", year: new Date(iso).getFullYear() === new Date().getFullYear() ? undefined : "numeric", hour: "numeric", minute: "2-digit" });
const tokens = (i: AiImage) =>
  i.tokensIn != null || i.tokensOut != null ? `${(i.tokensIn ?? 0).toLocaleString()} in / ${(i.tokensOut ?? 0).toLocaleString()} out tokens` : "";
const imageLine = (i: AiImage) =>
  [modelLabel(i.model), i.refsUsed ? `${i.refsUsed} reference image${i.refsUsed === 1 ? "" : "s"}` : "", formatCost(i.costUsd)].filter(Boolean).join(" · ");
</script>

<template>
  <div class="grid gap-x-8 lg:grid-cols-[minmax(0,1fr)_320px] lg:grid-rows-[auto_1fr]">
      <!-- The facts, on one line -->
      <dl class="flex flex-wrap gap-x-6 gap-y-1 min-w-0 border-b border-line pb-3.5 lg:col-start-1">
        <div v-for="f in facts" :key="f.label" class="flex items-baseline gap-1.5">
          <dt class="text-cap text-fg-3">{{ f.label }}</dt>
          <dd class="tnum text-small font-medium">{{ f.value }}</dd>
        </div>
      </dl>

    <!-- As people see it; after the facts on phones -->
    <aside aria-labelledby="pd-fb" class="min-w-0 max-lg:border-b max-lg:border-line max-lg:py-4 lg:col-start-2 lg:row-span-2 lg:row-start-1">
      <h2 id="pd-fb" class="mb-2 text-body font-semibold">On Facebook <span class="ml-1 text-cap font-normal text-fg-3">As people {{ scheduled ? "will " : "" }}see it</span></h2>
      <div class="overflow-hidden rounded-lg border border-line bg-surface lg:sticky lg:top-6">
        <div class="flex items-center gap-2.5 px-3.5 py-3">
          <img v-if="page.pictureUrl" :src="page.pictureUrl" alt="" class="size-9 rounded-full object-cover" />
          <span v-else class="size-9 rounded-full bg-raised" />
          <span class="min-w-0">
            <span class="block truncate text-small font-medium">{{ page.name }}</span>
            <span class="block text-cap text-fg-3">{{ when(post.scheduledFor ?? post.postedAt ?? post.updatedAt) }} · Public</span>
          </span>
        </div>
        <p v-if="preview.text" class="px-3.5 pb-3 text-small break-words whitespace-pre-line">
          {{ preview.text }}<span v-if="preview.more" class="text-fg-3"> See more</span>
        </p>
        <div class="grid place-items-center bg-black" :class="ASPECT_CLASS[chosen?.aspect ?? post.aspect]">
          <img v-if="chosen" :src="aiImageUrl(chosen.id)" :alt="scheduled ? 'Scheduled photo' : 'Posted photo'" class="size-full object-cover" />
          <span v-else class="px-6 text-center text-small text-fg-3">The image is no longer kept here.</span>
        </div>
        <p v-if="counts.length" class="tnum border-b border-line px-3.5 py-2 text-cap text-fg-2">{{ counts.join(" · ") }}</p>
        <div class="flex justify-between px-3.5 py-2.5 text-cap font-medium text-fg-3" aria-hidden="true"><span>Like</span><span>Comment</span><span>Share</span></div>
      </div>
      <div v-if="!scheduled" class="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-cap" aria-live="polite">
        <template v-if="statsLoading && !stats"><span class="bone h-3 w-40" aria-hidden="true" /><span class="sr-only">Getting the numbers from Facebook…</span></template>
        <span v-else-if="statsError" class="text-bad">{{ statsError }}</span>
        <span v-else-if="stats?.gone" class="flex items-center gap-1.5 font-medium text-warn"><Icon name="alert" :size="14" /> Facebook no longer has this post.</span>
        <template v-else-if="stats">
          <span v-if="reach.length" class="tnum text-fg-2">{{ reach.join(" · ") }}</span>
          <span class="text-fg-3">From Facebook at {{ checked }}</span>
        </template>
        <button v-if="!statsLoading && (stats || statsError) && !stats?.gone" type="button" class="font-medium text-fg-2 hover:text-fg max-md:min-h-11" @click="loadStats">
          {{ statsError ? "Try again" : "Refresh" }}
        </button>
      </div>
    </aside>

    <div class="flex min-w-0 flex-col lg:col-start-1 lg:row-start-2">
      <!-- Prompt (AI images only) -->
      <section v-if="isAi && (post.prompt || chosen?.prompt)" aria-labelledby="pd-prompt" class="flex flex-col gap-2 border-b border-line py-4">
        <h2 id="pd-prompt" class="text-body font-semibold">Prompt</h2>
        <p v-if="post.prompt" class="text-body whitespace-pre-line">{{ post.prompt }}</p>
        <button v-if="chosen?.prompt" type="button" class="self-start text-left text-small font-medium text-accent hover:underline max-md:min-h-11" @click="promptOpen = true">
          Full prompt sent to {{ modelLabel(chosen.model) ?? "the model" }} ›
          <span v-if="tokens(chosen)" class="tnum ml-2 font-normal text-fg-3">{{ tokens(chosen) }}</span>
        </button>
      </section>

      <!-- The image, what went with its prompt, and the drafts not used: one row -->
      <ImagePeek>
      <div v-if="chosen" ref="madeRow" class="flex flex-wrap gap-x-8 gap-y-4 border-b border-line py-4">
        <section aria-labelledby="pd-image" class="flex min-w-0 flex-col gap-2">
          <h2 id="pd-image" class="text-body font-semibold">Image <span class="ml-1 text-cap font-normal text-fg-3">{{ scheduled ? "The one scheduled" : "The one on Facebook" }}</span></h2>
          <div class="flex gap-3">
            <img :src="aiImageUrl(chosen.id)" :data-peek="aiImageUrl(chosen.id)" :data-peek-label="scheduled ? 'The one scheduled' : 'The one on Facebook'" :alt="scheduled ? 'The scheduled photo' : 'The posted photo'" class="w-20 shrink-0 self-start rounded-md bg-black object-cover" :class="ASPECT_CLASS[chosen.aspect ?? post.aspect]" />
            <div class="flex min-w-0 flex-col items-start gap-0.5 text-small">
              <template v-if="isAi">
                <span class="tnum">{{ imageLine(chosen) }}</span>
                <StarRating :model-value="chosen.rating" label="Rate this image" @update:model-value="emit('rate', chosen!, $event)" />
                <span class="text-cap text-fg-3">Made {{ when(chosen.createdAt) }}</span>
              </template>
              <span v-else>Uploaded {{ when(chosen.createdAt) }} · no AI cost</span>
              <a :href="aiImageUrl(chosen.id)" download class="font-medium text-accent hover:underline max-md:min-h-11 max-md:content-center">Download</a>
            </div>
          </div>
        </section>

        <section v-if="isAi && sentRefs.length" aria-labelledby="pd-refs" class="flex min-w-0 flex-col gap-2">
          <h2 id="pd-refs" class="text-body font-semibold">
            Sent with the prompt <span class="tnum ml-1 text-cap font-normal text-fg-3">{{ sentRefs.length }} image{{ sentRefs.length === 1 ? "" : "s" }}</span>
          </h2>
          <!-- One name per group: a character's pictures share it. What doesn't fit folds into "+N", which opens the full list. -->
          <ol class="flex gap-3">
            <li v-for="g in shownGroups" :key="g.key" class="flex min-w-0 flex-col gap-1">
              <div class="flex gap-1.5">
                <img v-for="id in g.ids" :key="id" :src="aiImageUrl(id)" :data-peek="aiImageUrl(id)" :data-peek-label="g.label" :alt="`${g.label} reference`" loading="lazy" class="aspect-[4/5] w-12 shrink-0 rounded-md bg-black object-cover" />
                <button
                  v-if="g.more"
                  type="button"
                  class="tnum grid aspect-[4/5] w-12 shrink-0 place-items-center rounded-md bg-raised text-small font-medium text-fg-2 hover:bg-hover hover:text-fg"
                  :aria-label="`Show ${g.more} more ${g.label} image${g.more === 1 ? '' : 's'}`"
                  @click="promptOpen = true"
                >
                  +{{ g.more }}
                </button>
              </div>
              <RouterLink v-if="g.kind === 'character'" :to="{ name: 'characters' }" class="truncate text-cap text-accent hover:underline">{{ g.label }}</RouterLink>
              <span v-else class="truncate text-cap text-fg-3">{{ g.label }}</span>
            </li>
          </ol>
        </section>

        <section v-if="others.length" aria-labelledby="pd-others" class="flex min-w-0 flex-col gap-2">
          <h2 id="pd-others" class="text-body font-semibold">
            Other drafts <span class="tnum ml-1 text-cap font-normal text-fg-3">{{ others.length }}{{ othersCost ? ` · ${othersCost}` : "" }}</span>
          </h2>
          <ul class="flex flex-wrap gap-1.5">
            <li v-for="o in others" :key="o.id">
              <img :src="aiImageUrl(o.id)" :data-peek="aiImageUrl(o.id)" :data-peek-label="`Not posted · ${imageLine(o) || 'Uploaded'}`" :alt="`Unused draft: ${imageLine(o) || 'uploaded'}`" loading="lazy" class="aspect-[4/5] w-12 rounded-md bg-black object-cover opacity-70" />
            </li>
          </ul>
        </section>
      </div>

      </ImagePeek>

      <!-- Caption -->
      <section v-if="text || post.notes" aria-labelledby="pd-caption" class="flex flex-col gap-2 py-4">
        <h2 id="pd-caption" class="text-body font-semibold">Caption</h2>
        <p v-if="text" class="text-body break-words whitespace-pre-line">{{ text }}</p>
        <p v-if="post.notes" class="text-cap text-fg-3">Your notes to the AI: {{ post.notes }}</p>
      </section>
    </div>


    <Drawer v-if="chosen?.prompt" :open="promptOpen" :title="modelLabel(chosen.model) ?? 'Full prompt'" :subtitle="[chosenModel?.gateway || chosen.model, `Made ${when(chosen.createdAt)}`].filter(Boolean).join(' · ')" @close="promptOpen = false">
      <template #lead><ModelLogo :provider="chosenModel?.provider ?? ''" :size="40" /></template>
      <div class="flex flex-col gap-6">
        <dl class="flex flex-wrap gap-x-8 gap-y-3">
          <div v-for="f in promptFacts" :key="f.label" class="flex flex-col-reverse">
            <dt class="text-cap text-fg-3">{{ f.label }}</dt>
            <dd class="tnum text-[18px] leading-6 font-semibold">{{ f.value }}</dd>
          </div>
        </dl>
        <StarRating :model-value="chosen.rating" label="Rate this image" @update:model-value="emit('rate', chosen!, $event)" />

        <section v-if="post.prompt.trim()" class="flex flex-col gap-1.5">
          <h3 class="text-small font-medium text-fg-2">Your words</h3>
          <p class="text-body break-words whitespace-pre-line">{{ post.prompt.trim() }}</p>
        </section>

        <section class="flex flex-col gap-2">
          <div class="flex items-center justify-between gap-3">
            <h3 class="text-small font-medium text-fg-2">What the model got</h3>
            <button type="button" class="text-small font-medium text-accent hover:underline max-md:min-h-11" @click="copyPrompt">{{ copied || "Copy" }}</button>
          </div>
          <p class="rounded-md border border-line bg-app px-3.5 py-3 text-small leading-relaxed break-words whitespace-pre-line text-fg-2">{{ promptParts.before }}<strong v-if="promptParts.mine" class="font-medium text-fg">{{ promptParts.mine }}</strong>{{ promptParts.after }}</p>
          <p v-if="promptParts.mine" class="text-cap text-fg-3">Your words are in white. The app adds the character's look, the style, what each photo is for and the rules.</p>
        </section>

        <section v-if="sentRefs.length" class="flex flex-col gap-2">
          <h3 class="text-small font-medium text-fg-2">Sent with the prompt · {{ sentRefs.length }} image{{ sentRefs.length === 1 ? "" : "s" }}</h3>
          <ImagePeek>
          <ol class="flex flex-wrap gap-x-4 gap-y-3">
            <li v-for="g in sentGroups" :key="g.key" class="flex min-w-0 flex-col gap-1">
              <div class="flex flex-wrap gap-2">
                <img v-for="id in g.ids" :key="id" :src="aiImageUrl(id)" :data-peek="aiImageUrl(id)" :data-peek-label="g.label" :alt="`${g.label} reference`" loading="lazy" class="size-16 rounded-md object-cover" />
              </div>
              <span class="text-cap text-fg-3">{{ g.label }}</span>
            </li>
          </ol>
          </ImagePeek>
        </section>
      </div>
      <template #footer>
        <button type="button" class="btn btn-secondary" @click="copyPrompt">{{ copied || "Copy full prompt" }}</button>
        <button type="button" class="btn btn-ghost" @click="promptOpen = false">Close</button>
      </template>
    </Drawer>
  </div>
</template>

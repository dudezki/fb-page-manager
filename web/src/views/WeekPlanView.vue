<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { onBeforeRouteLeave, useRouter } from "vue-router";
import { aiImageUrl, api, ApiError } from "../api";
import StatusBar from "../components/StatusBar.vue";
import CalendarHoverCard from "../components/CalendarHoverCard.vue";
import Modal from "../components/Modal.vue";
import WeekPlanCard, { type CardState } from "../components/WeekPlanCard.vue";
import { useSkeleton } from "../composables/useSkeleton";
import { usd } from "../format";
import type { CalendarItem } from "../lib/calendarApi";
import { addDays, clock, parseDay } from "../lib/calendarDays";
import { postHashtags } from "../lib/hashtags";
import { useHoverCard } from "../lib/hoverCard";
import { IMAGE_MODELS, modelById, useImageModelChoice } from "../lib/imageModels";
import { useMasonry } from "../lib/masonry";
import { useStopGeneration } from "../lib/stopGeneration";
import { about, planModel, weekLabel, weekPlanApi, type PlanPost, type WeekPlan } from "../lib/weekPlanApi";
import { useAppStore } from "../stores/app";
import EmptyState from "../components/EmptyState.vue";

/**
 * A planned week (Figma 40 and 93): each card is a draft with its photo or photo setup, time and caption. Photos are made
 * one after another for the ideas kept; then one button hands every post to Facebook at its time. A card opens the editor.
 */
const props = defineProps<{ id: string }>();
const store = useAppStore();
const router = useRouter();

const plan = ref<WeekPlan | null>(null);
const loading = ref(true);
const skeleton = useSkeleton(loading);
const error = ref<string | null>(null);
/** The docked bar's message about the last action. */
const notice = ref<{ text: string; bad?: boolean } | null>(null);

const read = async () => (plan.value = (await weekPlanApi.read(props.id)).plan);
async function load() {
  loading.value = true;
  error.value = null;
  try {
    await read();
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    loading.value = false;
  }
}
onMounted(load);
/** After an action: the server has the new state and what it cost. What's shown stays if this read fails. */
const refresh = () => read().catch(() => undefined);
watch(
  () => store.selectedPage?.id,
  (id, before) => before && id && plan.value && id !== plan.value.pageId && void router.push({ name: "calendar" }),
);

const posts = computed(() => plan.value?.posts ?? []);
const drafts = computed(() => posts.value.filter((p) => p.status === "draft"));
const missing = computed(() => drafts.value.filter((p) => !p.imageId));
const sent = computed(() => posts.value.filter((p) => p.status !== "draft"));
const allSent = computed(() => !!posts.value.length && !drafts.value.length);
const n = (count: number, one: string) => `${count} ${one}${count === 1 ? "" : "s"}`;

// ---- Which model, and what the photos will cost ----
const { defaultModel } = useImageModelChoice();
const fallback = computed(() => planModel(IMAGE_MODELS.value, defaultModel.value));
const modelOf = (p: PlanPost) => (p.model && IMAGE_MODELS.value.some((m) => m.id === p.model) ? p.model : (fallback.value?.id ?? ""));
const modelNames = computed(() => [...new Set((missing.value.length ? missing.value : drafts.value).map((p) => modelById(modelOf(p))?.label).filter(Boolean))].join(", "));
const estimate = computed(() => {
  const costs = missing.value.map((p) => plan.value!.photoCostsUsd[modelOf(p)]);
  return costs.length && costs.every((c) => c !== undefined) ? about(costs.reduce((a, c) => a! + c!, 0)!) : null;
});
const spent = computed(() => (plan.value?.costUsd == null ? null : usd(plan.value.costUsd)));

// ---- One job at a time: making photos, changing an idea, or scheduling ----
type Job = { kind: "photo" | "idea" | "schedule"; id: string; startedAt: number };
const job = ref<Job | null>(null);
/** Cards whose photo is still to come in this run. */
const queue = ref<string[]>([]);
const gen = useStopGeneration();
const isOn = (p: PlanPost, kind: Job["kind"]) => job.value?.kind === kind && job.value.id === p.id;
const begin = (kind: Job["kind"], id: string) => {
  problem.value = null;
  if (revealing.value === id) revealing.value = null;
  job.value = { kind, id, startedAt: Date.now() };
};
/** The card whose last try failed. The docked bar has the reason. */
const problem = ref<{ id: string; text: string } | null>(null);
/** The card whose new photo is being uncovered. */
const revealing = ref<string | null>(null);
/** The tiles give way only once the new photo can be drawn, so nothing blinks; the time is GeneratingTiles' last tile. */
async function uncover(id: string, imageId: string) {
  const img = new Image();
  img.src = aiImageUrl(imageId);
  await img.decode().catch(() => undefined);
  await refresh();
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  revealing.value = id;
  setTimeout(() => revealing.value === id && (revealing.value = null), 850);
}
const stateOf = (p: PlanPost): CardState => (isOn(p, "photo") && revealing.value !== p.id ? "making" : isOn(p, "idea") ? "writing" : isOn(p, "schedule") ? "scheduling" : queue.value.includes(p.id) ? "next" : "idle");

async function makePhotos(list: PlanPost[]) {
  if (job.value || !list.length) return;
  notice.value = null;
  queue.value = list.map((p) => p.id);
  let made = 0;
  let at = list[0]!.id;
  try {
    for (const { id } of list) {
      at = id;
      const p = posts.value.find((x) => x.id === id);
      queue.value = queue.value.filter((x) => x !== id);
      if (!p) continue;
      begin("photo", id);
      const { image } = await api.generatePostImage(
        id,
        { characterId: p.characterId, prompt: p.prompt, style: p.style, shot: p.shot, mood: p.mood, outfit: p.outfit, outfitColour: p.outfitColour, outfitCustom: p.outfitCustom, outfitOccasion: p.outfitOccasion, hair: p.hair, hairColour: p.hairColour, hairBangs: p.hairBangs, place: p.place, environment: p.environment, model: modelOf(p), aspect: p.aspect },
        gen.begin(),
      );
      made++;
      // The server leaves a post with several photos as it is; here the new one takes the place of the first.
      if (p.imageIds.length > 1) await api.saveDraft(id, { imageIds: [image.id, ...p.imageIds.slice(1)] });
      await uncover(id, image.id);
    }
  } catch (e) {
    const kept = made ? `${n(made, "photo")} kept` : "no photo saved";
    notice.value = gen.handled(e)
      ? { text: `Stopped · ${kept}. The provider may still charge for the one it was making.` }
      : { text: `Couldn't make the photo: ${e instanceof Error ? e.message : String(e)}`, bad: true };
    if (notice.value.bad) problem.value = { id: at, text: "Couldn’t make the photo. Try again with the first button." };
    void refresh();
  } finally {
    queue.value = [];
    job.value = null;
  }
}

/** A new idea takes the photo off the post, so with one it asks first. */
const replacing = ref<PlanPost | null>(null);
const replacingOpen = ref(false);
const newIdea = (p: PlanPost) => {
  if (!p.imageId) return void changeIdea(p);
  replacing.value = p;
  replacingOpen.value = true;
};
function replace() {
  replacingOpen.value = false;
  if (replacing.value) void changeIdea(replacing.value);
}

async function changeIdea(p: PlanPost) {
  if (job.value) return;
  notice.value = null;
  begin("idea", p.id);
  try {
    await weekPlanApi.changeIdea(p.id, gen.begin());
    await refresh();
  } catch (e) {
    const why = e instanceof Error ? e.message : String(e);
    notice.value = gen.handled(e)
      ? { text: "Stopped · the idea is unchanged. The provider may still charge for the part it finished." }
      : { text: e instanceof ApiError && e.status >= 500 ? `Couldn't change the idea: ${why}` : why, bad: true };
    if (notice.value.bad) problem.value = { id: p.id, text: "Couldn’t write a new idea. Try again with the middle button." };
  } finally {
    job.value = null;
  }
}

async function remove(p: PlanPost) {
  // Always asks: Remove appears where Stop was, so a second click there must not delete anything.
  if (job.value || !confirm(`Remove “${p.ideaTitle}”${p.imageId ? " and delete its photo" : ""}? This can't be undone.`)) return;
  notice.value = null;
  try {
    await api.deleteDraft(p.id);
    plan.value!.posts = posts.value.filter((x) => x.id !== p.id);
  } catch (e) {
    notice.value = { text: e instanceof Error ? e.message : String(e), bad: true };
  }
}

/** Hands the posts to Facebook one by one; the first refusal stops there, and the rest stay drafts. */
async function scheduleAll() {
  if (job.value || missing.value.length) return;
  notice.value = null;
  const list = [...drafts.value];
  let done = 0;
  try {
    for (const p of list) {
      begin("schedule", p.id);
      try {
        const r = await api.schedulePost(p.id, postHashtags(p.tagsText, p.aiLabel), p.plannedFor!);
        Object.assign(posts.value.find((x) => x.id === p.id) ?? {}, r.post);
        done++;
      } catch (e) {
        notice.value = { text: `${done ? `${n(done, "post")} scheduled. ` : ""}“${p.ideaTitle}” wasn't: ${e instanceof Error ? e.message : String(e)}`, bad: true };
        break;
      }
    }
  } finally {
    job.value = null;
    void refresh();
  }
}

const LEAVE: Record<Job["kind"], string> = {
  photo: "A photo is still being made. Leave and stop it? The provider may still charge for it.",
  idea: "A new idea is still being written. Leave and stop it?",
  schedule: "Posts are still being scheduled. Leave now? The ones not sent yet stay drafts.",
};
onBeforeRouteLeave(() => !job.value || confirm(LEAVE[job.value.kind]));
const onUnload = (e: BeforeUnloadEvent) => job.value && e.preventDefault();
onMounted(() => window.addEventListener("beforeunload", onUnload));
onBeforeUnmount(() => window.removeEventListener("beforeunload", onUnload));

// ---- Words ----
const range = (month: "short" | "long") => (plan.value ? weekLabel(plan.value.start, month) : "");
/** "Dec 27 – Jan 2": the heading on a phone. */
const shortDays = computed(() => {
  const a = plan.value && parseDay(plan.value.start);
  return a ? [a, addDays(a, 6)].map((d) => d.toLocaleDateString(undefined, { month: "short", day: "numeric" })).join(" – ") : "";
});
const timeOf = (p: PlanPost) => {
  const at = p.scheduledFor ?? p.postedAt ?? p.plannedFor;
  if (!at) return "";
  const d = new Date(at);
  return `${d.toLocaleDateString(undefined, { weekday: "short" })} ${d.getDate()} · ${clock(at)}`;
};
// ---- The whole photo and caption, on hovering a photo or focusing a title (the Calendar's card) ----
const peek = useHoverCard<CalendarItem & { setup: string }>();
watch(posts, peek.close); // the card under the pointer may be gone
const peekAt = (p: PlanPost) => {
  if (!p.imageId || isOn(p, "photo")) return {};
  const ids = p.imageIds.length ? p.imageIds : [p.imageId];
  return peek.bind({ id: p.id, kind: "photo", title: p.ideaTitle ?? "", at: "", state: "scheduled", thumb: null, caption: p.caption, images: ids.slice(0, 5).map(aiImageUrl), photos: ids.length, permalink: null, setup: p.setup });
};

// ---- Cards ----
const { el: cardsEl, width, count, columns } = useMasonry(() => posts.value, 0.4);
/** Cards as narrow as on a phone, with room for short words only. */
const narrow = computed(() => width.value > 0 && width.value < 480);
const costOf = (p: PlanPost) => {
  const c = plan.value?.photoCostsUsd[modelOf(p)];
  return c === undefined ? null : about(c);
};
const primary = computed(() => {
  if (job.value?.kind === "photo") return `Making ${n(queue.value.length + 1, "photo")}…`;
  if (job.value?.kind === "schedule") return "Scheduling…";
  if (missing.value.length) return `Make ${n(missing.value.length, "photo")}${estimate.value ? ` · ${estimate.value}` : ""}`;
  return `Schedule ${n(drafts.value.length, "post")}`;
});
const act = () => (missing.value.length ? makePhotos(missing.value) : scheduleAll());
const bar = computed(() =>
  allSent.value
    ? `${n(sent.value.length, "post")} scheduled for ${range("short")}${spent.value ? ` · ${spent.value} in total` : ""}`
    : [`${posts.value.filter((p) => p.imageId).length} of ${n(posts.value.length, "photo")} ready`, modelNames.value, spent.value && `${spent.value} so far`].filter(Boolean).join(" · "),
);
</script>

<template>
  <header class="mb-5 flex min-h-9 items-center gap-3 max-md:mb-3 md:max-lg:flex-wrap">
    <h1 class="min-w-0 flex-1 md:max-lg:basis-full text-page font-semibold"><template v-if="plan"><span class="max-md:hidden">Week of {{ range("long") }}</span><span class="md:hidden">Week of {{ shortDays }}</span></template>
      <template v-else>Week plan</template>
    </h1>
    <template v-if="drafts.length">
      <RouterLink :to="{ name: 'batches', query: { type: 'photos' } }" class="btn btn-secondary !h-9 shrink-0">Save as drafts</RouterLink>
      <button type="button" class="btn btn-primary tnum !h-9 max-md:hidden" :disabled="!!job" @click="act">{{ primary }}</button>
    </template>
  </header>

  <p v-if="error" role="alert" class="flex items-center gap-3 border-y border-line py-6 text-small text-fg-2">
    <span>{{ error }}</span>
    <button type="button" class="font-medium text-accent hover:underline max-md:min-h-[44px]" @click="load">Try again</button>
  </p>
  <template v-else-if="plan || skeleton">
    <EmptyState v-if="plan && !posts.length" graphic="ideas" title="No ideas left in this week">
      <RouterLink :to="{ name: 'calendar' }" class="btn btn-secondary max-md:h-11">Open calendar</RouterLink>
    </EmptyState>
    <div v-else ref="cardsEl" class="flex items-start gap-3 sm:gap-4" :role="plan ? undefined : 'status'" :aria-label="plan ? undefined : 'Loading the week…'">
      <template v-if="!plan">
        <div v-for="c in count" :key="c" class="flex min-w-0 flex-1 flex-col gap-3 sm:gap-4">
          <div v-for="i in 2" :key="i" class="overflow-hidden rounded-md bg-surface" :class="{ 'max-md:hidden': i > 1 && c > 2 }">
            <span class="bone aspect-[4/5] w-full !rounded-none" />
            <span class="block px-3 pt-3 pb-3.5"><span class="bone h-2.5 w-1/3" /><span class="bone mt-2.5 h-3.5 w-3/4" /><span class="bone mt-2.5 h-3 w-full" /><span class="bone mt-2 h-3 w-1/2" /></span>
          </div>
        </div>
      </template>
      <ul v-for="(col, ci) in plan ? columns : []" :key="ci" class="flex min-w-0 flex-1 flex-col gap-3 sm:gap-4" :aria-label="`Ideas, column ${ci + 1}`">
        <WeekPlanCard
          v-for="p in col"
          :key="p.id"
          :post="p"
          :time="timeOf(p)"
          :state="stateOf(p)"
          :started-at="job?.startedAt"
          :revealing="revealing === p.id"
          :problem="problem?.id === p.id ? problem.text : null"
          :busy="!!job"
          :cost="costOf(p)"
          :narrow="narrow"
          :peek="peekAt(p)"
          @photo="makePhotos([p])"
          @idea="newIdea(p)"
          @remove="remove(p)"
          @stop="gen.stop()"
        />
      </ul>
    </div>
    <CalendarHoverCard :item="peek.item.value" :anchor="peek.anchor.value" :open="peek.open.value" :meta="peek.item.value?.setup ?? ''" />

    <!-- Docked bar: what's ready and what it cost, or what just happened. On phones the main action sits in it. -->
    <StatusBar v-if="plan && posts.length">
      <span class="tnum min-w-0 flex-1 text-small wrap-anywhere max-md:basis-full" :class="notice?.bad ? 'text-bad' : 'text-fg-2'" :role="notice?.bad ? 'alert' : 'status'">{{ notice?.text ?? bar }}</span>
      <RouterLink v-if="allSent" :to="{ name: 'calendar', query: { date: plan.start } }" class="shrink-0 text-small font-medium text-accent hover:underline max-md:py-2">Open calendar</RouterLink>
      <button v-else type="button" class="btn btn-primary tnum w-full md:hidden" :disabled="!!job" @click="act">{{ primary }}</button>
    </StatusBar>

    <Modal :open="replacingOpen" title="Replace this idea" width="420px" @close="replacingOpen = false">
      <template #default="{ titleId }">
        <div class="grid gap-4 p-5">
          <div class="grid gap-1.5">
            <h2 :id="titleId" class="text-section font-semibold wrap-anywhere">Replace “{{ replacing?.ideaTitle || "Untitled idea" }}”?</h2>
            <p class="text-small text-fg-2">The new idea has its own setup and caption, and {{ (replacing?.imageIds.length ?? 0) > 1 ? "these photos are" : "this photo is" }} taken off the post.</p>
          </div>
          <div class="flex justify-end gap-2">
            <button type="button" class="btn btn-secondary" data-autofocus @click="replacingOpen = false">Cancel</button>
            <button type="button" class="btn btn-primary" @click="replace">Write a new idea</button>
          </div>
        </div>
      </template>
    </Modal>
  </template>
</template>

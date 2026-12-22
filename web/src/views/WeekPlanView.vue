<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { onBeforeRouteLeave, useRouter } from "vue-router";
import { aiImageUrl, api, ApiError } from "../api";
import AiStatus from "../components/AiStatus.vue";
import CalendarHoverCard from "../components/CalendarHoverCard.vue";
import { useSkeleton } from "../composables/useSkeleton";
import { usd } from "../format";
import type { CalendarItem } from "../lib/calendarApi";
import { clock } from "../lib/calendarDays";
import { postHashtags } from "../lib/hashtags";
import { useHoverCard } from "../lib/hoverCard";
import { IMAGE_MODELS, modelById, useImageModelChoice } from "../lib/imageModels";
import { useStopGeneration } from "../lib/stopGeneration";
import { about, planModel, weekLabel, weekPlanApi, type PlanPost, type WeekPlan } from "../lib/weekPlanApi";
import { useAppStore } from "../stores/app";

/**
 * A planned week (Figma 40 C, D, E): each row is a draft with its time, photo setup and caption. Photos are made one after
 * another for the ideas kept; then one button hands every post to Facebook at its time. Opening a row gives the full editor.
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
/** Rows whose photo is still to come in this run. */
const queue = ref<string[]>([]);
const gen = useStopGeneration();
const isOn = (p: PlanPost, kind: Job["kind"]) => job.value?.kind === kind && job.value.id === p.id;
const begin = (kind: Job["kind"], id: string) => (job.value = { kind, id, startedAt: Date.now() });

async function makePhotos(list: PlanPost[]) {
  if (job.value || !list.length) return;
  notice.value = null;
  queue.value = list.map((p) => p.id);
  let made = 0;
  try {
    for (const { id } of list) {
      const p = posts.value.find((x) => x.id === id);
      queue.value = queue.value.filter((x) => x !== id);
      if (!p) continue;
      begin("photo", id);
      await api.generatePostImage(
        id,
        { characterId: p.characterId, prompt: p.prompt, style: p.style, shot: p.shot, mood: p.mood, outfit: p.outfit, outfitColour: p.outfitColour, outfitCustom: p.outfitCustom, outfitOccasion: p.outfitOccasion, hair: p.hair, hairColour: p.hairColour, hairBangs: p.hairBangs, place: p.place, environment: p.environment, model: modelOf(p), aspect: p.aspect },
        gen.begin(),
      );
      made++;
      await refresh();
    }
  } catch (e) {
    const kept = made ? `${n(made, "photo")} kept` : "no photo saved";
    notice.value = gen.handled(e)
      ? { text: `Stopped · ${kept}. The provider may still charge for the one it was making.` }
      : { text: `Couldn't make the photo: ${e instanceof Error ? e.message : String(e)}`, bad: true };
    void refresh();
  } finally {
    queue.value = [];
    job.value = null;
  }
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
const timeOf = (p: PlanPost) => {
  const at = p.scheduledFor ?? p.postedAt ?? p.plannedFor;
  if (!at) return "";
  const d = new Date(at);
  return `${d.toLocaleDateString(undefined, { weekday: "short" })} ${d.getDate()} · ${clock(at)}`;
};
// ---- The whole photo and caption, on hovering a thumbnail or focusing a title (the Calendar's card) ----
const peek = useHoverCard<CalendarItem & { setup: string }>();
watch(posts, peek.close); // the row under the pointer may be gone
const peekAt = (p: PlanPost) => {
  if (!p.imageId || isOn(p, "photo")) return {};
  const ids = p.imageIds.length ? p.imageIds : [p.imageId];
  return peek.bind({ id: p.id, kind: "photo", title: p.ideaTitle ?? "", at: "", state: "scheduled", thumb: null, caption: p.caption, images: ids.slice(0, 5).map(aiImageUrl), photos: ids.length, permalink: null, setup: p.setup });
};
/** The title covers the row, so the pointer uses the thumbnail and only the keyboard uses the title. */
const focusOnly = ({ onFocus, onBlur }: Partial<ReturnType<typeof peek.bind>>) => ({ onFocus, onBlur });
const firstLine = (t: string) => t.trim().split("\n")[0] ?? "";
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
    <h1 class="min-w-0 flex-1 md:max-lg:basis-full text-page font-semibold">{{ plan ? `Week of ${range("long")}` : "Week plan" }}</h1>
    <template v-if="drafts.length">
      <RouterLink :to="{ name: 'posts' }" class="btn btn-secondary !h-9 shrink-0">Save as drafts</RouterLink>
      <button type="button" class="btn btn-primary tnum !h-9 max-md:hidden" :disabled="!!job" @click="act">{{ primary }}</button>
    </template>
  </header>

  <p v-if="error" role="alert" class="flex items-center gap-3 border-y border-line py-6 text-small text-fg-2">
    <span>{{ error }}</span>
    <button type="button" class="font-medium text-accent hover:underline max-md:min-h-[44px]" @click="load">Try again</button>
  </p>
  <div v-else-if="skeleton" role="status" aria-label="Loading the week…" class="border-t border-line">
    <div v-for="i in 5" :key="i" class="flex items-center gap-4 border-b border-line py-2 md:px-4">
      <span class="bone h-3 w-[104px] max-md:hidden" /><span class="bone h-[50px] w-10 shrink-0 rounded-sm max-md:h-[70px] max-md:w-14" />
      <span class="flex-1"><span class="bone h-3.5 w-1/3" /><span class="bone mt-2 h-3 w-1/2" /></span>
    </div>
  </div>

  <template v-else-if="plan">
    <p v-if="!posts.length" class="border-y border-line py-6 text-small text-fg-2">
      No ideas left in this week. <RouterLink :to="{ name: 'calendar' }" class="font-medium text-accent hover:underline">Open calendar</RouterLink>
    </p>
    <ul v-else class="border-t border-line" aria-label="Ideas">
      <li
        v-for="p in posts"
        :key="p.id"
        class="group/row relative grid items-center gap-x-4 border-b border-line transition-colors max-xl:grid-cols-[56px_minmax(0,1fr)] max-xl:gap-x-3 max-xl:pt-3 max-xl:pb-2 xl:min-h-[67px] xl:grid-cols-[120px_40px_minmax(0,1fr)_minmax(0,1.15fr)_240px] xl:px-4 xl:py-2 xl:hover:bg-surface xl:focus-within:bg-surface"
      >
        <span class="tnum text-small text-fg-2 max-xl:col-start-2 max-xl:row-start-1">{{ timeOf(p) }}</span>
        <!-- Sits above the row's link so it can be hovered, and opens the draft like the rest of the row. -->
        <RouterLink
          :to="{ name: 'post', params: { id: p.id } }"
          tabindex="-1"
          aria-hidden="true"
          v-bind="peekAt(p)"
          class="relative z-10 block overflow-hidden rounded-sm max-xl:col-start-1 max-xl:row-span-4 max-xl:row-start-1 max-xl:h-[70px] max-xl:w-14 max-xl:self-start xl:h-[50px] xl:w-10" :class="isOn(p, 'photo') ? 'grid place-items-center bg-raised' : p.imageId ? 'bg-black' : 'border border-dashed border-line-strong'">
          <span v-if="isOn(p, 'photo')" class="size-2 animate-pulse rounded-full bg-accent" aria-hidden="true" />
          <img v-else-if="p.imageId" :src="aiImageUrl(p.imageId)" alt="" class="size-full object-cover" />
        </RouterLink>
        <span class="min-w-0 max-xl:col-start-2">
          <!-- The whole row opens the draft; the buttons sit above this link. -->
          <RouterLink :to="{ name: 'post', params: { id: p.id } }" v-bind="focusOnly(peekAt(p))" class="block truncate text-body font-medium after:absolute after:inset-0 max-xl:text-[16px] max-xl:leading-6">{{ p.ideaTitle || "Untitled idea" }}</RouterLink>
          <span class="block truncate text-small text-fg-3 max-xl:hidden">“{{ firstLine(p.caption) }}”</span>
        </span>
        <span class="truncate text-small text-fg-2 max-xl:col-start-2 max-xl:text-fg-3" :title="p.setup">{{ p.setup }}</span>

        <span class="relative z-10 flex items-center text-small font-medium empty:hidden max-xl:col-start-2 max-xl:flex-wrap max-xl:gap-x-5 xl:justify-end xl:gap-x-4">
          <template v-if="isOn(p, 'photo') || isOn(p, 'idea')">
            <AiStatus state="working" :steps="[isOn(p, 'photo') ? 'Making photo' : 'Changing idea']" :started-at="job!.startedAt" />
            <button type="button" class="text-bad hover:underline max-xl:min-h-[44px]" @click="gen.stop()">Stop</button>
          </template>
          <span v-else-if="isOn(p, 'schedule')" class="font-normal text-fg-3" role="status">Scheduling…</span>
          <span v-else-if="queue.includes(p.id)" class="font-normal text-fg-3">Next</span>
          <template v-else-if="p.status === 'draft'">
            <button v-if="!p.imageId" type="button" class="text-accent hover:underline disabled:opacity-50 max-xl:min-h-[44px]" :disabled="!!job" @click="makePhotos([p])">Make photo</button>
            <span v-if="!job" class="flex gap-x-4 max-xl:gap-x-5 xl:hidden xl:group-focus-within/row:flex xl:group-hover/row:flex [@media(hover:none)]:!flex">
              <button type="button" class="text-fg-2 hover:text-fg max-xl:min-h-[44px]" @click="changeIdea(p)">Change idea</button>
              <button type="button" class="text-fg-2 hover:text-fg max-xl:min-h-[44px]" @click="remove(p)">Remove</button>
            </span>
          </template>
          <span v-else-if="!allSent" class="font-normal text-fg-3">{{ p.status === "posted" ? "Posted" : "Scheduled" }}</span>
        </span>
      </li>
    </ul>
    <CalendarHoverCard :item="peek.item.value" :anchor="peek.anchor.value" :open="peek.open.value" :meta="peek.item.value?.setup ?? ''" />

    <!-- Docked bar: what's ready and what it cost, or what just happened. On phones the main action sits in it. -->
    <template v-if="posts.length">
      <div class="h-14 max-md:h-[120px]" aria-hidden="true" />
      <footer class="fixed inset-x-0 bottom-0 z-20 border-t border-line bg-sidebar max-md:bottom-[calc(61px+env(safe-area-inset-bottom))] md:left-[240px]">
        <div class="mx-auto flex max-w-[1240px] items-center gap-4 px-4 py-2.5 text-small max-md:flex-col max-md:items-stretch max-md:gap-2.5 md:px-6 lg:px-8">
          <span class="tnum min-w-0 flex-1 wrap-anywhere" :class="notice?.bad ? 'text-bad' : 'text-fg-2'" :role="notice?.bad ? 'alert' : 'status'">{{ notice?.text ?? bar }}</span>
          <RouterLink v-if="allSent" :to="{ name: 'calendar', query: { date: plan.start } }" class="shrink-0 font-medium text-accent hover:underline max-md:py-2">Open calendar</RouterLink>
          <button v-else type="button" class="btn btn-primary tnum w-full md:hidden" :disabled="!!job" @click="act">{{ primary }}</button>
        </div>
      </footer>
    </template>
  </template>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { api } from "../api";
import CalendarHoverCard from "../components/CalendarHoverCard.vue";
import CalendarItemLink from "../components/CalendarItemLink.vue";
import Drawer from "../components/Drawer.vue";
import Dropdown from "../components/Dropdown.vue";
import Icon from "../components/Icon.vue";
import InstagramIcon from "../components/InstagramIcon.vue";
import NewPostMenu from "../components/NewPostMenu.vue";
import StatusBar from "../components/StatusBar.vue";
import IconButton from "../components/IconButton.vue";
import PlanWeekDrawer from "../components/PlanWeekDrawer.vue";
import ScheduleDrawer from "../components/ScheduleDrawer.vue";
import { useSkeleton } from "../composables/useSkeleton";
import { when } from "../format";
import { calendarApi, type CalendarItem } from "../lib/calendarApi";
import { addDays, addMonths, clock, dayKey, daysFrom, monthGrid, parseDay, sameTimeOn, startOfMonth, startOfWeek } from "../lib/calendarDays";
import { instagramApi } from "../lib/instagramApi";
import { useHoverCard } from "../lib/hoverCard";
import { useAppStore } from "../stores/app";
import EmptyState from "../components/EmptyState.vue";
import NoPage from "../components/NoPage.vue";

/**
 * Everything going out on the selected Page: movies and photo posts by day (Figma 39). Month or week on larger
 * screens, a list by day on phones. The super admin drags a scheduled photo post to another day, or moves it from the
 * day's drawer; a Reel that waits for Instagram moves the same way (Figma 103 B). Movies stay put: Facebook documents no way to change the time of a video it already holds.
 */
const store = useAppStore();
const route = useRoute();
const router = useRouter();
const page = computed(() => store.selectedPage);

const MIN_LEAD_MS = 11 * 60_000;
const MAX_AHEAD_MS = 29 * 24 * 3600_000; // as on the server (facebook/scheduleWindow.ts)
const canSchedule = (t: Date) => t.getTime() >= Date.now() + MIN_LEAD_MS && t.getTime() <= Date.now() + MAX_AHEAD_MS;

// ---- What's on screen: kept in the address, so Back from a post returns here ----
const phoneQuery = matchMedia("(max-width: 767px)");
const isPhone = ref(phoneQuery.matches);
const onPhone = () => (isPhone.value = phoneQuery.matches);
onMounted(() => phoneQuery.addEventListener("change", onPhone));
onBeforeUnmount(() => phoneQuery.removeEventListener("change", onPhone));

const today = ref(new Date());
const anchor = computed(() => parseDay(route.query.date) ?? addDays(today.value, 0));
const view = computed<"month" | "week">(() => (route.query.view === "week" && !isPhone.value ? "week" : "month"));
function go(o: { date?: Date; view?: "month" | "week" }) {
  const v = o.view ?? (route.query.view === "week" ? "week" : "month");
  const d = o.date ?? anchor.value;
  void router.replace({ query: { ...(v === "week" ? { view: v } : {}), ...(dayKey(d) === dayKey(today.value) ? {} : { date: dayKey(d) }) } });
}
const step = (n: 1 | -1) => go({ date: view.value === "week" ? addDays(anchor.value, 7 * n) : addMonths(startOfMonth(anchor.value), n) });

const days = computed(() => (view.value === "week" ? daysFrom(startOfWeek(anchor.value), 7) : monthGrid(anchor.value)));
const monthName = (d: Date, year = true) => d.toLocaleDateString(undefined, { month: "long", ...(year ? { year: "numeric" } : {}) });
const rangeLabel = computed(() => {
  if (view.value === "month") return monthName(anchor.value);
  const [a, b] = [days.value[0]!, days.value[6]!];
  const f = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", year: "numeric" });
  return f.formatRange(a, b);
});
const weekday = (d: Date, o: "short" | "narrow" = "short") => d.toLocaleDateString(undefined, { weekday: o });
const isToday = (d: Date) => dayKey(d) === dayKey(today.value);
const isPast = (d: Date) => dayKey(d) < dayKey(today.value);
const tooFar = (d: Date) => d.getTime() > Date.now() + MAX_AHEAD_MS;

// ---- Data ----
const items = ref<CalendarItem[]>([]);
const best = ref<string[]>([]);
const loaded = ref(false);
const error = ref<string | null>(null);
const skeleton = useSkeleton(() => !loaded.value && !error.value);
let running: AbortController | null = null;
/** `quiet` keeps what's shown while it reads again. */
async function load(quiet = false) {
  if (!page.value) return;
  running?.abort();
  const mine = (running = new AbortController());
  if (!quiet) {
    loaded.value = false;
    items.value = [];
    best.value = [];
  }
  error.value = null;
  try {
    const r = await calendarApi.items(page.value.id, days.value[0]!, addDays(days.value.at(-1)!, 1), mine.signal);
    if (mine.signal.aborted) return;
    items.value = r.items;
    best.value = r.best;
    loaded.value = true;
  } catch (e) {
    if (mine.signal.aborted) return;
    if (!quiet) error.value = e instanceof Error ? e.message : String(e);
  }
}
watch([() => page.value?.id, () => `${dayKey(days.value[0]!)} ${days.value.length}`], () => {
  notice.value = null;
  openDay.value = null;
  void load();
});
onMounted(() => load());
// Coming back to the tab: the day may have changed, and posts may have gone out.
const onVisible = () => {
  if (document.hidden || move.value) return;
  today.value = new Date();
  void load(true);
};
onMounted(() => document.addEventListener("visibilitychange", onVisible));
onBeforeUnmount(() => {
  document.removeEventListener("visibilitychange", onVisible);
  running?.abort();
});

/** Items by day; one being moved already sits at its new time. */
const byDay = computed(() => {
  const map = new Map<string, CalendarItem[]>();
  const m = move.value;
  const list = items.value.map((i) => (m && i.id === m.id ? { ...i, at: m.to } : i)).sort((a, b) => a.at.localeCompare(b.at));
  for (const i of list) {
    const k = dayKey(new Date(i.at));
    map.set(k, [...(map.get(k) ?? []), i]);
  }
  return map;
});
const on = (d: Date) => byDay.value.get(dayKey(d)) ?? [];
const bestOn = computed(() => new Map(best.value.map((at) => [dayKey(new Date(at)), at])));
const nothing = computed(() => loaded.value && !days.value.some((d) => (view.value === "week" || d.getMonth() === anchor.value.getMonth()) && on(d).length));

const KIND = { movie: "Movie", photo: "Photo post", instagram: "Instagram Reel" } as const;
const STATE = { posted: "Posted", failed: "Failed", sending: "Uploading" } as const;
const meta = (i: CalendarItem) => `${clock(i.at)} · ${KIND[i.kind]}${i.state === "scheduled" ? "" : ` · ${STATE[i.state]}`}`;
const tone = (i: CalendarItem) => (i.state === "failed" ? "text-bad" : i.state === "posted" ? "text-fg-3" : "text-fg");

// ---- An entry up close, on hover or focus ----
const peek = useHoverCard<CalendarItem>();
const play = (i: CalendarItem, signal: AbortSignal) => calendarApi.play(page.value!.id, i, store.isOwner, signal);
watch([items, view, () => route.query.date], peek.close); // the entry under the pointer may be gone

// ---- New post on a day ----
const canAdd = (d: Date) => store.isOwner && !isPast(d) && !tooFar(d);
/** A day's best free time, or 8 PM when it's free, for a draft started on that day; its Schedule drawer opens on it. */
function atFor(d?: Date) {
  if (!d) return undefined;
  const evening = new Date(d.getFullYear(), d.getMonth(), d.getDate(), 20);
  return bestOn.value.get(dayKey(d)) ?? (canSchedule(evening) ? evening.toISOString() : undefined);
}

const planning = ref(false);

// ---- Moving a scheduled photo post ----
const notice = ref<{ text: string; bad?: boolean; undo?: { item: CalendarItem; to: string } } | null>(null);
/** The move being worked on: one at a time. */
const move = ref<{ id: string; from: string; to: string } | null>(null);
const canMove = (i: CalendarItem) => store.isOwner && i.kind !== "movie" && i.state === "scheduled" && !move.value && (i.kind === "photo" || Date.parse(i.at) > Date.now());

async function moveTo(item: CalendarItem, to: string, undone = false) {
  const from = item.at;
  move.value = { id: item.id, from, to };
  notice.value = { text: `Moving “${item.title}”…` };
  try {
    const at = await calendarApi.move(page.value!.id, item, to);
    const moved = { ...item, at };
    items.value = items.value.map((i) => (i.id === item.id ? moved : i));
    notice.value = { text: `Moved “${item.title}” to ${when(at)}`, undo: undone ? undefined : { item: moved, to: from } };
  } catch (e) {
    const why = e instanceof Error ? e.message : String(e);
    notice.value = { text: `“${item.title}” kept ${when(from)}. ${why}`, bad: true };
    throw e;
  } finally {
    move.value = null;
    void load(true);
  }
}

const dragged = ref<CalendarItem | null>(null);
const over = ref<string | null>(null);
const accepts = (d: Date) => !!dragged.value && canSchedule(sameTimeOn(d, dragged.value.at));
function onDragStart(e: DragEvent, i: CalendarItem) {
  peek.close();
  if (!canMove(i)) return e.preventDefault();
  e.dataTransfer!.effectAllowed = "move";
  e.dataTransfer!.setData("text/plain", i.title);
  dragged.value = i;
}
function onDragOver(e: DragEvent, d: Date) {
  if (!accepts(d)) {
    over.value = null;
    return;
  }
  e.preventDefault();
  e.dataTransfer!.dropEffect = "move";
  over.value = dayKey(d);
}
function onDrop(e: DragEvent, d: Date) {
  const i = dragged.value;
  const ok = accepts(d);
  endDrag();
  if (!i || !ok) return;
  e.preventDefault();
  const to = sameTimeOn(d, i.at).toISOString();
  if (to !== i.at) void moveTo(i, to).catch(() => undefined); // the bar says why
}
function endDrag() {
  dragged.value = null;
  over.value = null;
}
/** Where the moving post came from: an empty dashed slot until Facebook answers. */
const leftFrom = (d: Date) => !!move.value && dayKey(new Date(move.value.from)) === dayKey(d) && dayKey(new Date(move.value.to)) !== dayKey(d);

// ---- One day, opened ----
const openDay = ref<Date | null>(null);
const dayTitle = (d: Date) => d.toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" });
const picking = ref<CalendarItem | null>(null);
/** The drawer keeps showing its content while it slides away. */
const pickedId = ref("");
const pickedTimes = ref<(() => ReturnType<typeof instagramApi.times>) | undefined>();
function pickTime(i: CalendarItem) {
  openDay.value = null;
  picking.value = i;
  pickedId.value = i.id;
  const pageId = page.value!.id;
  pickedTimes.value = i.video ? () => instagramApi.times(pageId) : undefined;
}

// ---- Phone: a strip of the month's days, and the list from the chosen day on ----
const stripDays = computed(() => days.value.filter((d) => d.getMonth() === anchor.value.getMonth()));
const listDays = computed(() => stripDays.value.filter((d) => dayKey(d) >= dayKey(anchor.value) && on(d).length));
const listTitle = (d: Date) => (isToday(d) ? "Today" : d.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" }));
const strip = ref<HTMLElement | null>(null);
watch(
  [strip, () => dayKey(anchor.value)],
  async () => {
    await nextTick();
    const el = strip.value?.querySelector<HTMLElement>("[aria-pressed=true]");
    if (el && strip.value) strip.value.scrollLeft = el.offsetLeft - (strip.value.clientWidth - el.offsetWidth) / 2;
  },
  { flush: "post" },
);
const monthOptions = computed(() => {
  const list = Array.from({ length: 14 }, (_, i) => addMonths(startOfMonth(today.value), i - 12));
  if (!list.some((d) => dayKey(d) === dayKey(startOfMonth(anchor.value)))) list.push(startOfMonth(anchor.value));
  return list.sort((a, b) => +b - +a).map((d) => ({ value: dayKey(d), label: monthName(d) }));
});
const phoneMonth = computed({
  get: () => dayKey(startOfMonth(anchor.value)),
  set: (v) => {
    const d = parseDay(v)!;
    go({ date: d.getMonth() === today.value.getMonth() && d.getFullYear() === today.value.getFullYear() ? today.value : d });
  },
});
</script>

<template>
  <header class="mb-5 flex items-center gap-3 max-md:mb-3" :class="{ 'flex-wrap': !isPhone }">
    <h1 class="flex-1 text-page font-semibold">Calendar</h1>
    <Dropdown v-if="isPhone" v-model="phoneMonth" :options="monthOptions" label="Month" />
    <template v-else>
      <div class="flex h-9 divide-x divide-line-strong rounded-md border border-line-strong">
        <button type="button" class="grid w-8 place-items-center rounded-l-md text-fg-2 hover:bg-hover hover:text-fg" :aria-label="view === 'week' ? 'Previous week' : 'Previous month'" @click="step(-1)">
          <Icon name="chevron-left" :size="14" />
        </button>
        <button type="button" class="tnum min-w-[136px] px-3 text-small font-medium hover:bg-hover" title="Go to today" @click="go({ date: today })">
          <span aria-live="polite">{{ rangeLabel }}</span>
        </button>
        <button type="button" class="grid w-8 place-items-center rounded-r-md text-fg-2 hover:bg-hover hover:text-fg" :aria-label="view === 'week' ? 'Next week' : 'Next month'" @click="step(1)">
          <Icon name="chevron-right" :size="14" />
        </button>
      </div>
      <div role="group" aria-label="View" class="flex h-9 divide-x divide-line-strong overflow-hidden rounded-md border border-line-strong">
        <button
          v-for="v in ['month', 'week'] as const"
          :key="v"
          type="button"
          class="px-3 text-small font-medium capitalize outline-offset-[-2px]"
          :class="view === v ? 'bg-hover text-fg' : 'text-fg-2 hover:text-fg'"
          :aria-pressed="view === v"
          @click="go({ view: v })"
        >
          {{ v }}
        </button>
      </div>
      <template v-if="store.isOwner">
        <button type="button" class="btn btn-primary !h-9" :disabled="!page" @click="planning = true">Plan a week</button>
      </template>
    </template>
  </header>

  <p v-if="!page && !store.batchesLoaded" class="border-y border-line py-6 text-small text-fg-3">Loading…</p>
  <NoPage v-else-if="!page" />
  <p v-else-if="error" role="alert" class="flex items-center gap-3 border-y border-line py-6 text-small text-fg-2">
    Couldn't load the calendar.
    <button type="button" class="font-medium text-accent hover:underline max-md:min-h-[44px]" @click="load()">Try again</button>
  </p>

  <!-- Phones: a list by day -->
  <template v-else-if="isPhone">
    <div ref="strip" class="relative -mx-4 flex gap-1 overflow-x-auto border-b border-line px-4 pb-3 [scrollbar-width:none]" role="group" aria-label="Days">
      <button
        v-for="d in stripDays"
        :key="dayKey(d)"
        type="button"
        class="tnum flex h-[56px] w-[46px] shrink-0 flex-col items-center justify-center rounded-lg"
        :class="dayKey(d) === dayKey(anchor) ? 'bg-accent-soft text-accent' : isToday(d) ? 'text-accent' : isPast(d) ? 'text-fg-3' : 'text-fg'"
        :aria-pressed="dayKey(d) === dayKey(anchor)"
        :aria-label="`${dayTitle(d)}, ${on(d).length} ${on(d).length === 1 ? 'post' : 'posts'}`"
        @click="go({ date: d })"
      >
        <span class="text-[11px] leading-4 opacity-80">{{ weekday(d, "narrow") }}</span>
        <span class="text-[17px] leading-5 font-medium">{{ d.getDate() }}</span>
        <span class="mt-0.5 size-1 rounded-full" :class="on(d).length ? 'bg-current' : ''" aria-hidden="true" />
      </button>
    </div>
    <div v-if="skeleton" role="status" aria-label="Loading the calendar…">
      <div v-for="i in 4" :key="i" class="flex items-center gap-3 border-b border-line py-3"><span class="bone size-12 rounded-md" /><span class="flex-1"><span class="bone h-4 w-2/3" /><span class="bone mt-2 h-3 w-1/3" /></span></div>
    </div>
    <template v-else-if="loaded">
      <section v-for="d in listDays" :key="dayKey(d)" :aria-label="dayTitle(d)">
        <h2 class="pt-4 pb-1 text-small font-medium text-fg-2">{{ listTitle(d) }}</h2>
        <ul class="divide-y divide-line border-b border-line">
          <li v-for="i in on(d)" :key="i.id" class="flex items-center">
            <CalendarItemLink :item="i" class="flex min-h-[64px] min-w-0 flex-1 items-center gap-3 py-2">
              <img v-if="i.thumb" :src="i.thumb" alt="" loading="lazy" class="size-12 shrink-0 rounded-md bg-black object-cover" />
              <span v-else class="grid size-12 shrink-0 place-items-center rounded-md bg-raised text-fg-3"><Icon :name="i.kind === 'photo' ? 'image' : 'film'" :size="20" /></span>
              <span class="min-w-0 flex-1">
                <span class="block truncate text-[16px] leading-6" :class="tone(i)">{{ i.title }}</span>
                <span class="tnum flex items-center gap-1.5 text-small text-fg-3"><InstagramIcon v-if="i.kind === 'instagram'" /><span class="truncate">{{ meta(i) }}</span></span>
              </span>
            </CalendarItemLink>
            <button v-if="canMove(i)" type="button" class="grid size-[44px] shrink-0 place-items-center text-fg-3" :aria-label="`Move ${i.title}`" @click="pickTime(i)"><Icon name="clock" :size="20" /></button>
          </li>
        </ul>
      </section>
      <!-- No button: New post is in the bar below. -->
      <EmptyState v-if="!listDays.length" graphic="calendar" :title="`Nothing${stripDays.some((d) => on(d).length) ? ' more' : ''} planned in ${monthName(anchor, false)}`" text="Give a movie or post a time and it appears on its day." />
    </template>
    <div v-if="store.isOwner" class="h-[72px]" aria-hidden="true" />
  </template>

  <!-- Month and week -->
  <div v-else class="overflow-x-auto pb-px">
    <div class="min-w-[840px]" :aria-busy="!loaded">
      <div v-if="view === 'month'" class="grid grid-cols-7 pb-2 text-cap text-fg-3" aria-hidden="true">
        <span v-for="d in days.slice(0, 7)" :key="dayKey(d)" class="px-2">{{ weekday(d) }}</span>
      </div>
      <ul class="grid grid-cols-7 border-t border-l border-line" :aria-label="rangeLabel">
        <li
          v-for="(d, n) in days"
          :key="dayKey(d)"
          class="group/day relative min-w-0 border-r border-b border-line p-1.5 transition-colors"
          :class="[
            view === 'week' ? 'min-h-[336px]' : 'min-h-[108px]',
            over === dayKey(d) ? 'bg-accent-soft outline-1 -outline-offset-1 outline-accent' : dragged && !accepts(d) ? 'opacity-40' : '',
          ]"
          :aria-label="dayTitle(d)"
          @dragover="onDragOver($event, d)"
          @dragleave="over === dayKey(d) && !($event.currentTarget as HTMLElement).contains($event.relatedTarget as Node | null) && (over = null)"
          @drop="onDrop($event, d)"
        >
          <component
            :is="on(d).length ? 'button' : 'span'"
            :type="on(d).length ? 'button' : undefined"
            class="tnum relative z-10 inline-block rounded-sm px-1 text-cap"
            :class="[
              isToday(d) ? 'font-semibold text-accent' : (view === 'month' && d.getMonth() !== anchor.getMonth()) || tooFar(d) ? 'text-fg-3' : 'text-fg-2',
              { 'hover:bg-hover hover:text-fg': on(d).length },
            ]"
            :aria-label="on(d).length ? `Open ${dayTitle(d)}` : undefined"
            :aria-current="isToday(d) ? 'date' : undefined"
            @click="on(d).length && (openDay = d)"
            >{{ view === "week" ? `${weekday(d)} ${d.getDate()}` : d.getDate() }}</component
          >

          <div v-if="skeleton && (n * 5) % 7 < 3" class="mt-1.5 px-1" aria-hidden="true"><span class="bone w-full" :class="view === 'week' ? 'aspect-[3/2]' : 'h-4'" /></div>
          <span v-if="leftFrom(d)" class="mt-1 block h-6 rounded-md border border-dashed border-line-strong" aria-hidden="true" />

          <ul v-if="on(d).length" class="fade-in" :class="view === 'week' ? 'mt-1 space-y-2.5' : 'mt-0.5'">
            <li v-for="i in view === 'week' || on(d).length <= 2 ? on(d) : on(d).slice(0, 2)" :key="i.id">
              <CalendarItemLink
                :item="i"
                :draggable="canMove(i)"
                class="block rounded-md outline-offset-[-1px] hover:bg-hover"
                :class="[
                  view === 'week' ? 'p-1' : 'flex h-7 items-center gap-1.5 px-1',
                  { 'cursor-grab active:cursor-grabbing': canMove(i), 'opacity-40': dragged?.id === i.id, 'outline-1 outline-accent': move?.id === i.id },
                ]"
                v-bind="peek.bind(i)"
                @dragstart="onDragStart($event, i)"
                @dragend="endDrag"
              >
                <template v-if="view === 'week'">
                  <img v-if="i.thumb" :src="i.thumb" alt="" loading="lazy" draggable="false" class="aspect-[3/2] w-full rounded-sm bg-black object-cover object-top" :class="{ 'opacity-60': i.state === 'posted' }" />
                  <span v-else class="grid aspect-[3/2] w-full place-items-center rounded-sm bg-raised text-fg-3"><Icon :name="i.kind === 'photo' ? 'image' : 'film'" :size="20" /></span>
                  <span class="tnum mt-1 flex items-center gap-1.5 text-cap" :class="i.state === 'failed' ? 'text-bad' : 'text-fg-3'"><InstagramIcon v-if="i.kind === 'instagram'" />{{ i.state === "failed" ? "Failed" : clock(i.at) }}</span>
                  <span class="block truncate text-small" :class="tone(i)">{{ i.title }}</span>
                </template>
                <template v-else>
                  <img v-if="i.thumb" :src="i.thumb" alt="" loading="lazy" draggable="false" class="h-3.5 w-[18px] shrink-0 rounded-[2px] bg-black object-cover" />
                  <Icon v-else :name="i.kind === 'photo' ? 'image' : 'film'" :size="14" class="mx-0.5 text-fg-3" />
                  <InstagramIcon v-if="i.kind === 'instagram'" :size="12" />
                  <span class="tnum shrink-0 text-[11px]" :class="i.state === 'failed' ? 'text-bad' : 'text-fg-3'">{{ i.state === "failed" ? "Failed" : clock(i.at) }}</span>
                  <span class="min-w-0 truncate text-cap" :class="tone(i)">{{ i.title }}</span>
                </template>
                <span class="sr-only">{{ KIND[i.kind] }}{{ i.state === "scheduled" ? "" : `, ${STATE[i.state]}` }}{{ i.photos > 1 ? `, ${i.photos} photos` : "" }}</span>
              </CalendarItemLink>
            </li>
          </ul>
          <button v-if="view === 'month' && on(d).length > 2" type="button" class="tnum rounded-sm px-1 text-cap font-medium text-accent hover:underline" :aria-label="`${on(d).length - 2} more on ${dayTitle(d)}`" @click="openDay = d">
            More… {{ on(d).length - 2 }}
          </button>

          <NewPostMenu
            v-if="loaded && !on(d).length && canAdd(d) && !dragged && !leftFrom(d)"
            :at="atFor(d)"
            class="absolute inset-0 flex items-start px-2.5 pt-7 text-left text-cap font-medium text-accent opacity-0 outline-offset-[-2px] hover:bg-surface hover:opacity-100 focus-visible:opacity-100 aria-expanded:opacity-100"
            :aria-label="`New post on ${dayTitle(d)}`"
          >
            <span>+ New post<span v-if="bestOn.get(dayKey(d))" class="tnum block font-normal text-fg-2">Best time {{ clock(bestOn.get(dayKey(d))!) }}</span></span>
          </NewPostMenu>
        </li>
      </ul>
    </div>
  </div>

  <!-- Docked bar: the last move, or that nothing is planned. On phones it sits above the New post button. -->
  <StatusBar v-if="page && !error && (notice || (nothing && !isPhone))" :above="store.isOwner ? 'tabs-and-actions' : 'tabs'">
    <span class="min-w-0 flex-1 text-small wrap-anywhere" :class="notice?.bad ? 'text-bad' : 'text-fg-2'" :role="notice?.bad ? 'alert' : 'status'">{{ notice?.text ?? `Nothing planned for ${view === "week" ? "this week" : monthName(anchor, false)}.` }}</span>
    <button v-if="notice?.undo" type="button" class="shrink-0 text-small font-medium text-accent hover:underline max-md:min-h-[44px]" @click="moveTo(notice.undo.item, notice.undo.to, true).catch(() => undefined)">Undo</button>
    <button v-if="notice?.bad" type="button" class="shrink-0 hover:text-fg max-md:grid max-md:size-[44px] max-md:place-items-center" aria-label="Dismiss" @click="notice = null"><Icon name="x" /></button>
  </StatusBar>
  <div v-if="isPhone && store.isOwner && page" class="fixed inset-x-0 bottom-[calc(61px+env(safe-area-inset-bottom))] z-20 flex gap-2 border-t border-line bg-sidebar px-4 py-3">
    <NewPostMenu class="btn btn-secondary min-w-0 flex-1" :at="atFor(canAdd(anchor) ? anchor : undefined)">{{ canAdd(anchor) && !isToday(anchor) ? `Post on ${listTitle(anchor)}` : "New post" }}</NewPostMenu>
    <button type="button" class="btn btn-primary min-w-0 flex-1" @click="planning = true">Plan a week</button>
  </div>

  <CalendarHoverCard :item="peek.item.value" :anchor="peek.anchor.value" :open="peek.open.value" :meta="peek.item.value ? meta(peek.item.value) : ''" :play="play" />

  <Drawer :open="!!openDay" :title="openDay ? dayTitle(openDay) : ''" @close="openDay = null">
    <ul v-if="openDay" class="-mt-2 divide-y divide-line">
      <li v-for="i in on(openDay)" :key="i.id" class="flex items-center gap-1">
        <CalendarItemLink :item="i" class="flex min-w-0 flex-1 items-center gap-3 rounded-md py-2.5 hover:bg-hover" v-bind="peek.bind(i)">
          <img v-if="i.thumb" :src="i.thumb" alt="" class="size-10 shrink-0 rounded-sm bg-black object-cover" />
          <span v-else class="grid size-10 shrink-0 place-items-center rounded-sm bg-surface text-fg-3"><Icon :name="i.kind === 'photo' ? 'image' : 'film'" /></span>
          <span class="min-w-0 flex-1">
            <span class="block truncate text-small font-medium" :class="tone(i)">{{ i.title }}</span>
            <span class="tnum flex items-center gap-1.5 text-cap text-fg-3"><InstagramIcon v-if="i.kind === 'instagram'" /><span class="truncate">{{ meta(i) }}</span></span>
          </span>
        </CalendarItemLink>
        <IconButton v-if="canMove(i)" :label="`Move ${i.title.length > 24 ? 'this post' : i.title}`" align="end" @click="pickTime(i)"><Icon name="clock" /></IconButton>
      </li>
    </ul>
    <template v-if="openDay && canAdd(openDay)" #footer>
      <NewPostMenu class="btn btn-secondary max-md:w-full" :at="atFor(openDay)">New post on this day</NewPostMenu>
    </template>
  </Drawer>
  <PlanWeekDrawer v-if="page && store.isOwner" :open="planning" :page-id="page.id" :day="anchor" @close="planning = false" />
  <ScheduleDrawer v-if="pickedId" :open="!!picking" :post-id="pickedId" :times="pickedTimes" title="Move post" verb="Move to" :suggested="picking?.at" :submit="(to) => moveTo(picking!, to)" @close="picking = null" />
</template>

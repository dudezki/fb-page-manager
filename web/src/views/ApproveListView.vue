<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { ApiError } from "../api";
import EmptyState from "../components/EmptyState.vue";
import Icon from "../components/Icon.vue";
import SkeletonRegion from "../components/SkeletonRegion.vue";
import BoneLine from "../components/skeletons/BoneLine.vue";
import { useSkeleton } from "../composables/useSkeleton";
import { aiIntegrationsApi, type VideoList, type VideoRow } from "../lib/aiIntegrations";
import { isAway, onBack } from "../lib/attention";

/**
 * Several videos an AI app asked for at once (Figma 109, D): one row each, one yes for all. Where the link on the
 * app's card leads, and the only place to answer when the connection keeps approvals to Page Manager.
 * The same page shows a list of scheduled posts to delete (Figma 109, F), with its button in the danger colour.
 */
const props = defineProps<{ id: string }>();

const list = ref<VideoList | null>(null);
const state = ref<"loading" | "ready" | "gone" | "error">("loading");
const skeleton = useSkeleton(() => state.value === "loading");
const busy = ref<"approve" | "decline" | "stop" | "retry" | null>(null);
const error = ref<string | null>(null);
/** Videos the person leaves out of the yes, the row that is open, and whether the rest is unfolded. */
const out = ref<string[]>([]);
const opened = ref<string | null>(null);
const unfolded = ref(false);
const unseen = ref<string[]>([]);

async function load() {
  try {
    list.value = await aiIntegrationsApi.list(props.id);
    state.value = "ready";
  } catch (e) {
    if (!list.value) state.value = e instanceof ApiError && e.status === 404 ? "gone" : "error";
  }
}
async function answer(what: "approve" | "decline" | "stop" | "retry") {
  if (busy.value) return;
  busy.value = what;
  error.value = null;
  try {
    list.value = await aiIntegrationsApi.answerList(props.id, what, out.value);
    out.value = [];
    opened.value = null;
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
    if (e instanceof ApiError && e.status === 409) void load(); // something changed meanwhile: show it
  } finally {
    busy.value = null;
  }
}

const asking = computed(() => list.value?.phase === "asking");
const deleting = computed(() => !!list.value?.deleting);
const verb = computed(() => (deleting.value ? "Delete" : list.value?.scheduling ? "Schedule" : "Post"));
const count = (n: number) => (deleting.value ? (n === 1 ? "1 scheduled post" : `${n} scheduled posts`) : n === 1 ? "1 video" : `${n} videos`);
const left = computed(() => list.value?.rows.filter((r) => r.state === "waiting" && !out.value.includes(r.id)).length ?? 0);
const cant = computed(() => list.value?.rows.filter((r) => r.state === "cant").length ?? 0);
const clock = (iso: string) => new Date(iso).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
const title = computed(() => {
  const l = list.value!;
  return asking.value ? `${l.app} wants to ${verb.value.toLowerCase()} ${count(l.rows.length - out.value.length)}` : l.title;
});
const sub = computed(() => [list.value!.places, out.value.length ? `${out.value.length} left out` : "", `asked at ${clock(list.value!.createdAt)}`].filter(Boolean).join(" · "));
const lead = computed(() => {
  const l = list.value!.lead;
  return l && { ...l, strong: l.strong && l.at ? `${l.strong} ${clock(l.at)}.` : l.strong };
});
/** A thumbnail that can't be shown: nobody approves what they can't see. */
const blind = computed(() => unseen.value.some((id) => !out.value.includes(id)));
const main = computed(() => {
  const l = list.value!;
  if (l.phase === "asking") return { what: "approve" as const, label: cant.value ? `${verb.value} the other ${left.value}` : `${verb.value} ${count(left.value)}`, off: !left.value || blind.value };
  if (l.phase === "stopped") return { what: "approve" as const, label: `${verb.value} the other ${l.waiting}`, off: blind.value };
  if (l.phase === "posting" && l.stoppable) return { what: "stop" as const, label: "Stop the rest", off: false };
  if (l.phase === "settled" && l.failed) return { what: "retry" as const, label: `Try ${l.failed} again`, off: false };
  return null;
});
const shown = computed(() => (unfolded.value ? list.value!.rows : list.value!.rows.slice(0, list.value!.show)));
const hidden = computed(() => list.value!.rows.length - shown.value.length);

/** "Today 6:00 PM", "Sat 9:00 AM". */
function stamp(iso: string) {
  const d = new Date(iso);
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((day(d) - day(new Date())) / 86_400_000);
  const name = days === 0 ? "Today" : days === 1 ? "Tomorrow" : days > 1 && days < 7 ? d.toLocaleDateString(undefined, { weekday: "short" }) : d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
  return `${name} ${clock(iso)}`;
}
const subOf = (r: VideoRow) => [r.page, r.state === "failed" || r.state === "unknown" ? r.reason : r.kind].filter(Boolean).join(" · ");
const opens = (r: VideoRow) => asking.value || r.state === "failed" || r.state === "unknown" || r.state === "cant";
const sending = computed(() => (deleting.value ? "Deleting…" : list.value?.scheduling ? "Scheduling…" : "Posting…"));
function leaveOut(id: string) {
  out.value.push(id);
  opened.value = null;
}

let timer: number | undefined;
let stopOnBack = () => {};
const tick = () => {
  timer = window.setTimeout(async () => {
    if (!isAway() && !busy.value) await load();
    tick();
  }, list.value?.phase === "posting" ? 5_000 : 15_000);
};
onMounted(() => {
  void load().then(tick);
  stopOnBack = onBack(() => void load());
});
onBeforeUnmount(() => {
  window.clearTimeout(timer);
  stopOnBack();
});
</script>

<template>
  <div class="pt-6 max-md:px-4 max-md:pt-4">
    <h1 class="text-page font-semibold md:border-b md:border-line md:px-4 md:pb-4 lg:px-6">Waiting for you</h1>
    <SkeletonRegion v-if="skeleton" label="Loading the list…" class="py-4 md:px-4 lg:px-6">
      <BoneLine :line="20" class="w-72 max-w-full" />
      <BoneLine :line="18" class="mt-2 w-56 max-w-full" />
      <span v-for="n in 4" :key="n" class="mt-4 flex items-center gap-3">
        <span class="bone block h-12 w-[27px] rounded-sm" />
        <span class="flex-1"><BoneLine :line="18" class="w-48 max-w-full" /><BoneLine :line="16" class="mt-1 w-32" /></span>
      </span>
    </SkeletonRegion>
    <p v-else-if="state === 'error'" role="alert" class="flex items-center gap-3 py-6 text-small text-fg-2 md:px-4 lg:px-6">
      Couldn't load this list.
      <button type="button" class="font-medium text-accent hover:underline max-md:min-h-11" @click="load">Try again</button>
    </p>
    <EmptyState v-else-if="state === 'gone'" graphic="done" title="Nothing to answer here" text="This list is gone, or belongs to another workspace.">
      <RouterLink :to="{ name: 'ai-integrations' }" class="btn btn-secondary">AI integrations</RouterLink>
    </EmptyState>
    <section v-else-if="list" class="fade-in" aria-labelledby="list-h">
      <div class="py-4 md:px-4 lg:px-6">
        <h2 id="list-h" class="tnum text-body font-medium text-fg max-md:text-[17px] max-md:leading-[22px]">{{ title }}</h2>
        <p class="tnum mt-0.5 text-small text-fg-3">{{ sub }}</p>
        <p v-if="lead" class="tnum mt-3 text-body wrap-anywhere text-fg-2" role="status">
          <strong v-if="lead.strong" class="font-semibold" :class="lead.tone === 'ok' ? 'text-ok' : lead.tone === 'warn' ? 'text-warn' : lead.tone === 'bad' ? 'text-bad' : 'text-fg'">{{ lead.strong }}</strong>
          {{ lead.text }}
        </p>
      </div>

      <ul class="border-t border-line">
        <li v-for="r in shown" :key="r.id" class="min-w-0 border-b border-line">
          <div class="flex min-h-16 items-center gap-3 md:px-4 lg:px-6">
            <component
              :is="out.includes(r.id) ? 'div' : opens(r) ? 'button' : r.url ? 'a' : 'div'"
              :type="!out.includes(r.id) && opens(r) ? 'button' : undefined"
              :href="!out.includes(r.id) && !opens(r) && r.url ? r.url : undefined"
              :target="!opens(r) && r.url ? '_blank' : undefined"
              :rel="!opens(r) && r.url ? 'noopener' : undefined"
              :aria-expanded="!out.includes(r.id) && opens(r) ? opened === r.id : undefined"
              class="group flex min-w-0 flex-1 items-center gap-3 rounded-sm py-2 text-left"
              @click="!out.includes(r.id) && opens(r) && (opened = opened === r.id ? null : r.id)"
            >
              <img
                v-if="r.thumb && !unseen.includes(r.id)"
                :src="aiIntegrationsApi.thumbnail(list.id, r.id)"
                alt=""
                class="h-12 w-[27px] shrink-0 rounded-sm bg-raised object-cover"
                :class="{ 'opacity-45': out.includes(r.id) || r.state === 'cant' }"
                @error="unseen.push(r.id)"
              />
              <span v-else-if="!deleting" class="block h-12 w-[27px] shrink-0 rounded-sm bg-raised" :class="{ 'opacity-45': out.includes(r.id) || r.state === 'cant' }" />
              <span class="min-w-0 flex-1" :class="{ 'opacity-45': out.includes(r.id) || r.state === 'cant' }">
                <span class="block truncate text-body font-medium text-fg group-hover:underline">{{ r.title }}</span>
                <span class="block truncate text-small text-fg-3">{{ subOf(r) }}</span>
              </span>
              <span v-if="out.includes(r.id)" />
              <span v-else-if="r.mark" class="flex shrink-0 items-center gap-1.5 text-small whitespace-nowrap" :class="r.mark.tone === 'warn' ? 'text-warn' : r.mark.tone === 'bad' ? 'text-bad' : 'text-fg-2'">
                <Icon v-if="r.mark.tone !== 'plain'" :name="r.mark.tone === 'warn' ? 'alert' : 'x'" :size="14" />{{ r.mark.text }}
              </span>
              <span v-else-if="unseen.includes(r.id) && (asking || list.phase === 'stopped')" class="flex shrink-0 items-center gap-1.5 text-small whitespace-nowrap text-warn"><Icon name="alert" :size="14" />Can't be shown</span>
              <span v-else-if="r.state === 'running'" class="flex shrink-0 items-center gap-2 text-small whitespace-nowrap text-fg-2"><span class="spinner" />{{ sending }}</span>
              <span v-else-if="r.state === 'done' && list.phase === 'posting'" class="shrink-0 text-ok"><Icon name="check" :size="16" /><span class="sr-only">Done</span></span>
              <span v-else-if="r.when" class="tnum shrink-0 text-small whitespace-nowrap text-fg-2">{{ stamp(r.when) }}</span>
            </component>
            <button v-if="out.includes(r.id)" type="button" class="shrink-0 text-small font-medium text-accent hover:underline max-md:min-h-11" @click="out = out.filter((id) => id !== r.id)">Put back</button>
          </div>
          <div v-if="opened === r.id && !out.includes(r.id)" class="max-w-[65ch] pb-4 md:pr-4 lg:pr-6" :class="deleting ? 'md:pl-4 lg:pl-6' : 'md:pl-[55px] lg:pl-[63px]'">
            <p v-if="r.reason && r.state !== 'waiting'" class="text-body wrap-anywhere text-fg-2">{{ r.reason }}</p>
            <p v-if="r.words" class="text-body wrap-anywhere whitespace-pre-line text-fg-2" :class="{ 'mt-2': r.reason && r.state !== 'waiting' }">{{ r.words }}</p>
            <p v-if="r.detail" class="tnum mt-1.5 text-small wrap-anywhere text-fg-3">{{ r.detail }}</p>
            <button v-if="asking && r.state === 'waiting'" type="button" class="btn btn-secondary mt-3 max-md:min-h-11" @click="leaveOut(r.id)">Leave out</button>
          </div>
        </li>
        <li v-if="hidden" class="border-b border-line">
          <button type="button" class="tnum min-h-11 w-full text-left text-body text-fg-2 hover:text-fg md:px-4 lg:px-6" @click="unfolded = true">{{ hidden }} {{ list.fold }}</button>
        </li>
      </ul>

      <div class="py-4 md:px-4 lg:px-6">
        <p v-if="asking && list.ai" class="text-small text-fg-3">{{ list.ai }}</p>
        <p v-if="blind && main?.what === 'approve'" class="mt-2 text-small text-warn">Nobody approves what they can't see. Leave out the videos whose thumbnail can't be shown, or ask {{ list.app }} to send them again.</p>
        <p v-if="error" role="alert" class="result-bad mt-2 text-small">{{ error }}</p>
        <div
          v-if="main"
          class="mt-4 flex gap-3 max-md:sticky max-md:bottom-[calc(60px+env(safe-area-inset-bottom))] max-md:z-20 max-md:-mx-4 max-md:mt-6 max-md:flex-col max-md:border-t max-md:border-line max-md:bg-sidebar/95 max-md:px-4 max-md:py-3 max-md:backdrop-blur"
        >
          <button
            type="button"
            class="btn max-md:min-h-11 max-md:justify-center"
            :class="main.what === 'stop' ? 'bg-bad-soft text-bad hover:brightness-125' : deleting ? 'bg-bad font-medium text-app hover:brightness-110' : 'btn-primary'"
            :disabled="!!busy || main.off"
            :aria-busy="busy === main.what"
            @click="answer(main.what)"
          >
            {{ main.label }}
          </button>
          <button v-if="asking" type="button" class="btn btn-ghost max-md:min-h-11 max-md:justify-center" :disabled="!!busy" @click="answer('decline')">Decline</button>
        </div>
      </div>
    </section>
  </div>
</template>

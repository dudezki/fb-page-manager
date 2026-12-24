<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useRouter } from "vue-router";
import { api, ApiError, type Character } from "../api";
import { useSkeleton } from "../composables/useSkeleton";
import { addDays, dayKey, daysFrom } from "../lib/calendarDays";
import { IMAGE_MODELS, useImageModelChoice } from "../lib/imageModels";
import { useStopGeneration } from "../lib/stopGeneration";
import { about, planModel, weekLabel, weekPlanApi, type PlanBody, type PlanSetup } from "../lib/weekPlanApi";
import AiStatus from "./AiStatus.vue";
import Drawer from "./Drawer.vue";
import AiKeyNotice from "./AiKeyNotice.vue";
import { useAiReady } from "../lib/aiReady";
import Dropdown from "./Dropdown.vue";

/**
 * Plan a week, first step (Figma 40 A, B): which week, how many posts and which character, plus wishes in plain words.
 * The AI then writes the ideas; they open on their own page. No photo is made here. `day` picks the week that holds it.
 */
const props = defineProps<{ open: boolean; pageId: string; day: Date }>();
const emit = defineEmits<{ close: [] }>();
const router = useRouter();
const aiReady = useAiReady("text", () => props.pageId);
const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

const STEER_MAX = 500; // as on the server (plan/ideas.ts)
const STEPS = ["Reading the Page's facts · step 1 of 4", "Reading what worked · step 2 of 4", "Matching ideas to your best times · step 3 of 4", "Writing captions · step 4 of 4"];

const weeks = ref<string[]>([]);
const week = ref("");
const posts = ref("5");
const characterId = ref("");
const steer = ref("");
const characters = ref<Character[] | null>(null);
const setup = ref<PlanSetup | null>(null);
const error = ref<string | null>(null);
/** Why drafting failed or that it was stopped; the form stays as it was. */
const note = ref<{ text: string; bad: boolean } | null>(null);

// Four weeks from tomorrow: as far as Facebook takes a scheduled post.
watch(
  () => props.open,
  (open) => {
    if (!open) return;
    const first = addDays(new Date(), 1);
    weeks.value = [0, 7, 14, 21].map((n) => dayKey(addDays(first, n)));
    week.value = weeks.value.find((w) => daysFrom(addDays(first, weeks.value.indexOf(w) * 7), 7).some((d) => dayKey(d) === dayKey(props.day))) ?? weeks.value[0]!;
    note.value = null;
    showPrompt.value = false;
    characters.value = null;
    void loadCharacters();
  },
);
async function loadCharacters() {
  error.value = null;
  try {
    characters.value = (await api.characters(props.pageId)).characters;
    if (!characters.value.some((c) => c.id === characterId.value)) characterId.value = characters.value[0]?.id ?? "";
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  }
}
let reading: AbortController | null = null;
async function loadSetup() {
  reading?.abort();
  const mine = (reading = new AbortController());
  setup.value = null;
  error.value = null;
  try {
    const r = await weekPlanApi.setup(props.pageId, week.value, tz, mine.signal);
    if (mine.signal.aborted) return;
    setup.value = r;
    if (r.free) posts.value = String(Math.min(r.free, Number(posts.value) || 5));
  } catch (e) {
    if (!mine.signal.aborted) error.value = e instanceof Error ? e.message : String(e);
  }
}
watch([() => props.open, week], ([open]) => open && week.value && void loadSetup(), { flush: "post" });
const retryLoad = () => {
  if (!characters.value) void loadCharacters();
  void loadSetup();
};

const ready = computed(() => !!setup.value && !!characters.value);
const skeleton = useSkeleton(() => props.open && !characters.value && !error.value);
const count = computed(() => Number(posts.value));
const weekOptions = computed(() => weeks.value.map((w) => ({ value: w, label: weekLabel(w) })));
const postOptions = computed(() => Array.from({ length: setup.value?.free || 7 }, (_, i) => ({ value: String(i + 1), label: String(i + 1) })));
const characterOptions = computed(() => (characters.value ?? []).map((c) => ({ value: c.id, label: c.name })));

// ---- What it costs: averages of what was paid before, so nothing is claimed before the first time ----
const { defaultModel } = useImageModelChoice();
const costLine = computed(() => {
  const ideas = setup.value?.ideasCostUsd;
  const photo = setup.value?.photoCostsUsd[planModel(IMAGE_MODELS.value, defaultModel.value)?.id ?? ""];
  return `Ideas only${ideas ? `, ${about(ideas)}` : ""}. Photos come after${photo ? `, ${about(photo)} each` : ""}.`;
});

// ---- The full prompt, read only when opened ----
const body = computed<PlanBody>(() => ({ start: week.value, tz, posts: count.value, characterId: characterId.value, steer: steer.value.trim() }));
const showPrompt = ref(false);
const prompt = ref("");
const promptError = ref<string | null>(null);
let promptTimer: ReturnType<typeof setTimeout> | undefined;
let promptCall: AbortController | null = null;
watch([showPrompt, body, setup], ([show], [was]) => {
  clearTimeout(promptTimer);
  promptCall?.abort();
  if (!show || !setup.value?.free || !characterId.value) return;
  promptTimer = setTimeout(async () => {
    const mine = (promptCall = new AbortController());
    promptError.value = null;
    try {
      const r = await weekPlanApi.prompt(props.pageId, body.value, mine.signal);
      if (!mine.signal.aborted) prompt.value = r.prompt;
    } catch (e) {
      if (!mine.signal.aborted) promptError.value = e instanceof Error ? e.message : String(e);
    }
  }, was ? 500 : 0);
});

// ---- Drafting ----
const gen = useStopGeneration();
const working = ref(false);
const startedAt = ref(0);
async function draft() {
  if (working.value || !setup.value?.free || !characterId.value) return;
  working.value = true;
  startedAt.value = Date.now();
  note.value = null;
  try {
    const { id } = await weekPlanApi.draft(props.pageId, body.value, gen.begin());
    working.value = false;
    steer.value = "";
    emit("close");
    await router.push({ name: "week-plan", params: { id } });
  } catch (e) {
    const why = e instanceof Error ? e.message : String(e);
    if (gen.handled(e)) note.value = { text: "Stopped · nothing saved. The provider may still charge for the part it finished.", bad: false };
    else {
      note.value = { text: e instanceof ApiError && e.status >= 500 ? `Couldn't draft ideas: ${why}` : why, bad: true };
      if (e instanceof ApiError && e.status === 409) void loadSetup(); // the week filled up meanwhile
    }
  } finally {
    working.value = false;
  }
}
</script>

<template>
  <Drawer :open="open" title="Plan a week" :locked="working" @close="emit('close')">
    <!-- Working: the drawer shows the shape of what's coming -->
    <template v-if="working">
      <div class="-mx-5 -mt-4 flex items-center gap-3 border-b border-line px-5 py-3">
        <AiStatus state="working" :steps="STEPS" :started-at="startedAt" class="flex-1" />
        <button type="button" class="btn shrink-0 border border-bad text-bad hover:bg-bad-soft" @click="gen.stop()">Stop</button>
      </div>
      <div class="-mx-5" aria-hidden="true">
        <div v-for="i in count" :key="i" class="flex items-center gap-3 border-b border-line px-5 py-3">
          <span class="bone h-[50px] w-10 shrink-0 rounded-sm" />
          <span class="min-w-0 flex-1"><span class="bone h-3.5 w-3/5" /><span class="bone mt-2 h-3 w-2/5" /></span>
        </div>
      </div>
    </template>

    <AiKeyNotice v-else-if="!aiReady" to="plan a week with AI" />
    <p v-else-if="error" role="alert" class="flex items-center gap-3 text-small text-fg-2">
      <span class="min-w-0 flex-1">{{ error }}</span>
      <button type="button" class="shrink-0 font-medium text-accent hover:underline max-md:min-h-[44px]" @click="retryLoad">Try again</button>
    </p>
    <p v-else-if="characters && !characters.length" class="flex items-center gap-3 text-small text-fg-2">
      <span class="min-w-0 flex-1">Create a character first: every photo needs one.</span>
      <RouterLink :to="{ name: 'characters' }" class="shrink-0 font-medium text-accent hover:underline max-md:py-3">Open Characters</RouterLink>
    </p>
    <p v-else-if="setup && !setup.hasFacts" class="flex items-center gap-3 text-small text-fg-2">
      <span class="min-w-0 flex-1">Add a few facts about the Page first, so the ideas fit it.</span>
      <RouterLink :to="{ name: 'settings-page', params: { pageId }, hash: '#persona-h' }" class="shrink-0 font-medium text-accent hover:underline max-md:py-3">Open Persona and role</RouterLink>
    </p>
    <div v-else-if="!characters" aria-hidden="true"><template v-if="skeleton"><span class="bone block h-[50px] rounded-md" /><span class="bone mt-5 block h-[96px] rounded-md" /></template></div>

    <template v-else>
      <div class="grid grid-cols-[minmax(0,1.2fr)_minmax(0,0.7fr)_minmax(0,1.3fr)] divide-x divide-line-strong rounded-md border border-line-strong">
        <Dropdown v-model="week" :options="weekOptions" label="Week" label-at="above" grouped />
        <Dropdown v-model="posts" :options="postOptions" label="Posts" label-at="above" grouped :disabled="!setup?.free" />
        <Dropdown v-model="characterId" :options="characterOptions" label="Character" label-at="above" grouped />
      </div>
      <p v-if="setup && !setup.free" role="status" class="mt-3 text-small text-fg-2">Every day in this week has a post. Pick another week.</p>
      <p v-if="setup?.openPlanId" class="mt-3 text-small text-fg-2">
        This week already has drafted ideas.
        <RouterLink :to="{ name: 'week-plan', params: { id: setup.openPlanId } }" class="font-medium text-accent hover:underline max-md:inline-block max-md:py-3">Open them</RouterLink>
      </p>

      <label for="plan-steer" class="label mt-4">Anything to steer it?</label>
      <textarea id="plan-steer" v-model="steer" class="field max-md:text-[16px]" rows="3" :maxlength="STEER_MAX" placeholder="More outdoor shots, one Christmas post, nothing at the gym." />

      <details v-if="setup?.free" class="mt-3 text-cap text-fg-3" :open="showPrompt" @toggle="showPrompt = ($event.target as HTMLDetailsElement).open">
        <summary class="cursor-pointer hover:text-fg-2 max-md:py-3">See the full prompt</summary>
        <p v-if="promptError" role="alert" class="mt-2 text-bad">{{ promptError }}</p>
        <p v-else class="mt-2 whitespace-pre-wrap wrap-anywhere text-fg-2">{{ prompt || "Loading…" }}</p>
      </details>
    </template>

    <template v-if="!working && aiReady && characters?.length && setup?.hasFacts !== false && !error" #footer>
      <p v-if="note" :role="note.bad ? 'alert' : 'status'" class="w-full text-small" :class="note.bad ? 'text-bad' : 'text-fg-2'">{{ note.text }}</p>
      <div class="flex w-full items-center gap-3 max-md:flex-col max-md:items-stretch">
        <p class="min-w-0 flex-1 text-cap text-fg-3">{{ ready ? costLine : "" }}</p>
        <button type="button" class="btn btn-primary" :disabled="!setup?.free || !characterId" @click="draft">{{ note?.bad ? "Try again" : `Draft ${count} ${count === 1 ? "idea" : "ideas"}` }}</button>
      </div>
    </template>
  </Drawer>
</template>

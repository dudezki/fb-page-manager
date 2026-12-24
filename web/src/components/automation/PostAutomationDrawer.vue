<script setup lang="ts">
import { computed, nextTick, onMounted, reactive, ref } from "vue";
import { onBeforeRouteLeave, onBeforeRouteUpdate, useRouter } from "vue-router";
import { api, type Character } from "../../api";
import { useSkeleton } from "../../composables/useSkeleton";
import { hourLabel, postAutomationApi, WEEKDAYS, type PostAutomation } from "../../lib/postAutomationApi";
import { useStopGeneration } from "../../lib/stopGeneration";
import { about } from "../../lib/weekPlanApi";
import AiStatus from "../AiStatus.vue";
import Dropdown from "../Dropdown.vue";
import AiKeyNotice from "../AiKeyNotice.vue";
import { useAiReady } from "../../lib/aiReady";
import Icon from "../Icon.vue";

/** Post automation for one Page (Figma 64 C): when it plans the next week, how many posts, and what to focus on. Drafts only. */
const props = defineProps<{ pageId: string }>();
const emit = defineEmits<{ close: []; changed: [] }>();
const router = useRouter();
const STEER_MAX = 500; // as on the server (plan/ideas.ts)
const STEPS = ["Reading the Page's facts · step 1 of 4", "Reading what worked · step 2 of 4", "Matching ideas to your best times · step 3 of 4", "Writing captions · step 4 of 4"];

const data = ref<PostAutomation | null>(null);
const aiReady = useAiReady("text", () => props.pageId);
const characters = ref<Character[]>([]);
const failed = ref(false);
const note = ref<{ text: string; bad: boolean } | null>(null);
const form = reactive({ enabled: "off", weekday: "0", hour: "18", posts: "5", characterId: "", steer: "" });
const saved = ref("");
const dirty = computed(() => !!data.value && JSON.stringify(form) !== saved.value);
const skeleton = useSkeleton(() => !data.value && !failed.value);
const root = ref<HTMLElement | null>(null);
onMounted(() => void nextTick(() => root.value?.focus({ preventScroll: true })));

function take(d: PostAutomation) {
  const s = d.settings;
  data.value = d;
  // A Page with one character has nothing to choose.
  Object.assign(form, { enabled: s.enabled ? "on" : "off", weekday: String(s.weekday), hour: String(s.hour), posts: String(s.posts), characterId: s.characterId ?? (characters.value.length === 1 ? characters.value[0]!.id : ""), steer: s.steer });
  saved.value = JSON.stringify(form);
}
async function load() {
  failed.value = false;
  try {
    const [d, c] = await Promise.all([postAutomationApi.get(props.pageId), api.characters(props.pageId)]);
    characters.value = c.characters;
    take(d);
  } catch {
    failed.value = true;
  }
}
void load();

const STATUS = [
  { value: "off", label: "Off" },
  { value: "on", label: "On" },
];
const days = WEEKDAYS.map((label, i) => ({ value: String(i), label }));
const hours = Array.from({ length: 24 }, (_, h) => ({ value: String(h), label: hourLabel(h, true) }));
const counts = Array.from({ length: 7 }, (_, i) => ({ value: String(i + 1), label: String(i + 1) }));
const characterOptions = computed(() => characters.value.map((c) => ({ value: c.id, label: c.name })));
/** Named only when the Page's clock isn't the person's. */
const zone = computed(() => {
  const tz = data.value?.timezone;
  return tz && tz !== Intl.DateTimeFormat().resolvedOptions().timeZone ? `Times are in ${tz.split("/").at(-1)!.replaceAll("_", " ")}, the Page’s time zone.` : "";
});
const costLine = computed(() => `Ideas and captions${data.value?.ideasCostUsd ? ` cost ${about(data.value.ideasCostUsd)} a week` : " are paid for each week"}. Photos are charged only when you make them.`);
const ask = () => ({ posts: Number(form.posts), characterId: form.characterId || null, steer: form.steer.trim() });

const saving = ref(false);
async function save() {
  if (saving.value) return;
  saving.value = true;
  note.value = null;
  try {
    take(await postAutomationApi.save(props.pageId, { enabled: form.enabled === "on", weekday: Number(form.weekday), hour: Number(form.hour), ...ask() }));
    note.value = { text: "Saved", bad: false };
    emit("changed");
  } catch (e) {
    note.value = { text: e instanceof Error ? e.message : String(e), bad: true };
  } finally {
    saving.value = false;
  }
}

// ---- "Plan next week now" ----
const gen = useStopGeneration();
const working = ref(false);
const startedAt = ref(0);
async function planNow() {
  if (working.value || dirty.value) return;
  working.value = true;
  startedAt.value = Date.now();
  note.value = null;
  try {
    const { planId } = await postAutomationApi.runNow(props.pageId, ask(), gen.begin());
    working.value = false;
    await router.push({ name: "week-plan", params: { id: planId } });
  } catch (e) {
    note.value = gen.handled(e)
      ? { text: "Stopped · nothing saved. The provider may still charge for the part it finished.", bad: false }
      : { text: e instanceof Error ? e.message : String(e), bad: true };
  } finally {
    working.value = false;
  }
}

const mayLeave = () => !dirty.value || confirm("Leave without saving your changes to Post automation?");
const leave = () => (working.value ? confirm("It is still planning the week. Leave and stop it? The provider may still charge for it.") : mayLeave());
onBeforeRouteLeave(leave);
onBeforeRouteUpdate(leave);
/** For another Page picked in the sidebar, which is no route change. */
defineExpose({ leave });
</script>

<template>
  <aside ref="root" tabindex="-1" aria-label="Post automation" class="flex w-[380px] shrink-0 flex-col border-l border-line bg-sidebar outline-none max-lg:absolute max-lg:inset-y-0 max-lg:right-0 max-lg:z-10" @keydown.esc="emit('close')">
    <header class="flex h-14 shrink-0 items-center gap-2 pr-3 pl-5">
      <h2 class="flex-1 text-section font-semibold">Post automation</h2>
      <button type="button" class="btn btn-ghost size-8 p-0" aria-label="Close" @click="emit('close')"><Icon name="x" /></button>
    </header>

    <div v-if="failed" role="alert" class="flex items-center gap-3 px-5 text-small text-fg-2"><span class="min-w-0 flex-1">Couldn’t load Post automation.</span><button type="button" class="font-medium text-accent hover:underline" @click="load">Try again</button></div>
    <div v-else-if="!data" class="space-y-4 px-5 pt-6" aria-hidden="true"><template v-if="skeleton"><span class="bone block h-9 rounded-md" /><span class="bone block h-9 rounded-md" /><span class="bone block h-9 rounded-md" /><span class="bone block h-[76px] rounded-md" /></template></div>
    <div v-else-if="!characters.length" class="flex items-center gap-3 px-5 text-small text-fg-2"><span class="min-w-0 flex-1">Create a character first: every photo needs one.</span><RouterLink :to="{ name: 'characters' }" class="shrink-0 font-medium text-accent hover:underline">Open Characters</RouterLink></div>
    <div v-else-if="!data.hasFacts" class="flex items-center gap-3 px-5 text-small text-fg-2"><span class="min-w-0 flex-1">Add a few facts about the Page first, so the ideas fit it.</span><RouterLink :to="{ name: 'settings-page', params: { pageId }, hash: '#persona-h' }" class="shrink-0 font-medium text-accent hover:underline">Open Persona and role</RouterLink></div>

    <form v-else class="fade-in flex min-h-0 flex-1 flex-col" @submit.prevent="save">
      <fieldset :disabled="working" class="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain px-5 pb-4 [scrollbar-width:thin]">
        <p v-if="data.open" class="flex items-center gap-3 text-small text-fg-2">
          <span class="min-w-0 flex-1">{{ data.open.drafts }} planned {{ data.open.drafts === 1 ? "post is" : "posts are" }} waiting for you.</span>
          <RouterLink :to="{ name: 'week-plan', params: { id: data.open.planId } }" class="shrink-0 font-medium text-accent hover:underline">Open the week</RouterLink>
        </p>
        <p v-if="data.problem" class="flex gap-2 text-small text-warn"><Icon name="alert" :size="14" class="mt-0.5 shrink-0" /><span class="min-w-0 wrap-anywhere">Couldn’t plan the week: {{ data.problem }}</span></p>
        <div><span class="label" aria-hidden="true">Status</span><Dropdown v-model="form.enabled" label="Status" :options="STATUS" class="w-full" /></div>
        <div class="grid grid-cols-2 gap-2.5">
          <div class="min-w-0"><span class="label" aria-hidden="true">Plan the next week on</span><Dropdown v-model="form.weekday" label="Plan the next week on" :options="days" class="w-full" /></div>
          <div class="min-w-0"><span class="label" aria-hidden="true">At</span><Dropdown v-model="form.hour" label="At" :options="hours" class="w-full" /></div>
          <div class="min-w-0"><span class="label" aria-hidden="true">Posts a week</span><Dropdown v-model="form.posts" label="Posts a week" :options="counts" class="w-full" /></div>
          <div class="min-w-0"><span class="label" aria-hidden="true">Character</span><Dropdown v-model="form.characterId" label="Character" :options="characterOptions" placeholder="Choose" class="w-full" /></div>
        </div>
        <p v-if="zone" class="text-cap text-fg-3">{{ zone }}</p>
        <label class="block"><span class="label">Tell the AI what to focus on</span><textarea v-model="form.steer" rows="3" :maxlength="STEER_MAX" class="field" placeholder="Everyday moments, one gym day, no beach." /></label>
        <p class="text-cap text-fg-3">{{ costLine }}</p>
      </fieldset>
      <footer class="shrink-0 border-t border-line px-5 py-3">
        <div v-if="working" class="flex items-center gap-3">
          <AiStatus state="working" :steps="STEPS" :started-at="startedAt" class="min-w-0 flex-1" />
          <button type="button" class="btn shrink-0 border border-bad text-bad hover:bg-bad-soft" @click="gen.stop()">Stop</button>
        </div>
        <template v-else>
          <p v-if="note && note.text !== 'Saved'" :role="note.bad ? 'alert' : 'status'" class="mb-2.5 text-small" :class="note.bad ? 'text-bad' : 'text-fg-2'">{{ note.text }}</p>
          <AiKeyNotice v-if="!aiReady" to="plan weeks with AI" class="mb-3" />
          <div class="flex items-center gap-2.5">
            <button type="submit" class="btn btn-primary" :disabled="saving || !dirty">{{ saving ? "Saving…" : "Save" }}</button>
            <button v-if="aiReady" type="button" class="btn btn-secondary" :disabled="saving || dirty || !form.characterId || data.running" @click="planNow">Plan next week now</button>
            <span class="ml-auto text-cap text-fg-3" role="status">{{ dirty ? "Unsaved changes" : note?.text === "Saved" ? "Saved" : "" }}</span>
          </div>
        </template>
      </footer>
    </form>
  </aside>
</template>

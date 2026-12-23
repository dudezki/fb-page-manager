<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { RouterLink, useRouter } from "vue-router";
import { api, ApiError, STOPPED } from "../api";
import AiStatus from "../components/AiStatus.vue";
import Icon from "../components/Icon.vue";
import StatusBar from "../components/StatusBar.vue";
import SignalsColumn from "../components/pageData/SignalsColumn.vue";
import SuggestionBlock from "../components/pageData/SuggestionBlock.vue";
import { useAiJob } from "../composables/useAiJob";
import { ago } from "../format";
import { pageDataApi, type PageData, type PageDataField, type PageDataSuggestion, type PageIdea } from "../lib/pageDataApi";
import AiKeyNotice from "../components/AiKeyNotice.vue";
import { useAiReady } from "../lib/aiReady";
import { useAppStore } from "../stores/app";

/**
 * Page data: the Page's profile (Bio on Facebook, plus Persona facts and Audience notes that only the AI reads),
 * a content plan, and the audience signals we really have. "Suggest from insights" asks the Page's AI for new
 * versions and ideas built from computed figures; each suggestion shows its diff and is used or dismissed by hand.
 * Nothing is posted or saved to Facebook without a press.
 */
const store = useAppStore();
const router = useRouter();
const page = computed(() => store.selectedPage);
const aiReady = useAiReady("text");

const data = ref<PageData | null>(null);
const loading = ref(false);
const error = ref<string | null>(null);
type Tab = "profile" | "plan" | "audience";
const tab = ref<Tab>("profile");

// ---- Fields ------------------------------------------------------------------------------------
const bio = ref("");
const persona = ref("");
const audience = ref("");
const bioSaving = ref(false);
const bioError = ref<string | null>(null);
const bioSaved = ref(false);
const bioChanged = computed(() => !!data.value?.profile && bio.value.trim() !== data.value.profile.about.trim());

type NoteKey = "persona" | "audience";
const noteRefs = { persona, audience };
const saveState = ref<"saving" | "saved" | "failed" | null>(null);
const pendingNotes: Partial<Record<NoteKey, string>> = {};
let notesTimer: ReturnType<typeof setTimeout> | undefined;
let notesPageId: string | null = null;

async function flushNotes() {
  clearTimeout(notesTimer);
  const pageId = notesPageId;
  const patch = { ...pendingNotes };
  if (!pageId || !Object.keys(patch).length) return;
  for (const k of Object.keys(patch) as NoteKey[]) delete pendingNotes[k];
  saveState.value = "saving";
  try {
    const { notes } = await pageDataApi.saveNotes(pageId, patch);
    if (data.value && page.value?.id === pageId) data.value.notes = notes;
    saveState.value = "saved";
  } catch (e) {
    saveState.value = "failed";
    error.value = e instanceof Error ? e.message : String(e);
  }
}
function queueNote(key: NoteKey) {
  if (!data.value || !page.value) return;
  if (noteRefs[key].value === data.value.notes[key]) return;
  notesPageId = page.value.id;
  pendingNotes[key] = noteRefs[key].value;
  saveState.value = null;
  clearTimeout(notesTimer);
  notesTimer = setTimeout(flushNotes, 800);
}

async function saveBio() {
  if (!page.value || !data.value?.profile) return;
  bioSaving.value = true;
  bioError.value = null;
  try {
    const { about } = await pageDataApi.saveBio(page.value.id, bio.value);
    data.value.profile.about = about;
    bio.value = about;
    bioSaved.value = true;
    setTimeout(() => (bioSaved.value = false), 2000);
  } catch (e) {
    // Facebook may refuse (missing permission); the text stays in the field.
    bioError.value = e instanceof Error ? e.message : String(e);
  } finally {
    bioSaving.value = false;
  }
}

// ---- Load ----------------------------------------------------------------------------------------
async function load() {
  await flushNotes();
  const p = page.value;
  data.value = null;
  error.value = null;
  bioError.value = null;
  saveState.value = null;
  if (!p || !p.connected) return;
  loading.value = true;
  try {
    const d = await pageDataApi.get(p.id);
    if (page.value?.id !== p.id) return;
    data.value = d;
    bio.value = d.profile?.about ?? "";
    persona.value = d.notes.persona;
    audience.value = d.notes.audience;
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    loading.value = false;
  }
}
watch(() => page.value?.id, load, { immediate: true });
onBeforeUnmount(() => {
  void flushNotes();
  suggestCtl?.abort();
  ideasCtl?.abort();
});

// ---- Suggestions -----------------------------------------------------------------------------------
const fieldValue = (f: PageDataField) => (f === "bio" ? bio.value : f === "persona" ? persona.value : audience.value);
const suggestionFor = (f: PageDataField) => data.value?.suggestions.find((s) => s.field === f) ?? null;
const busySuggestion = ref<string | null>(null);

async function useSuggestion(s: PageDataSuggestion) {
  busySuggestion.value = s.id;
  try {
    await pageDataApi.setSuggestion(s.id, "used");
    if (s.field === "bio") bio.value = s.proposed;
    else {
      noteRefs[s.field].value = s.proposed;
      queueNote(s.field);
    }
    data.value!.suggestions = data.value!.suggestions.filter((x) => x.id !== s.id);
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    busySuggestion.value = null;
  }
}
async function dismissSuggestion(s: PageDataSuggestion) {
  busySuggestion.value = s.id;
  try {
    await pageDataApi.setSuggestion(s.id, "dismissed");
    data.value!.suggestions = data.value!.suggestions.filter((x) => x.id !== s.id);
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    busySuggestion.value = null;
  }
}

const isStopped = (e: unknown) => e instanceof ApiError && e.status === STOPPED;
const stoppedNote = ref(false);
const lastProvider = ref<string | null>(null);

const suggestJob = useAiJob();
let suggestCtl: AbortController | null = null;
async function suggest() {
  const p = page.value;
  if (!p || !data.value) return;
  await flushNotes();
  suggestCtl = new AbortController();
  stoppedNote.value = false;
  suggestJob.start(["Reading insights and posts…", "Comparing what worked…", "Writing suggestions…", "Planning ideas…"]);
  try {
    const r = await pageDataApi.suggest(p.id, suggestCtl.signal);
    if (page.value?.id !== p.id || !data.value) return;
    data.value.suggestions = r.suggestions;
    data.value.plan = r.plan;
    data.value.ideas = r.ideas;
    lastProvider.value = r.provider;
    const n = r.suggestions.length;
    suggestJob.done(`${n ? `${n} ${n === 1 ? "suggestion" : "suggestions"}` : "No changes suggested"} and ${r.ideas.length} ideas · ${r.provider}`);
  } catch (e) {
    if (isStopped(e) || suggestCtl?.signal.aborted) {
      suggestJob.fail("Stopped · nothing saved");
      stoppedNote.value = true;
    } else suggestJob.fail(e instanceof Error ? e.message : String(e));
  } finally {
    suggestCtl = null;
  }
}

// ---- Ideas ------------------------------------------------------------------------------------------
const ideasJob = useAiJob();
let ideasCtl: AbortController | null = null;
async function moreIdeas() {
  const p = page.value;
  if (!p || !data.value) return;
  ideasCtl = new AbortController();
  stoppedNote.value = false;
  ideasJob.start(["Reading the plan and insights…", "Thinking of new ideas…"]);
  try {
    const r = await pageDataApi.moreIdeas(p.id, ideasCtl.signal);
    if (page.value?.id !== p.id || !data.value) return;
    data.value.ideas = r.ideas;
    lastProvider.value = r.provider;
    ideasJob.done(`${r.added} new ${r.added === 1 ? "idea" : "ideas"} · ${r.provider}`);
  } catch (e) {
    if (isStopped(e) || ideasCtl?.signal.aborted) {
      ideasJob.fail("Stopped · nothing saved");
      stoppedNote.value = true;
    } else ideasJob.fail(e instanceof Error ? e.message : String(e));
  } finally {
    ideasCtl = null;
  }
}
const aiBusy = computed(() => suggestJob.state.value === "working" || ideasJob.state.value === "working");

const busyIdea = ref<string | null>(null);
const canDraft = (i: PageIdea) => i.format.startsWith("photo");
async function startDraft(i: PageIdea) {
  if (!page.value) return;
  busyIdea.value = i.id;
  try {
    const { post } = await api.createDraft(page.value.id);
    await api.saveDraft(post.id, { prompt: i.description });
    await pageDataApi.setIdea(i.id, "used", post.id);
    await router.push({ name: "post", params: { id: post.id } });
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    busyIdea.value = null;
  }
}
async function dismissIdea(i: PageIdea) {
  busyIdea.value = i.id;
  try {
    await pageDataApi.setIdea(i.id, "dismissed");
    data.value!.ideas = data.value!.ideas.filter((x) => x.id !== i.id);
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    busyIdea.value = null;
  }
}
const ideaMeta = (i: PageIdea) => [i.pillar, i.format, i.suggestedTime].filter(Boolean).join(" · ");

// ---- Header, tabs and status bar ---------------------------------------------------------------------
const counts = computed(() => {
  const s = data.value?.suggestions ?? [];
  return {
    profile: s.filter((x) => x.field !== "audience").length,
    plan: data.value?.ideas.length ?? 0,
    audience: s.filter((x) => x.field === "audience").length,
  };
});
const tabs = computed(() => [
  { key: "profile" as const, label: "Profile", count: counts.value.profile, unit: counts.value.profile === 1 ? "suggestion" : "suggestions" },
  { key: "plan" as const, label: "Content plan", count: counts.value.plan, unit: counts.value.plan === 1 ? "idea" : "ideas" },
  { key: "audience" as const, label: "Audience", count: counts.value.audience, unit: counts.value.audience === 1 ? "suggestion" : "suggestions" },
]);

const dateFmt = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });
const readsNote = computed(() => {
  const s = data.value?.signals;
  if (!s) return "";
  const parts = [];
  if (s.insightsTo) parts.push(`Insights to ${dateFmt.format(new Date(`${s.insightsTo}T12:00:00`))}`);
  parts.push(`${s.postCount} ${s.postCount === 1 ? "post" : "posts"} with insights in 90 days`);
  return parts.join(" · ");
});
const modelLabel = computed(() => lastProvider.value ?? data.value?.plan?.provider ?? data.value?.suggestions[0]?.provider ?? null);
const thin = computed(() => !!data.value && data.value.signals.postCount < data.value.signals.minPosts);
const contact = computed(() => {
  const p = data.value?.profile;
  if (!p) return [];
  return [...p.emails, p.phone, p.website].filter((x): x is string => !!x);
});
const pct = (x: number) => `${Math.round(x * 100)}%`;
const num = (n: number | null) => (n === null ? "" : new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 }).format(n));
</script>

<template>
  <header class="mb-3 flex flex-wrap items-center gap-x-4 gap-y-2">
    <h1 class="flex-1 text-page font-semibold">Page data</h1>
    <span v-if="data" class="text-cap text-fg-3">{{ readsNote }}</span>
    <template v-if="data && aiReady">
      <button v-if="suggestJob.state.value !== 'working'" type="button" class="btn btn-ai" :disabled="aiBusy" @click="suggest">
        <Icon name="sparkles" /> Suggest from insights
      </button>
      <button v-else type="button" class="btn bg-bad text-app" @click="suggestCtl?.abort()">Stop</button>
    </template>
  </header>
  <AiKeyNotice v-if="data && !aiReady" to="get suggestions and ideas with AI" class="mb-3" />
  <div v-if="suggestJob.state.value" class="mb-3 flex flex-wrap items-center gap-x-3">
    <AiStatus
      :state="suggestJob.state.value"
      :steps="suggestJob.steps.value"
      :label="suggestJob.label.value"
      :started-at="suggestJob.startedAt.value"
      @retry="suggest"
    />
  </div>
  <p v-if="stoppedNote" class="mb-3 text-cap text-fg-3">The provider may still charge for the part it had already written.</p>

  <p v-if="!page" class="text-small text-fg-3">No Page yet. <RouterLink to="/settings" class="text-accent underline underline-offset-2">Connect one in Settings</RouterLink></p>
  <p v-else-if="!page.connected" class="text-small text-fg-3">
    {{ page.name }} isn't connected. <RouterLink to="/settings" class="text-accent underline underline-offset-2">Add its token in Settings</RouterLink>
  </p>
  <p v-if="error" role="alert" class="notice notice-bad mb-4">{{ error }}</p>

  <!-- Loading: the same shape as the page -->
  <div v-if="loading" aria-hidden="true">
    <div class="mb-6 flex gap-6 border-b border-line pb-3"><span class="bone h-4 w-28 rounded" /><span class="bone h-4 w-32 rounded" /><span class="bone h-4 w-20 rounded" /></div>
    <div class="grid gap-10 lg:grid-cols-[minmax(0,1fr)_300px]">
      <div class="flex flex-col gap-7">
        <div v-for="i in 3" :key="i"><span class="bone mb-2 block h-3.5 w-24 rounded" /><span class="bone block h-11 w-full rounded-md" /></div>
      </div>
      <div class="flex flex-col gap-5">
        <span class="bone block h-3.5 w-32 rounded" />
        <div v-for="i in 3" :key="i"><span class="bone mb-1.5 block h-7 w-24 rounded" /><span class="bone block h-3 w-36 rounded" /></div>
      </div>
    </div>
  </div>

  <template v-else-if="data">
    <div role="tablist" aria-label="Page data" class="mb-6 flex gap-1 border-b border-line">
      <button
        v-for="t in tabs"
        :key="t.key"
        role="tab"
        :aria-selected="tab === t.key"
        class="-mb-px flex h-10 items-center gap-1.5 border-b-2 px-3 text-small"
        :class="tab === t.key ? 'border-accent font-medium text-accent' : 'border-transparent text-fg-2 hover:text-fg'"
        @click="tab = t.key"
      >
        {{ t.label }}
        <span v-if="t.count" class="tnum text-cap font-normal text-fg-3">{{ t.count }} {{ t.unit }}</span>
      </button>
    </div>

    <div class="grid gap-10 lg:grid-cols-[minmax(0,1fr)_300px]">
      <div class="min-w-0">
        <!-- Profile -->
        <section v-if="tab === 'profile'" class="flex max-w-[760px] flex-col gap-7" aria-label="Profile">
          <div>
            <div class="mb-1.5 flex items-baseline gap-3">
              <label for="pd-bio" class="label mb-0 flex-1">Bio</label>
              <span class="text-cap text-fg-3">Shown on Facebook</span>
            </div>
            <template v-if="data.profile">
              <textarea id="pd-bio" v-model="bio" class="field min-h-[64px] resize-y" :maxlength="data.limits.bio" rows="2" />
              <div v-if="bioChanged || bioError || bioSaved" class="mt-2 flex flex-wrap items-center gap-3">
                <button v-if="bioChanged" type="button" class="btn btn-primary" :disabled="bioSaving" @click="saveBio">
                  {{ bioSaving ? "Saving…" : "Save to Facebook" }}
                </button>
                <span v-if="bioChanged && !bioError" class="text-cap text-fg-3">Not on Facebook until you save.</span>
                <span v-if="bioSaved" role="status" class="flex items-center gap-1 text-cap text-ok"><Icon name="check" :size="13" /> Saved to Facebook</span>
                <span v-if="bioError" role="alert" class="text-cap text-bad">{{ bioError }}</span>
              </div>
              <SuggestionBlock
                v-if="suggestionFor('bio')"
                :suggestion="suggestionFor('bio')!"
                :current="fieldValue('bio')"
                :busy="busySuggestion === suggestionFor('bio')!.id"
                @use="useSuggestion(suggestionFor('bio')!)"
                @dismiss="dismissSuggestion(suggestionFor('bio')!)"
              />
            </template>
            <p v-else class="text-small text-bad">{{ data.profileError }}</p>
          </div>

          <div v-if="data.profile?.category">
            <div class="mb-1.5 flex items-baseline gap-3">
              <span class="label mb-0 flex-1">Category</span>
              <a :href="data.profile.link" target="_blank" rel="noopener" class="text-cap text-fg-3 hover:text-fg">Change in Facebook</a>
            </div>
            <p class="text-body">{{ data.profile.category }}</p>
          </div>

          <div>
            <div class="mb-1.5 flex items-baseline gap-3">
              <label for="pd-persona" class="label mb-0 flex-1">Persona facts</label>
              <span class="text-cap text-fg-3">Only for AI captions and replies</span>
            </div>
            <textarea
              id="pd-persona"
              v-model="persona"
              class="field min-h-[88px] resize-y"
              :maxlength="data.limits.persona"
              placeholder="Hometown, job, habits, what the persona never mentions"
              @input="queueNote('persona')"
              @blur="flushNotes"
            />
            <SuggestionBlock
              v-if="suggestionFor('persona')"
              :suggestion="suggestionFor('persona')!"
              :current="fieldValue('persona')"
              :busy="busySuggestion === suggestionFor('persona')!.id"
              @use="useSuggestion(suggestionFor('persona')!)"
              @dismiss="dismissSuggestion(suggestionFor('persona')!)"
            />
          </div>

          <div v-if="contact.length && data.profile">
            <div class="mb-1.5 flex items-baseline gap-3">
              <span class="label mb-0 flex-1">Contact</span>
              <a :href="data.profile.link" target="_blank" rel="noopener" class="text-cap text-fg-3 hover:text-fg">Change in Facebook</a>
            </div>
            <p class="text-body break-words">{{ contact.join(" · ") }}</p>
          </div>
        </section>

        <!-- Content plan -->
        <section v-else-if="tab === 'plan'" aria-label="Content plan">
          <h2 class="label">Pillars</h2>
          <ul v-if="data.plan?.pillars.length" class="mb-3 flex flex-wrap gap-2">
            <li v-for="p in data.plan.pillars" :key="p.name" class="flex h-8 items-center gap-2 rounded-full border border-line-strong px-3 text-small">
              {{ p.name }}
              <span v-if="p.share !== null" class="tnum text-cap text-fg-3">{{ pct(p.share) }} of engagement</span>
            </li>
          </ul>
          <p v-else class="mb-3 text-small text-fg-3">Suggest from insights finds this Page's pillars.</p>
          <p class="text-cap text-fg-3">
            <template v-if="data.signals.rhythm">Rhythm: {{ data.signals.rhythm }}</template>
            <template v-else>Rhythm needs {{ data.signals.minPosts }} posts with insights; this Page has {{ data.signals.postCount }}.</template>
          </p>

          <hr class="my-6 border-line" />

          <div class="mb-2 flex items-center gap-3">
            <h2 class="label mb-0 flex-1">Ideas</h2>
            <button v-if="aiReady && ideasJob.state.value !== 'working'" type="button" class="btn btn-ai" :disabled="aiBusy" @click="moreIdeas">
              <Icon name="sparkles" /> More ideas
            </button>
            <button v-else-if="aiReady" type="button" class="btn bg-bad text-app" @click="ideasCtl?.abort()">Stop</button>
          </div>
          <AiStatus
            v-if="ideasJob.state.value"
            class="mb-2"
            :state="ideasJob.state.value"
            :steps="ideasJob.steps.value"
            :label="ideasJob.label.value"
            :started-at="ideasJob.startedAt.value"
            @retry="moreIdeas"
          />

          <ul v-if="data.ideas.length" class="divide-y divide-line border-b border-line">
            <li v-for="i in data.ideas" :key="i.id" class="group flex items-center gap-3 py-3 focus-within:bg-raised/60 hover:bg-raised/60">
              <div class="min-w-0 flex-1 px-1">
                <p class="truncate text-body" :title="i.description">{{ i.title }}</p>
                <p class="truncate text-cap text-fg-3" :title="i.why">
                  {{ ideaMeta(i) }}<template v-if="ideaMeta(i)"> · </template>Why: {{ i.why }}
                </p>
              </div>
              <div class="flex shrink-0 gap-1 focus-within:opacity-100 sm:opacity-0 sm:group-hover:opacity-100">
                <button
                  v-if="canDraft(i)"
                  type="button"
                  class="btn btn-secondary"
                  :disabled="busyIdea !== null"
                  :aria-label="`Start draft: ${i.title}`"
                  @click="startDraft(i)"
                >
                  {{ busyIdea === i.id ? "Starting…" : "Start draft" }}
                </button>
                <button type="button" class="btn btn-ghost" :disabled="busyIdea !== null" :aria-label="`Dismiss idea: ${i.title}`" @click="dismissIdea(i)">
                  Dismiss
                </button>
              </div>
            </li>
          </ul>
          <p v-else class="py-3 text-small text-fg-3">No ideas yet. More ideas writes five from this Page's insights.</p>
          <p class="mt-2 text-cap text-fg-3">Start draft opens a new post with the idea as its photo description. Nothing is posted.</p>
        </section>

        <!-- Audience -->
        <section v-else aria-label="Audience" class="flex max-w-[760px] flex-col gap-7">
          <div>
            <div class="mb-1.5 flex items-baseline gap-3">
              <label for="pd-audience" class="label mb-0 flex-1">Audience notes</label>
              <span class="text-cap text-fg-3">Only for AI captions and replies</span>
            </div>
            <textarea
              id="pd-audience"
              v-model="audience"
              class="field min-h-[64px] resize-y"
              :maxlength="data.limits.audience"
              placeholder="Who follows the Page and what they come for"
              @input="queueNote('audience')"
              @blur="flushNotes"
            />
            <SuggestionBlock
              v-if="suggestionFor('audience')"
              :suggestion="suggestionFor('audience')!"
              :current="fieldValue('audience')"
              :busy="busySuggestion === suggestionFor('audience')!.id"
              @use="useSuggestion(suggestionFor('audience')!)"
              @dismiss="dismissSuggestion(suggestionFor('audience')!)"
            />
          </div>

          <div>
            <h2 class="label">What the audience responds to</h2>
            <p v-if="thin" class="text-small text-fg-3">
              Too little history to say: {{ data.signals.postCount }} of {{ data.signals.minPosts }} posts with insights in 90 days.
            </p>
            <dl v-else class="divide-y divide-line border-y border-line text-small">
              <div v-if="data.signals.newFollows28 !== null" class="flex gap-4 py-2.5">
                <dt class="flex-1 text-fg-2">New follows, last 28 days</dt>
                <dd class="tnum">{{ num(data.signals.newFollows28) }}</dd>
              </div>
              <div v-if="data.signals.reach28 !== null" class="flex gap-4 py-2.5">
                <dt class="flex-1 text-fg-2">Reach, last 28 days</dt>
                <dd class="tnum">
                  {{ num(data.signals.reach28) }}
                  <span v-if="data.signals.reachChange !== null" class="text-fg-3">
                    ({{ data.signals.reachChange >= 0 ? "+" : "−" }}{{ pct(Math.abs(data.signals.reachChange)) }} on the 28 days before)
                  </span>
                </dd>
              </div>
              <div v-for="f in data.signals.byFormat" :key="f.format" class="flex gap-4 py-2.5">
                <dt class="flex-1 text-fg-2">{{ f.format === "reel" ? "Reels" : "Videos" }} · median views</dt>
                <dd class="tnum">{{ num(f.medianViews) }} <span class="text-fg-3">({{ f.posts }} posts)</span></dd>
              </div>
              <div v-for="l in data.signals.byLength" :key="l.length" class="flex gap-4 py-2.5">
                <dt class="flex-1 text-fg-2">Length {{ l.length }} · median views</dt>
                <dd class="tnum">{{ num(l.medianViews) }} <span class="text-fg-3">({{ l.posts }} posts)</span></dd>
              </div>
              <div v-for="s in data.signals.bestSlots" :key="s.label" class="flex gap-4 py-2.5">
                <dt class="flex-1 text-fg-2">{{ s.label }}</dt>
                <dd class="tnum">
                  <template v-if="s.lift !== null">{{ s.lift.toFixed(1) }}× median views</template>
                  <span class="text-fg-3"> ({{ s.posts }} posts)</span>
                </dd>
              </div>
            </dl>
            <p class="mt-2 text-cap text-fg-3">Facebook no longer reports followers' age, gender or location, so they aren't shown.</p>
          </div>
        </section>
      </div>

      <SignalsColumn :signals="data.signals" />
    </div>

    <StatusBar>
      <span v-if="data.readAt">
        Last read from Facebook {{ ago(data.readAt) }} ·
        <button type="button" class="underline underline-offset-2 hover:text-fg" @click="load">Refresh</button>
      </span>
      <span v-else>
        Facebook profile not read ·
        <button type="button" class="underline underline-offset-2 hover:text-fg" @click="load">Try again</button>
      </span>
      <span v-if="saveState === 'saving'" role="status">Saving…</span>
      <span v-else-if="saveState === 'saved'" role="status" class="result-ok">Saved</span>
      <span v-else-if="saveState === 'failed'" role="status" class="result-bad">Not saved</span>
      <span v-if="modelLabel" class="ml-auto truncate">Suggestions by {{ modelLabel }}</span>
    </StatusBar>
  </template>
</template>

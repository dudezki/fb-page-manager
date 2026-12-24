<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { RouterLink, useRouter } from "vue-router";
import { api } from "../../api";
import AiKeyNotice from "../AiKeyNotice.vue";
import AiStatus from "../AiStatus.vue";
import Icon from "../Icon.vue";
import StatusBar from "../StatusBar.vue";
import SignalsColumn from "../pageData/SignalsColumn.vue";
import SuggestionBlock from "../pageData/SuggestionBlock.vue";
import { useAiJob } from "../../composables/useAiJob";
import { STOPPED_NOTE, usePageData } from "../../composables/usePageData";
import { ago } from "../../format";
import { useAiReady } from "../../lib/aiReady";
import { pageDataApi, type PageIdea } from "../../lib/pageDataApi";
import { useAppStore } from "../../stores/app";
import HomeTabs from "./HomeTabs.vue";
import EmptyState from "../EmptyState.vue";

/**
 * Home's Content plan and Audience tabs: the Page's pillars and post ideas, and its audience notes beside the signals
 * we really have. Both tabs read the same data, so one pane serves both and switching between them loads nothing.
 * "Suggest from insights" asks the Page's AI for new versions and ideas built from computed figures; each suggestion
 * shows its diff and is used or dismissed by hand. It also writes suggestions for the Bio and Persona facts, which
 * wait in the Profile section of the Page's settings. Nothing is posted or saved to Facebook without a press.
 */
const props = defineProps<{ tab: "plan" | "audience" }>();
/** The counts beside Home's tabs, so the Overview tab can keep showing them. */
const emit = defineEmits<{ counts: [{ ideas: number; audience: number }] }>();

const store = useAppStore();
const router = useRouter();
const page = computed(() => store.selectedPage);
const aiReady = useAiReady("text");

const {
  data,
  loading,
  error,
  load,
  audience,
  saveState,
  queueNote,
  flushNotes,
  fieldValue,
  suggestionFor,
  busySuggestion,
  useSuggestion,
  dismissSuggestion,
  suggestJob,
  suggest,
  stopSuggest,
  stopped,
  lastProvider,
  readsNote,
} = usePageData(() => (page.value?.connected ? page.value.id : null));

const plural = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;
const suggestFromInsights = () =>
  suggest((suggestions, ideas) => {
    const forAudience = suggestions.filter((s) => s.field === "audience").length;
    const forProfile = suggestions.length - forAudience;
    const parts = [plural(ideas, "idea")];
    if (forAudience) parts.push(plural(forAudience, "audience suggestion"));
    if (forProfile) parts.push(`${plural(forProfile, "profile suggestion")} in Settings`);
    return parts.join(" · ");
  });

// ---- Ideas ------------------------------------------------------------------------------------------
const ideasJob = useAiJob();
let ideasCtl: AbortController | null = null;
async function moreIdeas() {
  const p = page.value;
  if (!p || !data.value) return;
  const ctl = (ideasCtl = new AbortController());
  ideasJob.start(["Reading the plan and insights…", "Thinking of new ideas…"]);
  try {
    const r = await pageDataApi.moreIdeas(p.id, ctl.signal);
    if (page.value?.id !== p.id || !data.value) return;
    data.value.ideas = r.ideas;
    lastProvider.value = r.provider;
    ideasJob.done(`${r.added} new ${r.added === 1 ? "idea" : "ideas"} · ${r.provider}`);
  } catch (e) {
    ideasJob.fail(stopped(e, ctl) ? STOPPED_NOTE : e instanceof Error ? e.message : String(e));
  } finally {
    if (ideasCtl === ctl) ideasCtl = null;
  }
}
onBeforeUnmount(() => ideasCtl?.abort());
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

// ---- Tabs and status bar ---------------------------------------------------------------------------------
const counts = computed(() => {
  const s = data.value?.suggestions ?? [];
  const forAudience = s.filter((x) => x.field === "audience").length;
  return { ideas: data.value?.ideas.length ?? 0, audience: forAudience, profile: s.length - forAudience };
});
watch(
  () => (data.value ? `${counts.value.ideas} ${counts.value.audience}` : null),
  (known) => known !== null && emit("counts", { ideas: counts.value.ideas, audience: counts.value.audience }),
  { immediate: true },
);

const modelLabel = computed(() => lastProvider.value ?? data.value?.plan?.provider ?? data.value?.suggestions[0]?.provider ?? null);
const thin = computed(() => !!data.value && data.value.signals.postCount < data.value.signals.minPosts);
const pct = (x: number) => `${Math.round(x * 100)}%`;
const num = (n: number | null) => (n === null ? "" : new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 }).format(n));
</script>

<template>
  <!-- The AI's activity takes the place of the line about what it reads, in the tab row, so nothing below moves. -->
  <HomeTabs :ideas="data ? counts.ideas : undefined" :audience="data ? counts.audience : undefined">
    <AiStatus
      v-if="suggestJob.state.value"
      :state="suggestJob.state.value"
      :steps="suggestJob.steps.value"
      :label="suggestJob.label.value"
      :started-at="suggestJob.startedAt.value"
      @retry="suggestFromInsights"
    />
    <span v-else-if="data" class="min-w-0 truncate text-cap text-fg-3">{{ readsNote }}</span>
    <template v-if="data && aiReady">
      <button v-if="suggestJob.state.value !== 'working'" type="button" class="btn btn-ai shrink-0" :disabled="aiBusy" @click="suggestFromInsights">
        <Icon name="sparkles" /> Suggest from insights
      </button>
      <button v-else type="button" class="btn shrink-0 bg-bad text-app" @click="stopSuggest">Stop</button>
    </template>
  </HomeTabs>
  <AiKeyNotice v-if="data && !aiReady" to="get suggestions and ideas with AI" class="mb-3" />

  <p v-if="page && !page.connected" class="text-small text-fg-3">
    {{ page.name }} isn't connected. <RouterLink to="/settings" class="text-accent underline underline-offset-2">Add its token in Settings</RouterLink>
  </p>
  <p v-if="error" role="alert" class="notice notice-bad mb-4">{{ error }}</p>

  <!-- Loading: the same shape as the pane -->
  <div v-if="loading" aria-hidden="true">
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
    <div class="grid gap-10 lg:grid-cols-[minmax(0,1fr)_300px]">
      <div class="min-w-0">
        <!-- Content plan -->
        <section v-if="tab === 'plan'" aria-label="Content plan">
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

          <!-- The AI's activity sits in the heading's row, so the list doesn't move. -->
          <div class="mb-2 flex min-h-8 items-center gap-3">
            <h2 class="label mb-0 flex-1">Ideas</h2>
            <AiStatus
              v-if="ideasJob.state.value"
              class="max-w-[60%]"
              :state="ideasJob.state.value"
              :steps="ideasJob.steps.value"
              :label="ideasJob.label.value"
              :started-at="ideasJob.startedAt.value"
              @retry="moreIdeas"
            />
            <button v-if="aiReady && ideasJob.state.value !== 'working'" type="button" class="btn btn-ai shrink-0" :disabled="aiBusy" @click="moreIdeas">
              <Icon name="sparkles" /> More ideas
            </button>
            <button v-else-if="aiReady" type="button" class="btn shrink-0 bg-bad text-app" @click="ideasCtl?.abort()">Stop</button>
          </div>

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
          <EmptyState v-else graphic="ideas" title="No ideas yet" text="Get five ideas written from this Page’s insights.">
            <button v-if="aiReady && ideasJob.state.value !== 'working'" type="button" class="btn btn-secondary" :disabled="aiBusy" @click="moreIdeas">More ideas</button>
          </EmptyState>
          <p v-if="data.ideas.length" class="mt-2 text-cap text-fg-3">Start draft opens a new post with the idea as its photo description. Nothing is posted.</p>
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
      <RouterLink
        v-if="counts.profile && page"
        :to="{ name: 'settings-page', params: { pageId: page.id }, hash: '#profile' }"
        class="underline underline-offset-2 hover:text-fg"
      >
        {{ plural(counts.profile, "profile suggestion") }} in Settings
      </RouterLink>
      <span v-if="modelLabel" class="ml-auto truncate">Suggestions by {{ modelLabel }}</span>
    </StatusBar>
  </template>
</template>

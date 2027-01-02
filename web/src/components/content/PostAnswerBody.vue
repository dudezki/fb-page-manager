<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref } from "vue";
import { RouterLink } from "vue-router";
import { ApiError, type Batch } from "../../api";
import { duration, when, whenShort } from "../../format";
import { PLACE_NAME, todoApi, type Answer, type Found, type MovieState, type Place } from "../../lib/todoApi";
import { useAppStore } from "../../stores/app";
import { useInstagramStore } from "../../stores/instagram";
import { list } from "../../stores/todo";
import { useUploadsStore } from "../../stores/uploads";
import { useYouTubeStore } from "../../stores/youtube";
import FacebookIcon from "../FacebookIcon.vue";
import Icon from "../Icon.vue";
import InstagramIcon from "../InstagramIcon.vue";
import YouTubeIcon from "../YouTubeIcon.vue";

/**
 * What pressing a Post button answers (Figma 110 C): the server looks at the platform first, and only a second press
 * posts. `target` "all" lists every platform the movie can go to; one that needs a decision keeps its own answer and
 * stays out of the one button. PostAnswer.vue puts this beside the button, or in a sheet on phones.
 */
const props = defineProps<{ movie: Batch; state: MovieState; target: Place | "all"; sheet?: boolean }>();
const emit = defineEmits<{ close: []; changed: [] }>();

const app = useAppStore();
type Slot = Answer | { kind: "checking" } | { kind: "error"; message: string };
const slots = reactive<Partial<Record<Place, Slot>>>({});
/** The platform whose answer shows; none while the list of all of them does. */
const focus = ref<Place | null>(props.target === "all" ? null : props.target);
const posting = ref(false);
const failure = ref<string | null>(null);
const stop = new AbortController();
onBeforeUnmount(() => stop.abort());

const places = computed(() => props.state.places.map((p) => p.place));
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

async function check(place: Place) {
  const known = props.state.places.find((p) => p.place === place)!;
  // Already there, on its way or with a time: this app's own record says so, and there is nothing to read.
  if (known.mark === "done" || known.mark === "sending" || known.mark === "later") return void (slots[place] = { kind: "there", place, state: known, live: true });
  slots[place] = { kind: "checking" };
  try {
    slots[place] = await todoApi.check(props.movie.id, place, stop.signal);
  } catch (e) {
    if (!stop.signal.aborted) slots[place] = { kind: "error", message: message(e) };
  }
}
onMounted(() => (props.target === "all" ? places.value.forEach((p) => void check(p)) : void check(props.target)));

const clear = computed(() => places.value.filter((p) => slots[p]?.kind === "clear"));
const checkingAny = computed(() => places.value.some((p) => slots[p]?.kind === "checking"));
const shown = computed(() => (focus.value ? (slots[focus.value] ?? null) : null));

async function post(to: Place[], anyway: Place[] = []) {
  if (posting.value || !to.length) return;
  posting.value = true;
  failure.value = null;
  try {
    const r = await todoApi.post(props.movie.id, to, anyway);
    app.upsertBatch(r.batch);
    // A regular video goes to Facebook in rounds that this tab keeps asking for.
    if (r.batch.status === "uploading" && r.batch.format === "video") void useUploadsStore().drive(r.batch);
    void useYouTubeStore().check();
    void useInstagramStore().check();
    const failed = r.results.filter((x) => !x.ok);
    emit("changed");
    if (failed.length) failure.value = failed.map((x) => `${PLACE_NAME[x.place]}: ${x.error}`).join(" ");
    else emit("close");
  } catch (e) {
    // The check at the moment of posting found something this screen hadn't seen: show that instead.
    const found = e instanceof ApiError ? (e.data?.answer as Answer | null | undefined) : null;
    if (found) {
      slots[found.place] = found;
      focus.value = found.place;
      emit("changed");
    } else failure.value = message(e);
  } finally {
    posting.value = false;
  }
}

/** "It's the same video": the movie counts as posted there, and nothing goes out. */
async function same(f: Found) {
  if (posting.value || !f.id) return;
  posting.value = true;
  failure.value = null;
  try {
    await todoApi.same(props.movie.id, f.place, f.id);
    emit("changed");
    emit("close");
  } catch (e) {
    failure.value = message(e);
  } finally {
    posting.value = false;
  }
}
async function notSame(place: Place) {
  if (posting.value) return;
  posting.value = true;
  failure.value = null;
  try {
    await todoApi.notSame(props.movie.id, place);
    emit("changed");
    emit("close");
  } catch (e) {
    failure.value = message(e);
  } finally {
    posting.value = false;
  }
}

/** One line per platform in the list of all. `warn`: it needs a decision. */
function line(place: Place): { text: string; warn?: boolean; ok?: boolean } {
  const s = slots[place];
  if (!s || s.kind === "checking") return { text: "Checking…" };
  if (s.kind === "clear") return { text: "Not there" };
  if (s.kind === "there") return s.state.mark === "done" ? { text: "Already there", ok: true } : { text: s.state.mark === "later" ? "Has a time" : "On its way" };
  if (s.kind === "same") return { text: "Looks posted", warn: true };
  if (s.kind === "similar") return { text: "Similar story out", warn: true };
  return { text: s.kind === "notReady" ? "Not ready" : "Couldn’t check", warn: true };
}
const foundMeta = (f: Found) =>
  [PLACE_NAME[f.place], f.durationSec !== null ? duration(f.durationSec) : null, f.publishedAt ? whenShort(f.publishedAt) : null, f.views !== null ? `${f.views.toLocaleString()} views` : null].filter(Boolean).join(" · ");
const movieTo = computed(() => ({ name: "batch", params: { id: props.movie.id } }));
const BTN = "btn max-md:flex-1";
</script>

<template>
  <!-- Every platform the movie can go to. -->
  <div v-if="!focus" class="flex min-h-0 flex-col">
    <p v-if="!sheet" class="px-4 pt-3.5 pb-1 text-small font-semibold text-fg">Post everywhere it isn’t yet</p>
    <ul class="px-2 py-1.5 max-md:px-3">
      <li v-for="p in places" :key="p">
        <button type="button" class="flex min-h-10 w-full items-center gap-3 rounded-md px-2 text-left text-small hover:bg-hover max-md:min-h-[48px]" @click="focus = p">
          <span class="grid w-[18px] place-items-center"><FacebookIcon v-if="p === 'facebook'" /><YouTubeIcon v-else-if="p === 'youtube'" :width="18" /><InstagramIcon v-else :size="16" /></span>
          <span class="flex-1 font-medium text-fg">{{ PLACE_NAME[p] }}</span>
          <span v-if="!slots[p] || slots[p]!.kind === 'checking'" class="spinner" aria-hidden="true" />
          <span :class="line(p).warn ? 'text-warn' : line(p).ok ? 'text-ok' : 'text-fg-2'">{{ line(p).text }}</span>
          <Icon :name="line(p).ok ? 'check' : 'chevron-right'" :size="14" :class="line(p).ok ? 'text-ok' : 'text-fg-3'" />
        </button>
      </li>
    </ul>
    <p v-if="failure" role="alert" class="px-4 pb-2 text-cap text-bad wrap-anywhere">{{ failure }}</p>
    <div class="flex justify-end gap-2 border-t border-line px-4 py-3 max-md:pb-[calc(12px+env(safe-area-inset-bottom))]">
      <button v-if="clear.length || checkingAny" type="button" class="btn btn-primary max-md:flex-1" :disabled="posting || checkingAny || !clear.length" @click="post(clear)">
        <span v-if="posting || checkingAny" class="spinner" aria-hidden="true" />
        {{ checkingAny ? "Checking…" : `Post to ${list(clear.map((p) => PLACE_NAME[p]))}` }}
      </button>
      <p v-else class="flex-1 text-cap text-fg-3">Nothing can go out in one press. Open a line to decide.</p>
    </div>
  </div>

  <!-- One platform's answer. -->
  <div v-else class="flex min-h-0 flex-col" aria-live="polite">
    <div class="space-y-2 px-4 pt-3.5 pb-3">
      <button v-if="target === 'all'" type="button" class="-ml-1.5 flex h-7 items-center gap-1 rounded px-1.5 text-cap text-fg-2 hover:bg-hover hover:text-fg max-md:h-[44px]" @click="((focus = null), (failure = null))">
        <Icon name="chevron-left" :size="14" /> All platforms
      </button>

      <p v-if="!shown || shown.kind === 'checking'" class="flex items-center gap-2.5 py-1 text-small text-fg-2"><span class="spinner" aria-hidden="true" /> Checking {{ PLACE_NAME[focus] }} for this video…</p>

      <template v-else-if="shown.kind === 'clear'">
        <p class="text-small font-semibold text-fg">Not on {{ PLACE_NAME[focus] }}, and nothing like it.</p>
        <p class="text-small text-fg-2 wrap-anywhere">{{ shown.line }}</p>
      </template>

      <template v-else-if="shown.kind === 'there'">
        <template v-if="shown.state.mark === 'done'">
          <p class="flex items-center gap-1.5 text-small font-semibold text-fg"><Icon name="check" :size="14" class="text-ok" /> Already on {{ PLACE_NAME[focus] }}</p>
          <p class="text-small text-fg-2">{{ shown.state.linked ? "You said this post is the same video. Nothing more to post here." : "Sent from this app. Nothing more to post here." }}</p>
        </template>
        <template v-else>
          <p class="text-small font-semibold text-fg">{{ shown.state.mark === "later" ? `Goes to ${PLACE_NAME[focus]} ${when(shown.state.at)}` : `On its way to ${PLACE_NAME[focus]}` }}</p>
          <p class="text-small text-fg-2">Open the movie to see how it stands, or to stop it.</p>
        </template>
      </template>

      <template v-else-if="shown.kind === 'same'">
        <p class="flex items-center gap-1.5 text-small font-semibold text-fg"><Icon name="alert" :size="14" class="text-warn" /> Looks like the same video</p>
        <p class="text-small text-fg-2">Same title and length, not sent from here.</p>
      </template>

      <template v-else-if="shown.kind === 'similar'">
        <p class="flex items-center gap-1.5 text-small font-semibold text-fg"><Icon name="alert" :size="14" class="text-warn" /> A similar story is already out</p>
        <p class="text-small text-fg-2">Not the same video, but close.</p>
      </template>

      <template v-else-if="shown.kind === 'notReady'">
        <p class="text-small font-semibold text-fg">Not ready for {{ PLACE_NAME[focus] }}</p>
        <p class="text-small text-fg-2 wrap-anywhere">{{ shown.reason }}</p>
      </template>

      <template v-else>
        <p class="text-small font-semibold text-fg">Couldn’t check {{ PLACE_NAME[focus] }}</p>
        <p class="text-small text-fg-2 wrap-anywhere">{{ shown.message }}</p>
      </template>

      <!-- The post it found. -->
      <component
        :is="f.url ? 'a' : 'div'"
        v-for="f in shown && 'found' in shown ? [shown.found] : shown && shown.kind === 'there' && shown.state.found ? [shown.state.found] : []"
        :key="`${f.place}-${f.id}`"
        :href="f.url ?? undefined"
        :target="f.url ? '_blank' : undefined"
        :rel="f.url ? 'noopener' : undefined"
        class="flex items-center gap-2.5 rounded-md border border-line px-2.5 py-2"
        :class="{ 'hover:bg-hover': f.url }"
      >
        <span class="grid w-[18px] shrink-0 place-items-center"><FacebookIcon v-if="f.place === 'facebook'" /><YouTubeIcon v-else-if="f.place === 'youtube'" :width="18" /><InstagramIcon v-else :size="16" /></span>
        <span class="min-w-0 flex-1">
          <span class="block truncate text-small text-fg">{{ f.title || "Untitled" }}</span>
          <span class="tnum block truncate text-cap text-fg-3">{{ foundMeta(f) }}</span>
        </span>
        <Icon v-if="f.url" name="arrow-up-right" :size="14" class="shrink-0 text-fg-3" />
      </component>

      <p v-if="shown && 'live' in shown && !shown.live" class="text-cap text-warn">Couldn’t reach {{ PLACE_NAME[focus] }} just now. This rests on its last reading.</p>
      <p v-if="failure" role="alert" class="text-cap text-bad wrap-anywhere">{{ failure }}</p>
    </div>

    <div v-if="shown && shown.kind !== 'checking'" class="flex justify-end gap-2 border-t border-line px-4 py-3 max-md:pb-[calc(12px+env(safe-area-inset-bottom))]">
      <button v-if="shown.kind === 'clear'" type="button" :class="BTN" class="btn-primary" :disabled="posting" @click="post([focus])">
        <span v-if="posting" class="spinner" aria-hidden="true" /> Post to {{ PLACE_NAME[focus] }}
      </button>

      <template v-else-if="shown.kind === 'there'">
        <button v-if="shown.state.linked" type="button" :class="BTN" class="btn-ghost" :disabled="posting" @click="notSame(focus)">Not the same video</button>
        <a v-if="shown.state.mark === 'done' && shown.state.url" :href="shown.state.url" target="_blank" rel="noopener" :class="BTN" class="btn-secondary">View on {{ PLACE_NAME[focus] }} <Icon name="arrow-up-right" :size="14" /></a>
        <RouterLink v-else-if="shown.state.mark !== 'done'" :to="movieTo" :class="BTN" class="btn-secondary">Open the movie</RouterLink>
      </template>

      <template v-else-if="shown.kind === 'same'">
        <button type="button" :class="BTN" class="btn-ghost" :disabled="posting" @click="post([focus], [focus])">Post anyway</button>
        <button type="button" :class="BTN" class="btn-primary" :disabled="posting" @click="same(shown.found)"><span v-if="posting" class="spinner" aria-hidden="true" /> It’s the same video</button>
      </template>

      <template v-else-if="shown.kind === 'similar'">
        <button type="button" :class="BTN" class="btn-ghost" :disabled="posting" @click="emit('close')">Don’t post</button>
        <button type="button" :class="BTN" class="btn-secondary" :disabled="posting" @click="post([focus], [focus])"><span v-if="posting" class="spinner" aria-hidden="true" /> Post anyway</button>
      </template>

      <RouterLink v-else-if="shown.kind === 'notReady'" :to="movieTo" :class="BTN" class="btn-secondary">Open the movie</RouterLink>
      <button v-else type="button" :class="BTN" class="btn-secondary" @click="check(focus)">Try again</button>
    </div>
  </div>
</template>

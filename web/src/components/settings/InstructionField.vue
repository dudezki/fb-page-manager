<script setup lang="ts">
import { computed, ref } from "vue";
import { api, ApiError, type PageSettings } from "../../api";
import { wordDiff } from "../../lib/wordDiff";
import AiStatus from "../AiStatus.vue";
import Icon from "../Icon.vue";

/**
 * The Page's custom caption instruction, with "Generate with AI" happening in place: while the AI drafts,
 * the text dims under an overlay; the draft then shows in the same box with new wording in blue, to Accept
 * or Discard. Nothing is saved here: Accept only puts the draft in the form.
 */
const props = defineProps<{ pageId: string; settings: PageSettings; rules: string[] }>();
const text = defineModel<string>({ required: true });
const emit = defineEmits<{ accepted: [postCount: number]; discarded: []; busy: [busy: boolean] }>();

type State = "idle" | "loading" | "thin" | "error" | "review";
const state = ref<State>("idle");
const message = ref("");
const draft = ref<{ instruction: string; postCount: number } | null>(null);
const original = ref("");
const withoutInsights = ref(false);
const startedAt = ref(0);
const box = ref<HTMLTextAreaElement | null>(null);
const boxHeight = ref<number | null>(null);
let run = 0; // Cancel, or a newer request, makes an older answer irrelevant

const steps = computed(() =>
  withoutInsights.value
    ? ["Reading the category, persona and role…", "Drafting the instruction…"]
    : ["Reading this Page's posts…", "Studying the persona…", "Drafting the instruction…"],
);
const runs = computed(() => (draft.value ? wordDiff(original.value, draft.value.instruction) : []));
const hadText = computed(() => !!original.value.trim());

function setState(s: State) {
  state.value = s;
  emit("busy", s === "loading" || s === "review");
}

/** Starts a draft from the form as it is now. */
async function start(opts: { withoutInsights?: boolean } = {}) {
  const mine = ++run;
  withoutInsights.value = !!opts.withoutInsights;
  original.value = text.value;
  boxHeight.value = box.value?.offsetHeight ?? null;
  startedAt.value = Date.now();
  setState("loading");
  try {
    const result = await api.draftInstruction(props.pageId, {
      settings: props.settings,
      rules: props.rules,
      withoutInsights: withoutInsights.value || undefined,
    });
    if (mine !== run) return;
    draft.value = { instruction: result.instruction, postCount: result.postCount };
    setState("review");
  } catch (e) {
    if (mine !== run) return;
    message.value = e instanceof Error ? e.message : String(e);
    // 409 is the server saying this Page has too few posts with insights.
    setState(e instanceof ApiError && e.status === 409 ? "thin" : "error");
  }
}

function cancel() {
  run++;
  setState("idle");
  emit("discarded");
}

function accept() {
  if (!draft.value) return;
  text.value = draft.value.instruction;
  emit("accepted", draft.value.postCount);
  draft.value = null;
  setState("idle");
}

/** Puts the original instruction back exactly; it was never changed. */
function discard() {
  draft.value = null;
  setState("idle");
  emit("discarded");
}

defineExpose({ start, busy: computed(() => state.value === "loading" || state.value === "review") });
</script>

<template>
  <div aria-live="polite">
    <div v-if="state === 'thin'" class="mt-3 flex items-start gap-3 rounded-lg bg-warn-soft px-4 py-3">
      <Icon name="alert" class="mt-0.5 text-warn" />
      <div class="min-w-0 flex-1">
        <p class="text-small font-medium">{{ message }}</p>
        <p class="mt-0.5 text-small text-fg-2">It can still draft from the category, persona and role. Your instruction is unchanged.</p>
        <div class="mt-2.5 flex flex-wrap gap-2">
          <button type="button" class="btn btn-secondary" @click="start({ withoutInsights: true })">Draft without insights</button>
          <button type="button" class="btn btn-ghost" @click="discard">Not now</button>
        </div>
      </div>
    </div>
    <div v-else-if="state === 'error'" role="alert" class="mt-3 flex items-start gap-3 rounded-lg bg-bad-soft px-4 py-3">
      <Icon name="alert" class="mt-0.5 text-bad" />
      <div class="min-w-0 flex-1">
        <p class="text-small font-medium">Couldn't get a draft.</p>
        <p class="mt-0.5 text-small text-fg-2">{{ message }} Your instruction is unchanged.</p>
        <div class="mt-2.5 flex flex-wrap gap-2">
          <button type="button" class="btn btn-secondary" @click="start({ withoutInsights })">Try again</button>
          <button type="button" class="btn btn-ghost" @click="discard">Close</button>
        </div>
      </div>
    </div>

    <div class="relative mt-3">
      <!-- Draft ready: same box, read-only, new wording in blue. -->
      <div
        v-if="state === 'review' && draft"
        class="field ai-reveal overflow-y-auto font-mono text-cap leading-relaxed whitespace-pre-wrap break-words outline-1 outline-accent [border-color:var(--color-accent)]"
        :style="boxHeight ? { height: `${boxHeight}px` } : undefined"
        role="region"
        aria-label="AI draft of the caption instruction. New wording is marked as inserted."
        tabindex="0"
      >
        <template v-for="(r, i) in runs" :key="i"
          ><ins v-if="r.added" class="text-accent no-underline">{{ r.text }}</ins
          ><span v-else>{{ r.text }}</span></template
        >
      </div>
      <label v-else class="block">
        <span class="sr-only">Custom caption instruction</span>
        <textarea
          ref="box"
          v-model="text"
          rows="16"
          maxlength="12000"
          spellcheck="false"
          :readonly="state === 'loading'"
          :aria-busy="state === 'loading' || undefined"
          class="field font-mono text-cap leading-relaxed transition-opacity duration-200 motion-reduce:transition-none"
          :class="state === 'loading' && 'opacity-30'"
        />
      </label>

      <!-- Drafting: overlay on the existing text. -->
      <div v-if="state === 'loading'" class="pointer-events-none absolute inset-0 overflow-hidden rounded-md">
        <div
          class="absolute inset-0 bg-[linear-gradient(110deg,color-mix(in_srgb,var(--color-ai-1)_4%,transparent),color-mix(in_srgb,var(--color-ai-2)_10%,transparent),color-mix(in_srgb,var(--color-ai-1)_4%,transparent))]"
        />
        <div
          class="pointer-events-auto absolute top-3 left-3 flex max-w-[calc(100%-1.5rem)] items-center gap-1 rounded-full border border-line-strong bg-raised py-0.5 pr-1 pl-2.5"
        >
          <AiStatus state="working" :steps="steps" :started-at="startedAt" class="min-w-0" />
          <button type="button" class="btn btn-ghost h-7 rounded-full px-2.5 text-small" @click="cancel">Cancel</button>
        </div>
        <div class="absolute inset-x-4 top-16 space-y-3" aria-hidden="true">
          <span v-for="w in ['72%', '86%', '58%', '66%', '50%']" :key="w" class="ai-ghost" :style="{ width: w }" />
        </div>
      </div>
    </div>

    <div v-if="state === 'review'" class="mt-3 flex flex-wrap items-center gap-x-2 gap-y-2">
      <button type="button" class="btn bg-ok text-app hover:brightness-110" @click="accept"><Icon name="check" /> Accept</button>
      <button v-if="hadText" type="button" class="btn btn-secondary" @click="discard">Discard</button>
      <p v-if="hadText" class="ml-auto flex items-center gap-3.5 text-cap text-fg-3">
        <span class="flex items-center gap-1.5"><span class="size-2.5 rounded-sm bg-accent" aria-hidden="true" /> New wording</span>
        <span class="flex items-center gap-1.5"><span class="size-2.5 rounded-sm bg-fg" aria-hidden="true" /> Kept from your instruction</span>
      </p>
    </div>
  </div>
</template>

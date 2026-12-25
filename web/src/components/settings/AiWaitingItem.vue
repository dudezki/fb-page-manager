<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from "vue";
import { ago } from "../../format";
import { aiIntegrationsApi, askOf, facebookLink, wordsOf, type Action, type LoggedAction } from "../../lib/aiIntegrations";
import Icon from "../Icon.vue";

/**
 * Something an AI app prepared that waits for a yes (Figma 83, A and E). One line on larger screens; pressing it opens
 * the whole text and pictures. Phones always show everything. Once answered, the buttons give way to what came of it.
 */
const props = defineProps<{ action: LoggedAction; primary: boolean }>();
const emit = defineEmits<{ settled: [action: Action] }>();

const query = matchMedia("(max-width: 767px)");
const phone = ref(query.matches);
const onSize = () => (phone.value = query.matches);
query.addEventListener("change", onSize);
onBeforeUnmount(() => query.removeEventListener("change", onSize));

const opened = ref(false);
const whole = computed(() => phone.value || opened.value);
const ask = computed(() => askOf(props.action));
/** Videos have no picture to show here. */
const pictures = computed(() => (["publish_photo", "schedule_post", "update_video_thumbnail"].includes(props.action.tool) ? (props.action.input.media ?? []) : []));

const missing = ref<number[]>([]);

const busy = ref<"yes" | "no" | null>(null);
const error = ref<string | null>(null);
async function answer(yes: boolean) {
  if (busy.value) return;
  busy.value = yes ? "yes" : "no";
  error.value = null;
  try {
    if (yes) emit("settled", await aiIntegrationsApi.approve(props.action.id));
    else {
      await aiIntegrationsApi.decline(props.action.id);
      emit("settled", { ...props.action, status: "declined" });
    }
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    busy.value = null;
  }
}

const link = computed(() => facebookLink(props.action));
const outcome = computed(() => {
  switch (props.action.status) {
    case "done":
      return { tone: "result-ok", text: props.action.input.scheduled_for ? "Scheduled" : ask.value.danger ? "Deleted" : "Done" };
    case "running":
      return { tone: "text-fg-2", text: "Facebook is still working on it" };
    case "unknown":
      return { tone: "text-warn", text: "May have gone through. Check the Page." };
    case "declined":
      return { tone: "text-fg-2", text: "Declined" };
    default:
      return { tone: "result-bad", text: props.action.error ?? "It didn't go through." };
  }
});
</script>

<template>
  <li class="flex flex-wrap gap-x-4 gap-y-3 border-b border-line px-4 py-3 max-md:flex-col max-md:px-0 max-md:py-5 lg:px-6" :class="whole ? 'items-start' : 'items-center'">
    <component
      :is="phone ? 'div' : 'button'"
      :type="phone ? undefined : 'button'"
      :aria-expanded="phone ? undefined : opened"
      class="flex min-w-0 flex-1 basis-[260px] gap-4 rounded-sm text-left max-md:w-full max-md:basis-auto"
      :class="whole ? 'flex-col items-start' : 'items-center'"
      @click="phone || (opened = !opened)"
    >
      <span v-if="pictures.length" class="shrink-0" :class="whole ? 'grid w-full gap-2 md:max-w-[360px]' : ''">
        <template v-for="(_m, i) in whole ? pictures : pictures.slice(0, 1)" :key="i">
          <img
            v-if="!missing.includes(i)"
            :src="aiIntegrationsApi.picture(action.id, i)"
            :alt="pictures.length > 1 ? `Photo ${i + 1} of ${pictures.length}` : 'The photo'"
            class="rounded-md bg-raised"
            :class="whole ? 'max-h-[70dvh] min-h-[120px] w-full object-contain' : 'size-11 object-cover'"
            @error="missing.push(i)"
          />
          <span v-else class="flex items-center justify-center gap-2 rounded-md bg-raised text-small text-fg-2" :class="whole ? 'min-h-[120px] w-full' : 'size-11'"
            ><Icon name="alert" :size="16" class="text-warn" /><span :class="{ 'sr-only': !whole }">This photo can't be shown</span></span
          >
        </template>
      </span>
      <span class="min-w-0" :class="whole ? 'w-full max-w-[65ch]' : 'flex-1'">
        <span class="tnum block text-body font-medium text-fg max-md:text-[17px] max-md:leading-[22px]" :class="{ truncate: !whole }">{{ ask.title }}</span>
        <template v-if="whole">
          <span class="mt-2 block text-body wrap-anywhere whitespace-pre-line text-fg-2 max-md:mt-3 max-md:text-[15px]">{{ wordsOf(action, true) }}</span>
          <span class="mt-2 block text-small text-fg-3 max-md:mt-3">From {{ action.app }}, {{ ago(action.createdAt) }}</span>
        </template>
        <span v-else class="mt-0.5 flex text-small text-fg-3">
          <span class="truncate">{{ wordsOf(action) }}</span>
          <span class="shrink-0 whitespace-pre">  ·  {{ action.app }}, {{ ago(action.createdAt) }}</span>
        </span>
        <span v-if="error" role="alert" class="result-bad mt-1 block text-small">{{ error }}</span>
      </span>
    </component>

    <div v-if="action.status === 'waiting'" class="flex shrink-0 gap-3 max-md:w-full max-md:flex-col-reverse">
      <button type="button" class="btn btn-ghost" :disabled="!!busy" @click="answer(false)">{{ ask.no }}</button>
      <button
        type="button"
        class="btn"
        :class="ask.danger ? 'bg-bad-soft text-bad hover:brightness-125' : primary ? 'btn-primary' : 'btn-secondary'"
        :disabled="!!busy"
        :aria-busy="busy === 'yes'"
        @click="answer(true)"
      >
        <!-- The label keeps its room under the spinner, so the button doesn't change size. -->
        <span class="grid place-items-center"
          ><span class="col-start-1 row-start-1" :class="{ 'opacity-0': busy === 'yes' }">{{ ask.yes }}</span
          ><span v-if="busy === 'yes'" class="spinner col-start-1 row-start-1" aria-hidden="true"
        /></span>
      </button>
    </div>
    <p v-else role="status" class="flex min-h-8 max-w-[360px] flex-wrap items-center gap-x-4 text-small max-md:max-w-none">
      <span :class="outcome.tone">{{ outcome.text }}</span>
      <a v-if="link" :href="link" target="_blank" rel="noopener noreferrer" class="flex items-center gap-1 font-medium text-accent hover:underline max-md:min-h-11">Open on Facebook <Icon name="arrow-up-right" :size="14" /></a>
    </p>
  </li>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from "vue";
import EmptyState from "../components/EmptyState.vue";
import SkeletonRegion from "../components/SkeletonRegion.vue";
import AiWaitingItem from "../components/settings/AiWaitingItem.vue";
import BoneLine from "../components/skeletons/BoneLine.vue";
import { useSkeleton } from "../composables/useSkeleton";
import { aiIntegrationsApi, type Action, type LoggedAction } from "../lib/aiIntegrations";
import { isAway, onBack } from "../lib/attention";

/** One thing an AI app prepared (Figma 85, C): where the link in its chat leads. The rest is in Settings › AI integrations. */
const props = defineProps<{ id: string }>();

const action = ref<LoggedAction | null>(null);
const state = ref<"loading" | "ready" | "gone" | "error">("loading");
const skeleton = useSkeleton(() => state.value === "loading");

async function load() {
  try {
    const waiting = (await aiIntegrationsApi.overview()).waiting.find((a) => a.id === props.id);
    const found = waiting ?? (await aiIntegrationsApi.activity()).actions.find((a) => a.id === props.id);
    // The server drops a message's text once it is answered; here it stays until the person leaves.
    if (found) action.value = action.value && found.status !== "waiting" ? { ...action.value, ...found, input: action.value.input } : found;
    state.value = action.value ? "ready" : "gone";
  } catch {
    if (!action.value) state.value = "error";
  }
}
function settled(a: Action) {
  if (action.value) action.value = { ...action.value, ...a, input: action.value.input };
}

let timer: number | undefined;
let stopOnBack = () => {};
onMounted(() => {
  void load();
  timer = window.setInterval(() => !isAway() && void load(), 15_000);
  stopOnBack = onBack(() => void load());
});
onBeforeUnmount(() => {
  window.clearInterval(timer);
  stopOnBack();
});
</script>

<template>
  <div class="pt-6 max-md:px-4 max-md:pt-4">
    <h1 class="text-page font-semibold md:border-b md:border-line md:px-4 md:pb-4 lg:px-6">Waiting for you</h1>
    <SkeletonRegion v-if="skeleton" label="Loading the request…" class="py-4 md:px-4 lg:px-6">
      <BoneLine :line="20" class="w-64 max-w-full" />
      <BoneLine :line="18" class="mt-2 w-40" />
      <span class="bone mt-4 block h-20 w-3/5 rounded-lg" />
    </SkeletonRegion>
    <p v-else-if="state === 'error'" role="alert" class="flex items-center gap-3 py-6 text-small text-fg-2 md:px-4 lg:px-6">
      Couldn't load this request.
      <button type="button" class="font-medium text-accent hover:underline max-md:min-h-11" @click="load">Try again</button>
    </p>
    <ul v-else-if="action" class="fade-in"><AiWaitingItem :action="action" :primary="true" open @settled="settled" @stale="load" /></ul>
    <EmptyState v-else-if="state === 'gone'" graphic="done" title="Nothing to answer here" text="This request was settled a while ago, or belongs to another workspace.">
      <RouterLink :to="{ name: 'ai-integrations' }" class="btn btn-secondary">AI integrations</RouterLink>
    </EmptyState>
  </div>
</template>

<script setup lang="ts">
import { nextTick, onMounted, reactive, ref, watch } from "vue";
import { useRoute } from "vue-router";
import { api } from "../../api";
import type { SpendBudget } from "../../lib/spendApi";
import { useAppStore } from "../../stores/app";
import Dropdown from "../Dropdown.vue";

/**
 * The monthly AI budget, beside the spending it limits: one group of controls ending in Save. It saves only its own
 * three settings, so the workspace defaults are left as they are. Links that mean "change the budget" carry
 * #ai-budget, which scrolls here and puts the cursor in the amount.
 */
const props = defineProps<{ budget: SpendBudget }>();
const emit = defineEmits<{ saved: [] }>();
const store = useAppStore();
const route = useRoute();

const WHEN_OVER = [
  { value: "pause", label: "Pause AI features" },
  { value: "warn", label: "Only warn me" },
] as const;
// Filled once: a report reloading behind the form must not undo what is being typed.
const form = reactive({ usd: props.budget.budgetUsd, warnPct: props.budget.warnPct, whenOver: props.budget.whenOver });
const busy = ref(false);
const msg = ref<{ ok: boolean; text: string } | null>(null);
const el = ref<HTMLFormElement | null>(null);
const amount = ref<HTMLInputElement | null>(null);

async function focusIfAsked() {
  if (route.hash !== "#ai-budget") return;
  await nextTick();
  el.value?.scrollIntoView({ block: "start" });
  amount.value?.focus({ preventScroll: true });
}
onMounted(focusIfAsked);
watch(() => route.hash, focusIfAsked);

async function save() {
  busy.value = true;
  msg.value = null;
  try {
    const s = (await api.saveSettings({ aiBudgetUsd: form.usd, aiBudgetWarnPct: form.warnPct, aiBudgetWhenOver: form.whenOver })).settings;
    Object.assign(form, { usd: s.aiBudgetUsd, warnPct: s.aiBudgetWarnPct, whenOver: s.aiBudgetWhenOver });
    msg.value = { ok: true, text: "Budget saved." };
    void store.refreshBudget();
    emit("saved");
  } catch (e) {
    msg.value = { ok: false, text: e instanceof Error ? e.message : String(e) };
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <form id="ai-budget" ref="el" class="flex scroll-mt-4 flex-wrap items-center gap-x-4 gap-y-2" aria-label="Monthly AI budget" @submit.prevent="save">
    <div class="grid min-w-0 grid-cols-2 divide-line-strong rounded-md border border-line-strong max-md:w-full md:flex md:divide-x">
      <label class="flex h-[48px] min-w-0 flex-col justify-center border-line-strong px-3 max-md:border-b">
        <span class="text-cap text-fg-2">Monthly budget</span>
        <span class="flex items-center text-small font-medium max-md:text-[16px]"
          >$<input id="ai-budget-amount" ref="amount" v-model.number="form.usd" type="number" min="0" max="10000" step="0.01" required inputmode="decimal" class="tnum w-24 min-w-0 bg-transparent pl-0.5 outline-offset-4"
        /></span>
      </label>
      <label class="flex h-[48px] min-w-0 flex-col justify-center border-line-strong px-3 max-md:border-b max-md:border-l">
        <span class="text-cap text-fg-2">Warn me at</span>
        <span class="flex items-center text-small font-medium max-md:text-[16px]"
          ><input v-model.number="form.warnPct" type="number" min="1" max="100" step="1" required inputmode="numeric" class="tnum w-[calc(3ch+18px)] bg-transparent outline-offset-4" />%</span
        >
      </label>
      <Dropdown v-model="form.whenOver" :options="WHEN_OVER" label="When it runs out" label-at="above" grouped class="border-line-strong max-md:col-span-2 max-md:border-b" />
      <button class="h-[48px] px-4 text-small font-medium text-accent outline-offset-[-2px] transition-colors hover:bg-hover disabled:opacity-60 max-md:col-span-2 max-md:rounded-b-md md:rounded-r-md" :disabled="busy">
        {{ busy ? "Saving…" : "Save" }}
      </button>
    </div>
    <!-- One row for the note and the result, so saving never moves what is below. -->
    <p v-if="msg" role="status" class="min-w-0 flex-1 basis-60 text-cap max-md:min-h-8" :class="msg.ok ? 'result-ok' : 'result-bad'">{{ msg.text }}</p>
    <p v-else class="min-w-0 flex-1 basis-60 text-cap text-fg-3 max-md:min-h-8">For everything AI makes in a calendar month, on all Pages. Set 0 for no budget.</p>
  </form>
</template>

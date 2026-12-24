<script setup lang="ts">
import { computed } from "vue";
import { RouterLink } from "vue-router";
import { usd } from "../format";
import Icon from "./Icon.vue";
import type { SpendBudget } from "../lib/spendApi";

/** Shown on every screen from the warning level of the monthly AI budget. Super admin only. */
const props = defineProps<{ budget: SpendBudget }>();
const over = computed(() => props.budget.level === "over");
const text = computed(() => {
  const b = props.budget;
  if (!over.value) return `AI spend is at ${Math.round((b.spentUsd / b.budgetUsd) * 100)}% of this month's ${usd(b.budgetUsd)} budget.`;
  if (b.whenOver === "warn") return `AI spend has passed this month's ${usd(b.budgetUsd)} budget. AI is still running.`;
  return `This month's ${usd(b.budgetUsd)} AI budget is used up. AI features are paused until next month.`;
});
</script>

<template>
  <div role="status" class="flex flex-wrap items-center gap-x-2.5 gap-y-1 px-4 py-2.5 text-small md:px-6 lg:px-8" :class="over ? 'bg-bad-soft text-bad' : 'bg-warn-soft text-warn'">
    <Icon name="alert" class="shrink-0" />
    <span class="min-w-0 flex-1 basis-60">{{ text }}</span>
    <RouterLink :to="over ? { name: 'ai-spend', hash: '#ai-budget' } : { name: 'ai-spend' }" class="font-medium whitespace-nowrap hover:underline">{{ over ? "Raise budget" : "Open AI spend" }}</RouterLink>
  </div>
</template>

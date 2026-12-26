<script setup lang="ts">
import { computed } from "vue";
import { RouterLink, useRoute } from "vue-router";

/**
 * Home's tabs, for the super admin on tablet and desktop: the dashboard, what the Page earned, its content plan and
 * its audience.
 * Each has its own address. What a tab can do (asking the AI for suggestions) goes in the slot, at the row's end.
 * `ideas` and `audience` are the counts beside their tabs, once known.
 */
const props = defineProps<{ ideas?: number; audience?: number }>();
const route = useRoute();
const tabs = computed(() => [
  { name: "home", label: "Overview", count: 0, unit: "" },
  { name: "earnings", label: "Earnings", count: 0, unit: "" },
  { name: "page-data", label: "Content plan", count: props.ideas ?? 0, unit: props.ideas === 1 ? "idea" : "ideas" },
  { name: "audience", label: "Audience", count: props.audience ?? 0, unit: props.audience === 1 ? "suggestion" : "suggestions" },
]);
</script>

<template>
  <div class="mb-6 flex items-center gap-3 border-b border-line max-md:hidden">
    <nav aria-label="Home sections" class="flex flex-1 gap-1">
      <RouterLink
        v-for="t in tabs"
        :key="t.name"
        :to="{ name: t.name }"
        :aria-current="route.name === t.name ? 'page' : undefined"
        class="-mb-px flex h-9 items-center gap-1.5 border-b-2 px-3 text-small whitespace-nowrap"
        :class="route.name === t.name ? 'border-accent font-medium text-fg' : 'border-transparent text-fg-2 hover:text-fg'"
      >
        {{ t.label }}
        <span v-if="t.count" class="tnum text-cap font-normal text-fg-3">{{ t.count }}<span class="sr-only"> {{ t.unit }}</span></span>
      </RouterLink>
    </nav>
    <div v-if="$slots.default" class="mb-1 flex min-w-0 items-center gap-3"><slot /></div>
  </div>
</template>

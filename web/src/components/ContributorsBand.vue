<script setup lang="ts">
import { computed } from "vue";
import type { ContributorStat } from "../api";
import { num } from "../format";
import Avatar from "./Avatar.vue";

/** Home band for the super admin: where each contributor's uploads stand and the views they earned. */
const props = defineProps<{ people: ContributorStat[] }>();

const STATUSES = [
  { key: "published", label: "Published", short: "published", cls: "bg-ok" },
  { key: "scheduled", label: "Scheduled", short: "scheduled", cls: "bg-accent" },
  { key: "waiting", label: "Waiting for review", short: "waiting", cls: "bg-warn" },
  { key: "failed", label: "Failed", short: "failed", cls: "bg-bad" },
  { key: "removed", label: "Removed from Facebook", short: "removed", cls: "bg-line-strong" },
] as const;
/** "Removed" is rare, so its key is listed only when someone has one. */
const legend = computed(() => STATUSES.filter((s) => s.key !== "removed" || props.people.some((p) => p.removed > 0)));

const rows = computed(() =>
  props.people.map((p) => {
    const parts = STATUSES.filter((s) => p[s.key] > 0).map((s) => ({ ...s, count: p[s.key] }));
    return { ...p, parts, summary: parts.map((s) => `${s.count} ${s.short}`).join(" · ") };
  }),
);
</script>

<template>
  <section class="panel overflow-hidden" aria-labelledby="contributors-h">
    <div class="flex flex-wrap items-center gap-x-5 gap-y-2 px-5 pt-4 pb-3.5">
      <h2 id="contributors-h" class="flex-1 text-section font-semibold whitespace-nowrap">Contributors, last 28 days</h2>
      <ul class="flex flex-wrap gap-x-5 gap-y-1 text-cap text-fg-2" aria-label="Status colours">
        <li v-for="s in legend" :key="s.key" class="flex items-center gap-1.5">
          <span class="size-2 rounded-full" :class="s.cls" aria-hidden="true" />{{ s.label }}
        </li>
      </ul>
    </div>

    <div class="overflow-hidden border-t border-line">
      <ul class="-mt-px -ml-px grid sm:grid-cols-2 lg:grid-cols-4">
        <li v-for="p in rows" :key="p.id" class="min-w-0 border-t border-l border-line px-5 py-4">
          <p class="flex items-center gap-2">
            <Avatar :name="p.name" :size="28" />
            <span class="truncate text-body font-medium">{{ p.name }}</span>
          </p>
          <p class="tnum mt-3 flex items-baseline gap-1.5">
            <span class="text-stat font-semibold">{{ p.uploads }}</span>
            <span class="text-small text-fg-2">{{ p.uploads === 1 ? "upload" : "uploads" }}</span>
          </p>
          <div
            class="mt-3 flex h-2 gap-0.5 overflow-hidden rounded-sm"
            :class="{ 'bg-raised': !p.uploads }"
            role="img"
            :aria-label="p.uploads ? `Uploads by status: ${p.summary}` : 'No uploads'"
          >
            <span v-for="s in p.parts" :key="s.key" class="min-w-1 rounded-sm" :class="s.cls" :style="{ flexGrow: s.count }" />
          </div>
          <p class="tnum mt-3 text-cap text-fg-3">{{ p.uploads ? p.summary : "No uploads in the last 28 days" }}</p>
          <p v-if="p.uploads" class="tnum mt-3 flex flex-wrap items-baseline gap-x-1.5 text-small">
            <template v-if="p.views !== null">
              <span class="font-medium">{{ num(p.views) }} views</span>
              <span class="text-cap text-fg-3">{{ num(p.viewsPerMovie) }} per movie</span>
            </template>
            <span v-else class="text-cap text-fg-3">{{ p.published ? "Views not synced yet" : "No published movies yet" }}</span>
          </p>
        </li>
      </ul>
    </div>
  </section>
</template>

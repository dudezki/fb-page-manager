<script setup lang="ts">
import { computed } from "vue";
import { num } from "../../format";
import type { PageSignals } from "../../lib/pageDataApi";

/**
 * "What the AI read": the computed figures behind every suggestion. Only what the Page's own data supports;
 * Facebook no longer reports audience age, gender or location, so none are shown.
 */
const props = defineProps<{ signals: PageSignals }>();

const followerNote = computed(() => {
  const c = props.signals.followers?.change28;
  if (c === null || c === undefined) return "Followers";
  return `Followers · ${c >= 0 ? "+" : "−"}${num(Math.abs(c))} in 28 days`;
});
const rate = computed(() => (props.signals.engagementRate28 === null ? null : `${(props.signals.engagementRate28 * 100).toFixed(1)}%`));
const hasFigures = computed(() => !!(props.signals.followers || rate.value || props.signals.bestTime));
</script>

<template>
  <aside aria-labelledby="ai-read-h" class="flex flex-col">
    <h2 id="ai-read-h" class="mb-4 text-small font-medium text-fg-2">What the AI read</h2>

    <dl v-if="hasFigures" class="flex flex-col gap-5">
      <div v-if="signals.followers" class="flex flex-col-reverse">
        <dt class="text-cap text-fg-3">{{ followerNote }}</dt>
        <dd class="tnum text-stat font-semibold">{{ num(signals.followers.value) }}</dd>
      </div>
      <div v-if="rate" class="flex flex-col-reverse">
        <dt class="text-cap text-fg-3">Engagement · last 28 days, of reach</dt>
        <dd class="tnum text-stat font-semibold">{{ rate }}</dd>
      </div>
      <div v-if="signals.bestTime" class="flex flex-col-reverse">
        <dt class="text-cap text-fg-3">Best time to post · {{ signals.bestTime.lift.toFixed(1) }}× median views ({{ signals.bestTime.posts }} posts)</dt>
        <dd class="text-stat font-semibold">{{ signals.bestTime.label }}</dd>
      </div>
    </dl>
    <p v-else class="text-small text-fg-3">No insights yet. They arrive with the next sync from Facebook.</p>

    <template v-if="signals.bestPosts.length">
      <hr class="my-6 border-line" />
      <h3 class="mb-3 text-small font-medium text-fg-2">Best posts (90 days)</h3>
      <ul class="flex flex-col gap-3">
        <li v-for="(p, i) in signals.bestPosts" :key="i" class="flex min-w-0 items-center gap-3">
          <img v-if="p.thumbnailUrl" :src="p.thumbnailUrl" alt="" loading="lazy" class="size-9 shrink-0 rounded bg-raised object-cover" />
          <span v-else class="size-9 shrink-0 rounded bg-raised" aria-hidden="true" />
          <span class="min-w-0 flex-1">
            <a v-if="p.permalink" :href="p.permalink" target="_blank" rel="noopener" class="block truncate text-small hover:underline">{{ p.name }} · {{ p.format }}</a>
            <span v-else class="block truncate text-small">{{ p.name }} · {{ p.format }}</span>
            <span class="tnum block truncate text-cap text-fg-3">
              <template v-if="p.views !== null">{{ num(p.views) }} views</template>
              <template v-if="p.views !== null && p.engagements !== null"> · </template>
              <template v-if="p.engagements !== null">{{ num(p.engagements) }} engagements</template>
            </span>
          </span>
        </li>
      </ul>
    </template>
  </aside>
</template>

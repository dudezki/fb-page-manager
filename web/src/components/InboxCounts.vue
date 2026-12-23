<script setup lang="ts">
import { computed } from "vue";
import type { ThreadKind } from "../lib/inboxApi";
import { useLiveStore } from "../stores/live";
import CountBadge from "./CountBadge.vue";
import Icon from "./Icon.vue";

/**
 * Comments and messages waiting on the Page, as two links into its Inbox (Figma 49): the lower half of the outlined
 * Page block in the sidebar. `compact`: two flat 44 px icons for the phone's top bar, the count on the icon's corner.
 */
const props = defineProps<{ pageId: string; compact?: boolean }>();
const live = useLiveStore();

const items = computed(() =>
  (["comment", "message"] as ThreadKind[]).map((kind) => {
    const n = live.of(props.pageId)[kind];
    const what = kind === "comment" ? `${n} to answer` : `${n} unread`;
    return {
      kind,
      n,
      open: live.openKind === kind,
      label: `${kind === "comment" ? "Comments" : "Messages"}: ${n ? what : "nothing waiting"}`,
      // With nothing waiting, open the whole list rather than an empty filter.
      to: { name: "inbox", query: { ...(kind === "comment" ? { kind } : {}), ...(n ? { show: "waiting" } : {}) } },
    };
  }),
);
</script>

<template>
  <div class="flex" :class="compact ? 'shrink-0' : 'divide-x divide-line'">
    <RouterLink
      v-for="i in items"
      :key="i.kind"
      :to="i.to"
      :aria-label="i.label"
      :title="compact ? undefined : i.kind === 'comment' ? 'Comments' : 'Messages'"
      :aria-current="i.open ? 'page' : undefined"
      class="relative flex items-center justify-center transition-colors hover:bg-hover active:bg-hover"
      :class="[compact ? 'size-[44px] rounded-full' : 'h-9 flex-1 gap-2 first:rounded-bl-[5px] last:rounded-br-[5px]', i.open ? 'text-accent' : i.n ? 'text-fg' : 'text-fg-3 hover:text-fg']"
    >
      <Icon :name="i.kind" :size="compact ? 22 : 18" />
      <CountBadge v-if="i.n" :n="i.n" :class="{ 'absolute top-[3px] left-[23px]': compact }" />
    </RouterLink>
  </div>
</template>

<script setup lang="ts">
import { computed } from "vue";
import type { BatchStatus } from "../api";

const props = defineProps<{ status: BatchStatus }>();

const look = computed(() => {
  return {
    new: { label: "New", cls: "bg-fg text-app" },
    in_progress: { label: "In progress", cls: "bg-raised text-fg-2 ring-1 ring-line-strong ring-inset" },
    uploading: { label: "Uploading", cls: "bg-raised text-fg-2 ring-1 ring-line-strong ring-inset" },
    scheduled: { label: "Scheduled", cls: "bg-raised text-fg-2 ring-1 ring-line-strong ring-inset" },
    published: { label: "Published", cls: "bg-ok-soft text-ok" },
    failed: { label: "Failed", cls: "bg-bad-soft text-bad" },
    removed: { label: "Removed", cls: "bg-raised text-fg-2 ring-1 ring-line-strong ring-inset" },
  }[props.status];
});
</script>

<template>
  <span class="inline-flex h-[22px] items-center gap-1.5 rounded-full px-2 text-cap font-medium whitespace-nowrap" :class="look.cls">
    <span v-if="status === 'uploading'" class="size-1.5 animate-pulse rounded-full bg-current" aria-hidden="true" />
    {{ look.label }}
  </span>
</template>

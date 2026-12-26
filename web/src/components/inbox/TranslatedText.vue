<script setup lang="ts">
import { computed } from "vue";
import { modelName, replyCost } from "../../lib/automationApi";
import type { ItemTranslation } from "../../lib/inboxApi";

/** The translation, under the original in the same bubble. Plain text: it comes from a stranger's words. */
const props = defineProps<{ result: ItemTranslation }>();
const made = computed(() => [modelName(props.result.provider), replyCost(props.result.costUsd)].filter(Boolean).join(" · "));
</script>

<template>
  <div role="status" class="mt-2 border-t border-line-strong pt-2">
    <p lang="en" class="text-body break-words whitespace-pre-line">{{ result.text }}</p>
    <p class="mt-1 flex flex-wrap gap-x-2 text-cap text-fg-2"><span>Translated{{ result.language ? ` from ${result.language}` : "" }}</span><span class="text-fg-3">{{ made }}</span></p>
  </div>
</template>

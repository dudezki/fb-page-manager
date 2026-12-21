<script setup lang="ts">
import { computed } from "vue";
import type { PageDataSuggestion } from "../../lib/pageDataApi";
import Icon from "../Icon.vue";
import { textDiff } from "./textDiff";

/**
 * An AI suggestion under its field: what would change against the text in the field now (removed words struck
 * through, added words marked), why, and which model wrote it. Using it only fills the field.
 */
const props = defineProps<{ suggestion: PageDataSuggestion; current: string; busy?: boolean }>();
defineEmits<{ use: []; dismiss: [] }>();

const parts = computed(() => textDiff(props.current, props.suggestion.proposed));
</script>

<template>
  <div class="mt-2 rounded-md bg-accent-soft px-4 py-3" role="group" :aria-label="`Suggested ${suggestion.field}`">
    <div class="mb-1.5 flex items-center gap-2 text-cap">
      <Icon name="sparkles" :size="14" class="text-accent" />
      <span class="font-medium text-accent">Suggested</span>
      <span class="ml-auto truncate text-fg-3">{{ suggestion.provider }}</span>
    </div>
    <p class="text-small leading-relaxed whitespace-pre-wrap">
      <template v-for="(p, i) in parts" :key="i">
        <del v-if="p.kind === 'removed'" class="text-bad decoration-1"><span class="sr-only">removed: </span>{{ p.text }}</del>
        <ins v-else-if="p.kind === 'added'" class="text-ok no-underline"><span class="sr-only">added: </span>{{ p.text }}</ins>
        <span v-else class="text-fg-2">{{ p.text }}</span>
      </template>
    </p>
    <p class="mt-1.5 text-cap text-fg-2">Why: {{ suggestion.why }}</p>
    <div class="mt-2.5 flex items-center gap-2">
      <button type="button" class="btn btn-secondary" :disabled="busy" @click="$emit('use')">Use suggestion</button>
      <button type="button" class="btn btn-ghost" :disabled="busy" @click="$emit('dismiss')">Dismiss</button>
    </div>
  </div>
</template>

<script setup lang="ts">
import type { useAiJob } from "../../composables/useAiJob";
import AiStatus from "../AiStatus.vue";
import Icon from "../Icon.vue";

/** A section heading with "Read the chat" beside it. While the AI reads, its progress and Stop take the same row, so nothing below moves. */
defineProps<{ id: string; title: string; action: string | null; again: boolean; done?: string | null; job: ReturnType<typeof useAiJob> }>();
defineEmits<{ read: []; stop: [] }>();
</script>

<template>
  <div class="flex min-h-6 items-center justify-between gap-2 max-md:min-h-[44px]">
    <h3 :id="id" class="shrink-0 text-small font-medium text-fg-2" :class="{ 'sr-only': job.state.value === 'working' }">{{ title }}</h3>
    <template v-if="job.state.value === 'working'">
      <AiStatus state="working" :steps="job.steps.value" :started-at="job.startedAt.value" class="min-w-0 flex-1" />
      <button type="button" class="btn h-6 min-h-0 shrink-0 bg-bad px-2.5 text-app max-md:h-[44px]" @click="$emit('stop')">Stop</button>
    </template>
    <button
      v-else-if="action"
      type="button"
      class="tnum flex min-w-0 items-center gap-1.5 text-small font-medium whitespace-nowrap text-accent hover:underline max-md:min-h-[44px]"
      title="The AI reads this chat. Costs one AI request."
      @click="$emit('read')"
    >
      <Icon :name="again ? 'refresh' : 'wand'" :size="14" class="shrink-0" /> {{ action }}
    </button>
    <span v-else-if="done" role="status" class="tnum min-w-0 truncate text-cap text-fg-3" :title="done">{{ done }}</span>
  </div>
</template>

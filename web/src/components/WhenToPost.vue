<script setup lang="ts">
import { computed, ref, useId, watch } from "vue";
import type { Slots } from "../api";
import { toLocalInput, when } from "../format";
import { instagramApi } from "../lib/instagramApi";

/** Now, or at a time (Figma 103 A): the Page's best times on Facebook, or any time from 11 minutes to 29 days ahead. */
const props = defineProps<{ pageId: string; disabled?: boolean }>();
const mode = defineModel<"now" | "schedule">("mode", { required: true });
/** As the field holds it, in this browser's time. */
const picked = defineModel<string>("picked", { required: true });
const id = useId();

const slots = ref<Slots | null>(null);
const loading = ref(false);
async function load() {
  if (slots.value || loading.value) return;
  loading.value = true;
  slots.value = await instagramApi.times(props.pageId).catch(() => null); // suggestions only: any time can still be typed
  loading.value = false;
  if (!picked.value && slots.value?.slots[0]) picked.value = toLocalInput(slots.value.slots[0].at);
}
watch(mode, (m) => m === "schedule" && void load(), { immediate: true });
const basis = computed(() => (slots.value?.basis === "history" ? `Best times from ${slots.value.postCount} past Facebook posts` : "Suggested times (general defaults)"));
const range = { min: toLocalInput(new Date(Date.now() + 12 * 60_000).toISOString()), max: toLocalInput(new Date(Date.now() + 29 * 24 * 3600_000).toISOString()) };
</script>

<template>
  <fieldset class="min-w-0" :disabled="disabled">
    <legend class="label">When to post</legend>
    <div class="grid grid-cols-2 gap-1 rounded-md border border-line-strong bg-app p-1">
      <label
        v-for="m in [{ value: 'now', label: 'Post now' }, { value: 'schedule', label: 'Schedule' }] as const"
        :key="m.value"
        class="grid h-7 cursor-pointer place-items-center rounded text-small font-medium has-focus-visible:outline-2 has-focus-visible:outline-accent max-md:h-[44px] max-md:text-body"
        :class="mode === m.value ? 'bg-accent-soft text-fg' : 'text-fg-3 hover:text-fg-2'"
      >
        <input v-model="mode" type="radio" :name="`${id}-when`" :value="m.value" class="sr-only" />{{ m.label }}
      </label>
    </div>
    <template v-if="mode === 'schedule'">
      <div v-if="loading" class="mt-3 grid gap-1.5" aria-hidden="true"><span class="bone h-4 w-48" /><span v-for="i in 3" :key="i" class="bone h-8 rounded-md max-md:h-[44px]" /></div>
      <template v-else-if="slots?.slots.length">
        <p :id="`${id}-best`" class="mt-3 mb-1.5 text-cap text-fg-3">{{ basis }}</p>
        <div role="group" :aria-labelledby="`${id}-best`" class="grid gap-1.5">
          <button
            v-for="s in slots.slots"
            :key="s.at"
            type="button"
            class="tnum h-8 rounded-md border px-3 text-left text-small font-medium max-md:h-[44px]"
            :class="picked === toLocalInput(s.at) ? 'border-accent bg-accent-soft' : 'border-line-strong hover:bg-hover'"
            :aria-pressed="picked === toLocalInput(s.at)"
            @click="picked = toLocalInput(s.at)"
          >
            {{ when(s.at) }}
          </button>
        </div>
      </template>
      <label :for="`${id}-at`" class="label mt-3">{{ loading || slots?.slots.length ? "Or pick a time" : "Pick a time" }}</label>
      <input :id="`${id}-at`" v-model="picked" type="datetime-local" class="field tnum max-md:h-[44px] max-md:text-[16px]" :min="range.min" :max="range.max" />
    </template>
  </fieldset>
</template>

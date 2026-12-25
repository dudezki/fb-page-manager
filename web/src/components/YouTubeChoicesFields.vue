<script setup lang="ts">
import { useId } from "vue";
import { VISIBILITIES, type YouTubeChoices } from "../lib/youtubeApi";
import Dropdown from "./Dropdown.vue";

/** Who can see a video on YouTube, and the two answers YouTube wants for each one. Nothing is answered beforehand. */
const props = defineProps<{ choices: YouTubeChoices; disabled?: boolean }>();
const emit = defineEmits<{ change: [choices: YouTubeChoices] }>();
const id = useId();
const questions = [
  { key: "madeForKids", label: "Made for kids?", help: "https://support.google.com/youtube/answer/9528076" },
  { key: "syntheticMedia", label: "Realistic content made or changed with AI?", help: "https://support.google.com/youtube/answer/14328491" },
] as const;
const set = (part: Partial<YouTubeChoices>) => emit("change", { ...props.choices, ...part });
</script>

<template>
  <div class="grid gap-3">
    <Dropdown :model-value="choices.visibility" :options="VISIBILITIES" label="Who can see it" label-at="above" :disabled="disabled" @update:model-value="set({ visibility: $event })" />
    <fieldset v-for="q in questions" :key="q.key" :disabled="disabled" class="min-w-0">
      <legend class="label">
        {{ q.label }} <a :href="q.help" target="_blank" rel="noopener noreferrer" class="ml-1 font-normal text-accent hover:underline">What counts<span class="sr-only"> (opens YouTube Help)</span></a>
      </legend>
      <div class="flex gap-5">
        <label v-for="o in [{ label: 'No', value: false }, { label: 'Yes', value: true }]" :key="o.label" class="flex min-h-7 cursor-pointer items-center gap-2 text-small max-md:min-h-11 max-md:text-body">
          <input type="radio" :name="`${id}-${q.key}`" :checked="choices[q.key] === o.value" class="accent-[var(--color-accent)]" @change="set({ [q.key]: o.value })" />
          {{ o.label }}
        </label>
      </div>
    </fieldset>
  </div>
</template>

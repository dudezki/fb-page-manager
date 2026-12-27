<script setup lang="ts">
import { nextTick, useId } from "vue";
import { VISIBILITIES, type YouTubeChoices } from "../lib/youtubeApi";
import Dropdown from "./Dropdown.vue";

/** Who can see a video on YouTube, and the two answers YouTube wants for each one. Nothing is answered beforehand. */
/** `scheduled`: it goes public at a chosen time, so there is nothing to choose about who sees it (Figma 106). */
const props = defineProps<{ choices: YouTubeChoices; disabled?: boolean; scheduled?: boolean }>();
const emit = defineEmits<{ change: [choices: YouTubeChoices] }>();
const id = useId();
const questions = [
  { key: "madeForKids", label: "Made for kids?", help: "https://support.google.com/youtube/answer/9528076" },
  { key: "syntheticMedia", label: "Realistic content made or changed with AI?", help: "https://support.google.com/youtube/answer/14328491" },
] as const;
/** The browser ticks the box by itself; until the new answer is accepted, the box goes back to the real one. */
async function answer(key: "madeForKids" | "syntheticMedia", value: boolean, e: Event) {
  const group = (e.target as HTMLElement).closest("fieldset")!.querySelectorAll("input");
  set({ [key]: value });
  await nextTick();
  group.forEach((input, i) => (input.checked = props.choices[key] === (i === 1)));
}
const set = (part: Partial<YouTubeChoices>) => {
  // Only these three: `choices` may be a whole channel.
  const { visibility, madeForKids, syntheticMedia } = props.choices;
  emit("change", { visibility, madeForKids, syntheticMedia, ...part });
};
</script>

<template>
  <div class="grid gap-3">
    <Dropdown v-if="!scheduled" :model-value="choices.visibility" :options="VISIBILITIES" label="Who can see it" label-at="above" :disabled="disabled" @update:model-value="set({ visibility: $event })" />
    <fieldset v-for="q in questions" :key="q.key" :disabled="disabled" class="min-w-0">
      <legend class="label">
        {{ q.label }} <a :href="q.help" target="_blank" rel="noopener noreferrer" class="ml-1 font-normal text-accent hover:underline">What counts<span class="sr-only"> (opens YouTube Help)</span></a>
      </legend>
      <div class="flex gap-5">
        <label v-for="o in [{ label: 'No', value: false }, { label: 'Yes', value: true }]" :key="o.label" class="flex min-h-7 cursor-pointer items-center gap-2 text-small max-md:min-h-11 max-md:text-body">
          <input type="radio" :name="`${id}-${q.key}`" :checked="choices[q.key] === o.value" class="accent-[var(--color-accent)]" @change="answer(q.key, o.value, $event)" />
          {{ o.label }}
        </label>
      </div>
    </fieldset>
  </div>
</template>

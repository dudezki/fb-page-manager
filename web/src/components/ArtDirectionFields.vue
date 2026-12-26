<script setup lang="ts">
import { useId } from "vue";
import { ART_INSTRUCTIONS_MAX, ART_TITLE_MAX } from "../api";

/**
 * What the person tells the art generator before it paints: the title to letter into the image and
 * any extra direction. Both go with the next generation; neither changes a draft that already exists.
 */
const title = defineModel<string>("title", { required: true });
const instructions = defineModel<string>("instructions", { required: true });
defineProps<{ disabled?: boolean }>();
const id = useId();
</script>

<template>
  <div class="flex flex-col gap-4">
    <div>
      <label :for="`${id}-title`" class="label mb-1 block">Title on image</label>
      <input
        :id="`${id}-title`"
        v-model="title"
        type="text"
        :maxlength="ART_TITLE_MAX"
        class="field disabled:opacity-60 max-md:min-h-[44px]"
        placeholder="AI picks a short title"
        autocomplete="off"
        :disabled="disabled"
        :aria-describedby="`${id}-title-hint`"
      />
      <p :id="`${id}-title-hint`" class="mt-1 text-cap text-fg-3 max-md:hidden">The model paints this into the next image you generate.</p>
    </div>
    <div>
      <label :for="`${id}-notes`" class="label mb-1 block">Your instructions <span class="ml-1 font-normal text-fg-3">Optional</span></label>
      <textarea
        :id="`${id}-notes`"
        v-model="instructions"
        rows="3"
        :disabled="disabled"
        :maxlength="ART_INSTRUCTIONS_MAX"
        class="field block resize-y disabled:opacity-60"
        placeholder="e.g. Hero on the left, storm behind him. Gold title with a purple glow."
        :aria-describedby="`${id}-notes-hint`"
      />
      <p :id="`${id}-notes-hint`" class="mt-1 text-cap text-fg-3 max-md:hidden">Added to the prompt the AI writes from the movie.</p>
    </div>
  </div>
</template>

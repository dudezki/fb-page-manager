<script setup lang="ts">
import { computed, ref } from "vue";
import { OWN_NOUN, type OwnPresetDraft } from "../../composables/useOwnPreset";
import type { OwnKind } from "../../lib/ownPresetsApi";
import AiStatus from "../AiStatus.vue";

/** A new entry from a photo, or an existing one being changed (Figma 81 B, D). `sheet`: its own screen on a phone. */
const props = defineProps<{ draft: OwnPresetDraft; sheet?: boolean }>();
const emit = defineEmits<{ move: [kind: OwnKind] }>();
const { saving, ready } = props.draft;
const job = computed(() => props.draft.job.value!);
const noun = computed(() => OWN_NOUN[job.value.kind]);

const READING: Record<OwnKind, string> = { shot: "Reading the shot…", mood: "Reading the mood…", outfit: "Reading the clothes…", hair: "Reading the hair…", place: "Reading the place…" };
const MISSING: Record<OwnKind, string> = { shot: "No pose to read in this photo.", mood: "No mood to read in this photo.", outfit: "No clothes in this photo.", hair: "No hairstyle to see in this photo.", place: "No place in this photo." };
const LOOKS: Record<OwnKind, string> = { shot: "It suits Shot better.", mood: "It suits Mood better.", outfit: "It looks like an outfit.", hair: "It looks like a hairstyle.", place: "It looks like a place." };
const TAB: Record<OwnKind, string> = { shot: "Shot", mood: "Mood", outfit: "Outfit", hair: "Hair", place: "Place" };

const input = ref<HTMLInputElement | null>(null);
function another(e: Event) {
  const el = e.target as HTMLInputElement;
  const file = el.files?.[0];
  el.value = "";
  if (file) void props.draft.start(job.value.kind, file);
}
</script>

<template>
  <div class="pb-5">
    <header v-if="!sheet" class="flex min-h-[52px] items-center justify-between gap-3 border-b border-line px-5">
      <h3 class="truncate text-section font-semibold">{{ job.id ? `Edit ${noun}` : `New ${noun}` }}</h3>
      <button type="button" class="shrink-0 text-small font-medium text-accent hover:underline disabled:opacity-50" :disabled="saving" @click="draft.leave()">Cancel</button>
    </header>
    <input ref="input" type="file" accept="image/jpeg,image/png,image/webp" class="sr-only" tabindex="-1" aria-hidden="true" @change="another" />
    <div class="space-y-4" :class="{ 'px-5 pt-4': !sheet }">
      <img v-if="job.photo" :src="job.photo" alt="Your photo" class="aspect-[4/5] rounded-md bg-black object-cover" :class="job.step === 'check' ? 'w-[84px]' : 'w-[120px]'" />

      <template v-if="job.step === 'reading'">
        <AiStatus state="working" :steps="[READING[job.kind]]" :started-at="job.startedAt" />
        <button type="button" class="btn btn-secondary border-bad text-bad" @click="draft.stop()">Stop</button>
      </template>

      <template v-else-if="job.step === 'wrong'">
        <p role="status" class="text-small">{{ MISSING[job.kind] }}{{ job.shows ? ` ${LOOKS[job.shows]}` : "" }}</p>
        <p class="text-cap text-fg-3">{{ job.made }}</p>
        <div class="flex flex-wrap gap-2">
          <button v-if="job.shows" type="button" class="btn btn-secondary" @click="emit('move', job.shows)">Add it to {{ TAB[job.shows] }}</button>
          <button type="button" class="btn btn-secondary" @click="input?.click()">Choose another</button>
        </div>
      </template>

      <template v-else-if="job.step === 'refused'">
        <p role="status" class="text-small">{{ job.message }}</p>
        <p class="text-cap text-fg-3">{{ job.made }}</p>
        <button type="button" class="btn btn-secondary" @click="input?.click()">Choose another</button>
      </template>

      <template v-else-if="job.step === 'failed'">
        <p role="alert" class="text-small" :class="job.message.startsWith('Stopped') ? 'text-fg-2' : 'text-bad'">{{ job.message }}</p>
        <button type="button" class="btn btn-secondary" @click="draft.read()">Try again</button>
      </template>

      <form v-else class="space-y-4" @submit.prevent="draft.save()">
        <label class="block">
          <span class="label">Name</span>
          <input v-model="job.name" type="text" maxlength="60" autocomplete="off" class="field h-9 max-md:h-[44px] max-md:text-[16px]" :disabled="saving" />
        </label>
        <label class="block">
          <span class="label">Prompt</span>
          <textarea v-model="job.prompt" maxlength="400" rows="6" class="field resize-y max-md:text-[16px]" :disabled="saving" />
        </label>
        <p v-if="job.message" role="alert" class="text-small text-bad">{{ job.message }}</p>
        <p v-if="job.made" class="text-cap text-fg-3">{{ job.made }}</p>
        <div class="flex gap-2">
          <button type="submit" class="btn btn-primary max-md:flex-1" :disabled="!ready || saving">{{ saving ? "Saving…" : job.id ? "Save changes" : `Save ${noun}` }}</button>
          <button v-if="!job.id" type="button" class="btn btn-secondary" :disabled="saving" @click="draft.read()">Write again</button>
        </div>
      </form>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { api, type Slots } from "../api";
import Drawer from "./Drawer.vue";
import { toLocalInput, when } from "../format";

/**
 * Picks when Facebook publishes a photo post (Figma 38 B, C): the Page's best times, or any time in Facebook's
 * window. The button names the exact time, so it is the confirmation. A refusal shows here and the post stays a draft.
 */
/** `suggested`: a time already in mind (a day picked on the calendar, or the post's current time when moving it). */
const props = defineProps<{ open: boolean; postId: string; /** Where the suggestions come from; a photo post's own unless said. */ times?: () => Promise<Slots>; submit: (scheduledFor: string) => Promise<void>; title?: string; verb?: string; suggested?: string | null }>();
const emit = defineEmits<{ close: [] }>();

const slots = ref<Slots | null>(null);
const loading = ref(false);
const picked = ref("");
const busy = ref(false);
const error = ref<string | null>(null);
const min = ref("");
const max = ref("");

async function loadSlots() {
  loading.value = true;
  slots.value = await (props.times ?? (() => api.photoPostSlots(props.postId)))().catch(() => null); // suggestions only: any time can still be typed
  loading.value = false;
  if (!picked.value && slots.value?.slots[0]) picked.value = toLocalInput(slots.value.slots[0].at);
}
watch(
  () => props.open,
  (open) => {
    if (!open) return;
    error.value = null;
    picked.value = props.suggested ? toLocalInput(props.suggested) : "";
    min.value = toLocalInput(new Date(Date.now() + 12 * 60_000).toISOString());
    max.value = toLocalInput(new Date(Date.now() + 29 * 24 * 3600_000).toISOString());
    void loadSlots();
  },
  { immediate: true },
);

const iso = computed(() => {
  const d = new Date(picked.value);
  return picked.value && !Number.isNaN(d.getTime()) ? d.toISOString() : null;
});

// Suggestions follow the Page's time zone setting; while it is still the UTC default, offer the browser's zone.
const browserZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
const zoneMismatch = computed(() => slots.value?.timezone === "UTC" && browserZone !== "UTC");
const zoneSaving = ref(false);
async function useBrowserZone() {
  zoneSaving.value = true;
  error.value = null;
  try {
    await api.saveSettings({ timezone: browserZone });
    picked.value = "";
    await loadSlots();
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    zoneSaving.value = false;
  }
}

async function schedule() {
  if (!iso.value || busy.value) return;
  busy.value = true;
  error.value = null;
  try {
    await props.submit(iso.value);
    emit("close");
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <Drawer :open="open" :title="title ?? 'Schedule post'" :locked="busy" @close="emit('close')">
    <p v-if="zoneMismatch" class="notice notice-warn mb-3">
      Suggestions use UTC, not your time zone.
      <button type="button" class="font-medium underline" :disabled="zoneSaving" @click="useBrowserZone">Use {{ browserZone }}</button>
    </p>

    <div v-if="loading" aria-hidden="true">
      <span class="bone mb-2 block h-4 w-48 rounded" />
      <span v-for="i in 3" :key="i" class="bone mb-1.5 block h-14 rounded-md" />
    </div>
    <template v-else-if="slots?.slots.length">
      <p id="slots-label" class="label">{{ slots.basis === "history" ? `Best times from ${slots.postCount} past ${props.times ? "Facebook " : ""}posts` : "Suggested times (general defaults)" }}</p>
      <div role="group" aria-labelledby="slots-label" class="space-y-1.5">
        <button
          v-for="s in slots.slots"
          :key="s.at"
          type="button"
          class="w-full rounded-md border max-md:min-h-[44px] px-3 py-2 text-left"
          :class="picked === toLocalInput(s.at) ? 'border-accent bg-accent-soft' : 'border-line-strong hover:bg-hover'"
          :aria-pressed="picked === toLocalInput(s.at)"
          :disabled="busy"
          @click="picked = toLocalInput(s.at)"
        >
          <span class="tnum block text-small font-medium">{{ when(s.at) }}</span>
          <span v-if="s.basis === 'history'" class="block text-cap text-fg-3">{{ s.reason }}</span>
        </button>
      </div>
    </template>

    <label for="schedule-at" class="label mt-4">{{ slots?.slots.length || loading ? "Or pick a time" : "Pick a time" }}</label>
    <input id="schedule-at" v-model="picked" type="datetime-local" class="field tnum" :min="min" :max="max" :disabled="busy" aria-describedby="schedule-note" />
    <p id="schedule-note" class="mt-1.5 text-cap text-fg-3">{{ browserZone }} time. From 11 minutes to 29 days ahead.</p>

    <template #footer>
      <p v-if="error" role="alert" class="notice notice-bad w-full">{{ error }}</p>
      <button type="button" class="btn btn-primary max-md:w-full" :disabled="!iso || busy" @click="schedule">
        {{ busy ? (verb ? "Moving…" : "Scheduling…") : iso ? `${verb ?? "Schedule for"} ${when(iso)}` : (title ?? "Schedule") }}
      </button>
    </template>
  </Drawer>
</template>

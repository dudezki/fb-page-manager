<script setup lang="ts">
import { reactive, ref, watch } from "vue";
import { automationApi, type AutomationDetail } from "../../lib/automationApi";
import Drawer from "../Drawer.vue";
import Dropdown from "../Dropdown.vue";
import SwitchRow from "./SwitchRow.vue";

/** Limits for one Page (Figma 52, A4), and the rules no workflow can switch off. They apply at once, without a deploy. */
const props = defineProps<{ open: boolean; detail: AutomationDetail }>();
const emit = defineEmits<{ close: []; saved: [AutomationDetail] }>();
const form = reactive({ repliesPerPage: 300, quiet: "24", openingLine: "", markSeen: true, showTyping: true });
const saving = ref(false);
const error = ref<string | null>(null);
const QUIET = [
  { value: "0", label: "Until you give it back" },
  { value: "12", label: "Until the chat is idle for 12 hours" },
  { value: "24", label: "Until the chat is idle for 24 hours" },
  { value: "72", label: "Until the chat is idle for 3 days" },
];
const ALWAYS = ["Replies only in the 24 hours after a customer’s message.", "Never states a price, date or stock it was not given.", "Never asks for card or bank numbers.", "Never says it is a person."];
watch(
  () => props.open,
  (on) => {
    if (!on) return;
    const s = props.detail.settings;
    Object.assign(form, { repliesPerPage: s.repliesPerPage, quiet: String(s.quietHours), openingLine: s.openingLine, markSeen: s.markSeen, showTyping: s.showTyping });
    error.value = null;
  },
  { immediate: true },
);
async function save() {
  saving.value = true;
  error.value = null;
  try {
    emit("saved", await automationApi.saveSettings(props.detail.page.id, { repliesPerPage: Number(form.repliesPerPage), quietHours: Number(form.quiet) as 0 | 12 | 24 | 72, openingLine: form.openingLine.trim(), markSeen: form.markSeen, showTyping: form.showTyping }));
    emit("close");
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <Drawer :open="open" :title="`Limits for ${detail.page.name}`" :locked="saving" @close="emit('close')">
    <form id="limits" class="space-y-5" @submit.prevent="save">
      <label class="block">
        <span class="label">Answers a day</span>
        <span class="flex items-center gap-2.5 text-small text-fg-2"><input v-model.number="form.repliesPerPage" type="number" min="1" max="5000" required class="field tnum w-20" />then it pauses and tells you</span>
        <span class="mt-1.5 block text-cap text-fg-3">Answers held back or failed count too: the AI was still paid for.</span>
      </label>
      <div>
        <span class="label" aria-hidden="true">After a person replies, it stays quiet</span>
        <Dropdown v-model="form.quiet" label="After a person replies, it stays quiet" :options="QUIET" class="w-full justify-between" />
        <p class="mt-1.5 text-cap text-fg-3">“Give back to the assistant” in the Inbox ends the wait sooner.</p>
      </div>
      <div role="group" aria-labelledby="limits-arrives">
        <span id="limits-arrives" class="label">When a message arrives</span>
        <SwitchRow v-model="form.markSeen" label="Mark it as seen" class="max-md:min-h-11" />
        <SwitchRow v-model="form.showTyping" label="Show “typing…” while it writes" class="max-md:min-h-11" />
        <p class="mt-1.5 text-cap text-fg-3">Both happen only when the assistant is going to reply by itself. In Test nothing is shown to the customer; Activity says what would have been.</p>
      </div>
      <label class="block">
        <span class="label">Opening line</span>
        <textarea v-model="form.openingLine" maxlength="300" rows="2" placeholder="None" class="field leading-relaxed" />
        <span class="mt-1 block text-cap text-fg-3">Leave empty to answer straight away. Fill it only if this Page’s customers must be told up front that the reply is automated.</span>
      </label>
      <section class="border-t border-line pt-4">
        <h3 class="label">Always, on every Page</h3>
        <ul class="space-y-1.5 text-small text-fg-2"><li v-for="a in ALWAYS" :key="a">{{ a }}</li></ul>
      </section>
      <p v-if="error" role="alert" class="result-bad text-small">{{ error }}</p>
    </form>
    <template #footer><button type="submit" form="limits" class="btn btn-primary" :disabled="saving">{{ saving ? "Saving…" : "Save limits" }}</button></template>
  </Drawer>
</template>

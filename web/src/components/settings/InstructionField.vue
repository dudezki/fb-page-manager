<script setup lang="ts">
import { computed, ref } from "vue";
import { api, ApiError, type PageSettings } from "../../api";
import AiTextBox from "../AiTextBox.vue";
import Icon from "../Icon.vue";

/**
 * The Page's custom caption instruction. "Generate with AI" (from the parent) and the box's own Polish wand both
 * run in place inside AiTextBox; this adds the Generate job and its "too few posts" notice. Nothing is saved here.
 */
const props = defineProps<{ pageId: string; settings: PageSettings; rules: string[] }>();
const text = defineModel<string>({ required: true });
const emit = defineEmits<{ accepted: [postCount: number]; discarded: []; busy: [busy: boolean] }>();

const box = ref<InstanceType<typeof AiTextBox> | null>(null);
const thin = ref("");

/** Drafts a whole new instruction from the form as it is now. */
function start(opts: { withoutInsights?: boolean } = {}) {
  thin.value = "";
  box.value?.start({
    tag: "generate",
    steps: opts.withoutInsights
      ? ["Reading the category, persona and role…", "Drafting the instruction…"]
      : ["Reading this Page's posts…", "Studying the persona…", "Drafting the instruction…"],
    fetch: async () => {
      const r = await api.draftInstruction(props.pageId, { settings: props.settings, rules: props.rules, withoutInsights: opts.withoutInsights || undefined });
      return { text: r.instruction, meta: r.postCount };
    },
    // 409 is the server saying this Page has too few posts with insights.
    onError: (e) => {
      if (!(e instanceof ApiError && e.status === 409)) return false;
      thin.value = e.message;
      return true;
    },
  });
}

function dismissThin() {
  thin.value = "";
  emit("discarded");
}

// Only Generate changes the draft record and the instruction mode; a polish is just an edit.
const onAccepted = (tag: string, meta: unknown) => tag === "generate" && emit("accepted", Number(meta) || 0);
const onDiscarded = (tag: string) => tag === "generate" && emit("discarded");

defineExpose({ start, busy: computed(() => !!box.value?.busy) });
</script>

<template>
  <div class="mt-3">
    <div v-if="thin" role="status" class="mb-3 flex items-start gap-3 rounded-lg bg-warn-soft px-4 py-3">
      <Icon name="alert" class="mt-0.5 text-warn" />
      <div class="min-w-0 flex-1">
        <p class="text-small font-medium">{{ thin }}</p>
        <p class="mt-0.5 text-small text-fg-2">It can still draft from the category, persona and role. Your instruction is unchanged.</p>
        <div class="mt-2.5 flex flex-wrap gap-2">
          <button type="button" class="btn btn-secondary" @click="start({ withoutInsights: true })">Draft without insights</button>
          <button type="button" class="btn btn-ghost" @click="dismissThin">Not now</button>
        </div>
      </div>
    </div>
    <AiTextBox
      ref="box"
      v-model="text"
      label="Custom caption instruction"
      noun="instruction"
      view-key="page-instruction"
      :rows="16"
      :maxlength="12000"
      mono
      :page-id="pageId"
      :ai="settings"
      @busy="emit('busy', $event)"
      @accepted="onAccepted"
      @discarded="onDiscarded"
    />
  </div>
</template>

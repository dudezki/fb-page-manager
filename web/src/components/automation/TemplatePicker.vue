<script setup lang="ts">
import { computed, defineAsyncComponent, ref } from "vue";
import { useSkeleton } from "../../composables/useSkeleton";
import { automationApi, type Template } from "../../lib/automationApi";
import SkeletonRegion from "../SkeletonRegion.vue";
import StateNote from "./StateNote.vue";

/** Ready-made workflows (Figma 56): the list, and the steps of the chosen one to look at. The page's header uses it. */
const WorkflowCanvas = defineAsyncComponent(() => import("./WorkflowCanvas.vue"));
const chosen = defineModel<string | null>({ required: true });
const props = defineProps<{ pageId: string; pageName: string; modelOf: (id: string) => string }>();

const templates = ref<Template[] | null>(null);
const failed = ref(false);
const skeleton = useSkeleton(() => !templates.value && !failed.value);
const graph = computed(() => templates.value?.find((t) => t.id === chosen.value)?.graph ?? null);

async function load() {
  failed.value = false;
  try {
    templates.value = (await automationApi.templates(props.pageId)).templates;
    chosen.value = templates.value[0]?.id ?? null;
  } catch {
    failed.value = true;
  }
}
void load();
</script>

<template>
  <div class="flex min-h-0 flex-1">
    <div class="w-[360px] shrink-0 overflow-y-auto border-r border-line">
      <StateNote v-if="failed" text="Couldn’t load the templates." bad><button type="button" class="btn btn-secondary" @click="load">Try again</button></StateNote>
      <SkeletonRegion v-else-if="skeleton" label="Loading the templates…">
        <div v-for="i in 5" :key="i" class="h-[83px] border-b border-line px-6 py-3.5"><span class="bone block h-3.5 w-36" /><span class="bone mt-2.5 block h-3 w-full" /><span class="bone mt-2 block h-3 w-3/4" /></div>
      </SkeletonRegion>
      <fieldset v-else-if="templates">
        <legend class="sr-only">Templates</legend>
        <label
          v-for="t in templates"
          :key="t.id"
          class="block cursor-pointer border-b border-line px-6 py-3.5 outline-offset-[-2px] outline-accent has-focus-visible:outline-2"
          :class="chosen === t.id ? 'bg-raised' : 'hover:bg-hover'"
        >
          <input v-model="chosen" type="radio" name="template" :value="t.id" class="sr-only" :aria-describedby="`about-${t.id}`" :aria-label="t.name" />
          <span class="block text-small font-medium" :class="chosen === t.id ? 'text-accent' : 'text-fg'">{{ t.name }}</span>
          <span :id="`about-${t.id}`" class="mt-1 block text-cap text-fg-2">{{ t.about }}</span>
        </label>
      </fieldset>
    </div>
    <WorkflowCanvas v-if="graph" preview :model-value="graph" :selected="null" :page-name="pageName" :model-of="modelOf" :problems="[]" />
  </div>
</template>

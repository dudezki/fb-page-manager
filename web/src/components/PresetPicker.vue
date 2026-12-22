<script setup lang="ts">
import { computed, ref, shallowRef } from "vue";
import { api, type ImagePreset, type ImagePresets } from "../api";
import Drawer from "./Drawer.vue";
import Icon from "./Icon.vue";

/**
 * Shot, mood, outfit and place for a post photo (Figma 32, 36 and 37): one row shows the picks and opens a drawer
 * listing every preset as a card with a sample image; hovering or focusing a card shows the exact line it adds to the
 * prompt. Outfits and places are grouped; an outfit takes a main colour, a place a time of day or weather.
 * Sample images: web/public/presets/<shot|mood|outfit|place>/<id>.jpg.
 */
const shot = defineModel<string | null>("shot", { required: true });
const mood = defineModel<string | null>("mood", { required: true });
const outfit = defineModel<string | null>("outfit", { required: true });
const colour = defineModel<string | null>("colour", { required: true });
const place = defineModel<string | null>("place", { required: true });
const environment = defineModel<string | null>("environment", { required: true });
defineProps<{ disabled?: boolean }>();

const KINDS = ["shot", "mood", "outfit", "place"] as const;
type Kind = (typeof KINDS)[number];
const models = { shot, mood, outfit, place };
const cache = shallowRef<ImagePresets | null>(null);
let loading: Promise<void> | null = null;
const loadError = ref<string | null>(null);
function load() {
  loading ??= api
    .imagePresets()
    .then((r) => void (cache.value = r))
    .catch((e) => {
      loading = null;
      loadError.value = e instanceof Error ? e.message : String(e);
    });
  return loading;
}
void load();

const sample = (kind: Kind, id: string) => `/presets/${kind}/${id}.jpg`;
const listOf = (kind: Kind): ImagePreset[] => cache.value?.[`${kind}s`] ?? [];
const find = (kind: Kind, id: string | null) => (id ? (listOf(kind).find((p) => p.id === id) ?? null) : null);
const colourOf = (id: string | null) => cache.value?.colours.find((c) => c.id === id) ?? null;
const environmentOf = (id: string | null) => cache.value?.environments.find((e) => e.id === id) ?? null;
/** Studio backdrops have no time or weather. */
const hasWeather = (placeId: string | null) => !!placeId && find("place", placeId)?.group !== "Studio";
function describe(p: Record<Kind, string | null>, c: string | null, e: string | null) {
  const joined = (label?: string, extra?: string) => (label && extra ? `${label}, ${extra.toLowerCase()}` : label);
  return [
    find("shot", p.shot)?.label,
    find("mood", p.mood)?.label,
    joined(find("outfit", p.outfit)?.label, colourOf(c)?.label),
    joined(find("place", p.place)?.label, hasWeather(p.place) ? environmentOf(e)?.label : undefined),
  ]
    .filter(Boolean)
    .join(" · ");
}
const summary = computed(() => describe({ shot: shot.value, mood: mood.value, outfit: outfit.value, place: place.value }, colour.value, environment.value));

/** Shots that crop most of an outfit away: the row says so and offers the one that shows it. */
const HIDES: Record<string, string> = {
  "close-up-selfie": "Close-up selfie shows only the neckline.",
  "from-above": "From above shows only the top of the outfit.",
  "lying-down": "Lying down shows only the top of the outfit.",
  sitting: "Sitting shows only the top of the outfit.",
};
const hidden = computed(() => (outfit.value && shot.value ? HIDES[shot.value] : undefined));

// ---- Drawer: picks are local until "Use these" -------------------------------------------
const open = ref(false);
const tab = ref<Kind>("shot");
const pick = ref<Record<Kind, string | null>>({ shot: null, mood: null, outfit: null, place: null });
const pickColour = ref<string | null>(null);
const pickEnvironment = ref<string | null>(null);
/** The group filter, kept per tab. */
const groupBy = ref<Partial<Record<Kind, string | null>>>({});
const group = computed(() => groupBy.value[tab.value] ?? null);
function openDrawer(start: Kind = "shot") {
  pick.value = { shot: shot.value, mood: mood.value, outfit: outfit.value, place: place.value };
  pickColour.value = colour.value;
  pickEnvironment.value = environment.value;
  tab.value = start;
  open.value = true;
  void load();
}
function toggle(kind: Kind, id: string) {
  pick.value = { ...pick.value, [kind]: pick.value[kind] === id ? null : id };
}
function apply() {
  for (const k of KINDS) models[k].value = pick.value[k];
  colour.value = pick.value.outfit ? pickColour.value : null;
  environment.value = hasWeather(pick.value.place) ? pickEnvironment.value : null;
  open.value = false;
}
function none() {
  for (const k of KINDS) models[k].value = null;
  colour.value = null;
  environment.value = null;
  open.value = false;
}
const groups = computed(() => [...new Set(listOf(tab.value).flatMap((p) => p.group ?? []))]);
/** The cards on show: outfits and places under their headings (or just one group), shots and moods as one untitled list. */
const sections = computed(() =>
  groups.value.length
    ? groups.value.filter((g) => !group.value || g === group.value).map((g) => ({ title: g, items: listOf(tab.value).filter((p) => p.group === g) }))
    : [{ title: "", items: listOf(tab.value) }],
);
const pickSummary = computed(() => describe(pick.value, pickColour.value, pickEnvironment.value) || "Nothing picked");
const pickedLine = computed(() => find(tab.value, pick.value[tab.value])?.line ?? null);
const hideBroken = (e: Event) => ((e.target as HTMLImageElement).style.visibility = "hidden");
</script>

<template>
  <div>
    <button
      v-if="summary"
      type="button"
      class="flex w-full items-center gap-3 rounded-md border border-line-strong py-2 pr-3 pl-2 text-left hover:border-fg-3 disabled:opacity-60 max-md:min-h-14"
      :disabled="disabled"
      @click="openDrawer()"
    >
      <span class="flex shrink-0 gap-1.5" aria-hidden="true">
        <template v-for="k in KINDS" :key="k">
          <img v-if="models[k].value" :src="sample(k, models[k].value!)" alt="" class="h-[50px] w-10 rounded bg-raised object-cover" @error="hideBroken" />
        </template>
      </span>
      <span class="min-w-0 flex-1">
        <span class="block truncate text-body font-medium">{{ summary }}</span>
        <span class="block text-cap text-fg-3">Photo setup</span>
      </span>
      <span class="text-small font-medium text-accent">Change</span>
    </button>
    <button
      v-else
      type="button"
      class="flex w-full items-center gap-3 rounded-md border border-dashed border-line-strong px-3 py-3 text-left hover:border-fg-3 disabled:opacity-60 max-md:min-h-12"
      :disabled="disabled"
      @click="openDrawer()"
    >
      <span class="flex-1 text-body font-medium text-fg-2">Choose a shot, mood, outfit or place</span>
      <span class="text-small font-medium text-accent">Browse</span>
    </button>

    <p v-if="hidden" class="mt-2 text-small text-fg-2">
      {{ hidden }}
      <button type="button" class="font-medium text-accent hover:underline max-md:min-h-11" :disabled="disabled" @click="shot = 'full-outfit'">Use Full outfit</button>
    </p>

    <Drawer :open="open" title="Photo setup" @close="open = false">
      <div class="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div class="flex rounded-md bg-hover/40 p-0.5" role="tablist" aria-label="Preset type">
          <button
            v-for="k in KINDS"
            :key="k"
            type="button"
            role="tab"
            :aria-selected="tab === k"
            class="h-7 rounded px-3 text-small font-medium capitalize max-md:h-10"
            :class="tab === k ? 'bg-hover text-fg' : 'text-fg-2 hover:text-fg'"
            @click="tab = k"
          >
            {{ k }}
            <span class="tnum font-normal text-fg-3 max-md:hidden">· {{ listOf(k).length || "" }}</span>
          </button>
        </div>
        <button type="button" class="text-small font-medium text-accent hover:underline max-md:min-h-11" @click="none">None: write it yourself</button>
      </div>

      <div v-if="groups.length" class="mb-4 flex flex-wrap gap-2 max-md:-mx-4 max-md:flex-nowrap max-md:overflow-x-auto max-md:px-4 max-md:[scrollbar-width:none]" role="group" :aria-label="`${tab === 'outfit' ? 'Outfit' : 'Place'} type`">
        <button
          v-for="g in [null, ...groups]"
          :key="g ?? 'all'"
          type="button"
          :aria-pressed="group === g"
          class="h-8 shrink-0 rounded-full border px-3 text-small font-medium max-md:h-11"
          :class="group === g ? 'border-accent bg-accent-soft text-fg' : 'border-line-strong text-fg-2 hover:text-fg'"
          @click="groupBy = { ...groupBy, [tab]: g }"
        >
          {{ g ?? "All" }}
        </button>
      </div>

      <p v-if="loadError" role="alert" class="text-small text-bad">Couldn't load the presets: {{ loadError }}</p>
      <ul v-else-if="!cache" class="grid grid-cols-2 gap-4 sm:grid-cols-4" aria-hidden="true">
        <li v-for="i in 8" :key="i" class="bone aspect-[4/5] rounded-md" />
      </ul>
      <div v-else role="radiogroup" :aria-label="`${tab[0]!.toUpperCase()}${tab.slice(1)}`" class="flex flex-col gap-6">
      <section v-for="s in sections" :key="`${tab}-${s.title}`" :aria-label="s.title || undefined">
      <h3 v-if="s.title && !group" class="mb-2.5 text-small font-semibold">{{ s.title }}</h3>
      <div class="grid grid-cols-2 gap-x-4 gap-y-5 sm:grid-cols-4">
        <button
          v-for="p in s.items"
          :key="p.id"
          type="button"
          role="radio"
          :aria-checked="pick[tab] === p.id"
          :aria-description="`Adds to the prompt: ${p.line}`"
          class="group/card min-w-0 text-left outline-none"
          @click="toggle(tab, p.id)"
        >
          <span
            class="relative block aspect-[4/5] overflow-hidden rounded-md border-2 bg-raised group-focus-visible/card:shadow-[0_0_0_2px_var(--color-accent)]"
            :class="pick[tab] === p.id ? 'border-accent' : 'border-transparent'"
          >
            <img :src="sample(tab, p.id)" alt="" loading="lazy" class="size-full object-cover" @error="hideBroken" />
            <!-- Tooltip: inside the card so the drawer never clips it -->
            <span
              class="pointer-events-none absolute inset-x-1 bottom-1 rounded bg-fg/95 px-2 py-1.5 text-[11px] leading-snug text-app opacity-0 transition-opacity duration-150 group-hover/card:opacity-100 group-focus-visible/card:opacity-100 motion-reduce:transition-none max-md:hidden"
              aria-hidden="true"
            >
              <span class="block font-semibold">Adds to the prompt</span>{{ p.line }}
            </span>
          </span>
          <span class="mt-1.5 flex items-center gap-1 text-small font-medium" :class="pick[tab] === p.id ? 'text-accent' : 'text-fg'">
            <span class="truncate">{{ p.label }}</span>
            <Icon v-if="pick[tab] === p.id" name="check" :size="14" class="shrink-0" />
          </span>
          <span v-if="p.blurb" class="block text-cap text-fg-3">{{ p.blurb }}</span>
        </button>
      </div>
      </section>
      </div>

      <template #footer>
        <div class="flex w-full flex-col gap-2">
          <p v-if="pickedLine" class="text-cap text-fg-2 md:hidden">
            <span class="block font-semibold text-fg-3">Adds to the prompt</span>{{ pickedLine }}
          </p>
          <div v-if="tab === 'outfit' && pick.outfit" class="flex flex-col gap-2 pb-1">
            <span id="outfit-colour" class="text-cap font-medium text-fg-2">Main colour · {{ colourOf(pickColour)?.label ?? "As shown" }}</span>
            <div class="flex flex-wrap items-center gap-2 max-md:gap-x-1 max-md:gap-y-0" role="radiogroup" aria-labelledby="outfit-colour">
              <button
                type="button"
                role="radio"
                :aria-checked="!pickColour"
                class="h-8 rounded-full border px-3 text-small font-medium max-md:h-11"
                :class="!pickColour ? 'border-accent bg-accent-soft text-fg' : 'border-line-strong text-fg-2 hover:text-fg'"
                @click="pickColour = null"
              >
                As shown
              </button>
              <button
                v-for="c in cache?.colours"
                :key="c.id"
                type="button"
                role="radio"
                :aria-checked="pickColour === c.id"
                :aria-label="c.label"
                :title="c.label"
                class="group/dot grid size-8 place-items-center rounded-full max-md:size-11"
                @click="pickColour = c.id"
              >
                <span
                  class="block size-6 rounded-full border border-line-strong"
                  :class="pickColour === c.id ? 'outline-2 outline-offset-2 outline-accent' : 'group-hover/dot:border-fg-3'"
                  :style="{ background: c.hex }"
                />
              </button>
            </div>
          </div>
          <div v-if="tab === 'place' && hasWeather(pick.place)" class="flex flex-col gap-2 pb-1">
            <span id="place-environment" class="text-cap font-medium text-fg-2">Time and weather</span>
            <div class="flex flex-wrap gap-2 max-md:-mx-4 max-md:flex-nowrap max-md:overflow-x-auto max-md:px-4 max-md:[scrollbar-width:none]" role="radiogroup" aria-labelledby="place-environment">
              <button
                v-for="e in [null, ...(cache?.environments ?? [])]"
                :key="e?.id ?? 'as-shown'"
                type="button"
                role="radio"
                :aria-checked="pickEnvironment === (e?.id ?? null)"
                class="h-8 shrink-0 rounded-full border px-3 text-small font-medium max-md:h-11"
                :class="pickEnvironment === (e?.id ?? null) ? 'border-accent bg-accent-soft text-fg' : 'border-line-strong text-fg-2 hover:text-fg'"
                @click="pickEnvironment = e?.id ?? null"
              >
                {{ e?.label ?? "As shown" }}
              </button>
            </div>
          </div>
          <div class="flex items-center gap-3">
            <span class="min-w-0 flex-1 truncate text-small text-fg-2">{{ pickSummary }}</span>
            <button type="button" class="btn btn-primary" @click="apply">Use these</button>
          </div>
        </div>
      </template>
    </Drawer>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, watch, watchEffect } from "vue";
import { api, type ImagePreset, type ImagePresets } from "../api";
import { useHairDraft } from "../composables/useHairDraft";
import { useOutfitDraft } from "../composables/useOutfitDraft";
import { OWN_NOUN, useOwnPreset } from "../composables/useOwnPreset";
import type { OwnKind } from "../lib/ownPresetsApi";
import { hatOver, itemIcon, keepEntry, listNames, loadWardrobe, spareClip, useWardrobe } from "../lib/wardrobe";
import type { CustomOutfit, HairPick, OutfitPick, WardrobeHair, WardrobeOutfit } from "../lib/wardrobeApi";
import Drawer from "./Drawer.vue";
import Icon, { type IconName } from "./Icon.vue";
import HairBrowser from "./wardrobe/HairBrowser.vue";
import HairNotes, { type HairNote } from "./wardrobe/HairNotes.vue";
import HairPanel from "./wardrobe/HairPanel.vue";
import OutfitBrowser from "./wardrobe/OutfitBrowser.vue";
import OutfitNotice from "./wardrobe/OutfitNotice.vue";
import OutfitPanel from "./wardrobe/OutfitPanel.vue";
import OwnActions from "./wardrobe/OwnActions.vue";
import OwnPresetPanel from "./wardrobe/OwnPresetPanel.vue";
import UploadTile from "./wardrobe/UploadTile.vue";

/**
 * Shot, mood, outfit, hairstyle and place for a post photo (Figma 32, 36, 37, 43 and 44): one row shows the picks and opens a drawer
 * listing every preset as a card with a sample image; hovering or focusing a card shows the exact line it adds to the
 * prompt. Places are grouped and take a time of day or weather. Outfits, whole or built
 * from pieces, and hairstyles come from the wardrobe catalog (components/wardrobe). Every tab also takes your own photo,
 * which the AI turns into an entry like the others (Figma 81). Sample images: web/public/presets/<shot|mood|place>/<id>.jpg.
 */
const shot = defineModel<string | null>("shot", { required: true });
const mood = defineModel<string | null>("mood", { required: true });
const outfit = defineModel<string | null>("outfit", { required: true });
const colour = defineModel<string | null>("colour", { required: true });
/** An outfit built from pieces; then `outfit` is null. */
const custom = defineModel<CustomOutfit | null>("custom", { required: true });
const occasion = defineModel<string | null>("occasion", { required: true });
const place = defineModel<string | null>("place", { required: true });
const environment = defineModel<string | null>("environment", { required: true });
/** None keeps the character's own hair. */
const hair = defineModel<string | null>("hair", { required: true });
const hairColour = defineModel<string | null>("hairColour", { required: true });
const hairBangs = defineModel<string | null>("hairBangs", { required: true });
/** `person`: the character's name. `photosSkipped`: they have reference photos, but the image model can't take any. `pageId`: whose text model reads your photos. */
const props = defineProps<{ pageId: string | null; disabled?: boolean; person?: string | null; photosSkipped?: boolean }>();

const KINDS = ["shot", "mood", "outfit", "hair", "place"] as const;
type Kind = (typeof KINDS)[number];
/** The presets listed here; outfits and hairstyles have their own browsers. */
const LISTED = ["shot", "mood", "place"] as const;
type Listed = (typeof LISTED)[number];
const models = { shot, mood, place };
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

const { catalog, items, outfits, hairs } = useWardrobe();
watch([outfit, custom, hair], (picks) => picks.some(Boolean) && void loadWardrobe(), { immediate: true });

const listOf = (kind: Listed): ImagePreset[] => cache.value?.[`${kind}s`] ?? [];
const find = (kind: Listed, id: string | null) => (id ? (listOf(kind).find((p) => p.id === id) ?? null) : null);
const sample = (kind: Listed, id: string) => find(kind, id)?.image ?? (id.startsWith("own-") ? null : `/presets/${kind}/${id}.jpg`);
const colourOf = (id: string | null) => cache.value?.colours.find((c) => c.id === id) ?? null;
const environmentOf = (id: string | null) => cache.value?.environments.find((e) => e.id === id) ?? null;
/** Studio backdrops have no time or weather. */
const hasWeather = (placeId: string | null) => !!placeId && find("place", placeId)?.group !== "Studio";
const joined = (label?: string, extra?: string) => (label && extra ? `${label}, ${extra.toLowerCase()}` : label);
function describeOutfit(o: OutfitPick) {
  if (o.outfitCustom) return `Custom outfit, ${o.outfitCustom.pieces.length} ${o.outfitCustom.pieces.length === 1 ? "piece" : "pieces"}`;
  if (!o.outfit) return undefined;
  return joined(outfits.value.get(o.outfit)?.name ?? (catalog.value ? undefined : "Outfit"), colourOf(o.outfitColour)?.label);
}
const describeHair = (h: HairPick) => (h.hair ? joined(hairs.value.get(h.hair)?.name ?? (catalog.value ? undefined : "Hairstyle"), catalog.value?.hairColours.find((c) => c.id === h.hairColour)?.label) : undefined);
const describe = (p: Record<Listed, string | null>, o: OutfitPick, h: HairPick, e: string | null) =>
  [find("shot", p.shot)?.label, find("mood", p.mood)?.label, describeOutfit(o), describeHair(h), joined(find("place", p.place)?.label, hasWeather(p.place) ? environmentOf(e)?.label : undefined)]
    .filter(Boolean)
    .join(" · ");
const worn = computed<OutfitPick>(() => ({ outfit: outfit.value, outfitColour: colour.value, outfitCustom: custom.value, outfitOccasion: occasion.value }));
const hairPick = computed<HairPick>(() => ({ hair: hair.value, hairColour: hairColour.value, hairBangs: hairBangs.value }));
const summary = computed(() => describe({ shot: shot.value, mood: mood.value, place: place.value }, worn.value, hairPick.value, environment.value));
/** The pieces of an outfit, when it is built from pieces. */
const builtFrom = (o: OutfitPick) => o.outfitCustom ?? outfits.value.get(o.outfit ?? "")?.custom ?? null;
const piecesOf = (o: OutfitPick) => builtFrom(o)?.pieces.flatMap((p) => items.value.get(p.id) ?? []) ?? [];
const wornPieces = computed(() => piecesOf(worn.value));
const hairstyle = computed(() => hairs.value.get(hair.value ?? "") ?? null);
const thumbs = computed(() => {
  const list: { key: string; src: string | null; icon: IconName }[] = [];
  for (const k of ["shot", "mood"] as const) if (models[k].value) list.push({ key: k, src: sample(k, models[k].value!), icon: "image" });
  const whole = outfits.value.get(outfit.value ?? "");
  if (whole && !whole.custom) list.push({ key: "outfit", src: whole.image, icon: "hanger" });
  else for (const i of wornPieces.value.slice(0, 3)) list.push({ key: i.id, src: i.image, icon: itemIcon(i) });
  if (hairstyle.value) list.push({ key: "hair", src: hairstyle.value.image, icon: "hair" });
  if (place.value) list.push({ key: "place", src: sample("place", place.value), icon: "image" });
  // Built from pieces: the pieces say more than the samples, and the row stays short.
  if (wornPieces.value.length) return list.filter((t) => !["shot", "mood", "place"].includes(t.key));
  return list.length > 4 ? list.filter((t) => t.key !== "mood") : list;
});

/** Shots that crop most of an outfit away: the row says so and offers the one that shows it. */
const HIDES: Record<string, string> = {
  "close-up-selfie": "Close-up selfie shows only the neckline.",
  "from-above": "From above shows only the top of the outfit.",
  "lying-down": "Lying down shows only the top of the outfit.",
  sitting: "Sitting shows only the top of the outfit.",
};
/** Shots without legs or feet: with a custom outfit the row names the pieces that won't be seen. */
const NO_LEGS = [...Object.keys(HIDES), "waist-up", "over-the-shoulder", "candid-laugh", "side-profile", "by-the-window"];
const hidden = computed(() => {
  if (!shot.value) return undefined;
  if (!wornPieces.value.length) return outfit.value ? HIDES[shot.value] : undefined;
  const gone = NO_LEGS.includes(shot.value) ? wornPieces.value.filter((i) => ["bottoms", "footwear"].includes(i.category)) : [];
  return gone.length ? `${find("shot", shot.value)?.label ?? "This shot"} hides ${listNames(gone.map((i) => i.name))}.` : HIDES[shot.value];
});

const covering = computed(() => hatOver(hairstyle.value, wornPieces.value));
function removeHat() {
  const from = builtFrom(worn.value)!;
  const pieces = from.pieces.filter((p) => p.id !== covering.value!.id);
  outfit.value = colour.value = null;
  custom.value = pieces.length ? { ...from, pieces } : null;
  if (!pieces.length) occasion.value = null;
}

// ---- Drawer: picks are local until "Use these" -------------------------------------------
const open = ref(false);
const tab = ref<Kind>("shot");
const pick = ref<Record<Listed, string | null>>({ shot: null, mood: null, place: null });
const pickEnvironment = ref<string | null>(null);
const hairDraft = useHairDraft(() => !!props.person);
const { style: hairOn } = hairDraft;
const draft = useOutfitDraft(() => ({ ...hairDraft.result.value, character: !!props.person }));
// ---- Your own photos ----
const own = useOwnPreset(
  () => props.pageId,
  (kind, entry, what) => {
    const gone = what === "removed";
    if (kind === "outfit") {
      keepEntry("outfits", entry as WardrobeOutfit);
      if (what === "added") {
        draft.clear();
        draft.mode.value = "preset";
        draft.pickOutfit(entry.id);
      } else if (gone) draft.clear();
      else void draft.loadPreview();
    } else if (kind === "hair") {
      keepEntry("hair", entry as WardrobeHair);
      if (what === "added") hairDraft.hair.value = entry.id;
      else if (gone) hairDraft.clear();
      else void hairDraft.loadPreview();
    } else {
      const list = listOf(kind);
      const preset = entry as ImagePreset;
      cache.value = { ...cache.value!, [`${kind}s`]: what === "added" ? [preset, ...list] : list.map((p) => (p.id === preset.id ? preset : p)) };
      if (what !== "changed") pick.value = { ...pick.value, [kind]: gone ? null : preset.id };
    }
    if (what !== "changed") ownScreen.value = false;
  },
);
const { job: ownJob, error: ownError } = own;
/** Your own shot, mood or place that is picked: it can be changed or removed. */
const ownPick = computed(() => {
  if (tab.value === "outfit" || tab.value === "hair") return null;
  const p = find(tab.value, pick.value[tab.value]);
  return p?.own ? p : null;
});
function editOwn() {
  if (tab.value === "outfit") {
    const o = outfits.value.get(draft.outfit.value ?? "");
    if (o) own.edit("outfit", { ...o, prompt: o.prompt ?? "" });
  } else if (tab.value === "hair") {
    if (hairOn.value) own.edit("hair", hairOn.value);
  } else if (ownPick.value) own.edit(tab.value, { id: ownPick.value.id, name: ownPick.value.label, prompt: ownPick.value.line, image: ownPick.value.image ?? null });
}
function removeOwn() {
  const e = tab.value === "outfit" ? outfits.value.get(draft.outfit.value ?? "") : tab.value === "hair" ? hairOn.value : ownPick.value && { id: ownPick.value.id, name: ownPick.value.label };
  if (e) void own.remove(tab.value, e.id, e.name);
}
/** The photo suits another tab: read it for that one. */
function moveOwn(kind: OwnKind) {
  tab.value = kind;
  void own.read(kind);
}

const { mode, custom: pieces, naming, name, saving, saveError } = draft;
/** The group filter, kept per tab. */
const groupBy = ref<Partial<Record<Listed, string | null>>>({});
/** The preset list on show; the outfit and hair tabs have their own. */
const listed = computed<Listed>(() => (tab.value === "outfit" || tab.value === "hair" ? "shot" : tab.value));
/** What is typed in the search box, kept per tab until the drawer opens again. */
const queryBy = ref<Record<Listed, string>>({ shot: "", mood: "", place: "" });
/** Lower case without accents, so "cafe" finds "Café window". */
const plain = (t: string) => t.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/** Room for the outfit or hairstyle beside the list; otherwise it is a screen of its own in the same drawer. */
const wideQuery = window.matchMedia("(min-width: 1024px)");
const wide = ref(wideQuery.matches);
const onWide = () => (wide.value = wideQuery.matches);
wideQuery.addEventListener("change", onWide);
onBeforeUnmount(() => wideQuery.removeEventListener("change", onWide));
const ownScreen = ref(false);
const onOutfit = computed(() => tab.value === "outfit" && !wide.value && ownScreen.value);
const onHair = computed(() => tab.value === "hair" && !wide.value && ownScreen.value);
const onJob = computed(() => !!ownJob.value && !wide.value);
const onOwnPick = computed(() => !!ownPick.value && !wide.value && ownScreen.value);
/** The second column: always there for outfits and hair, otherwise only for something of yours. */
const jobHere = computed(() => ownJob.value?.kind === tab.value);
const side = computed(() => wide.value && (jobHere.value || !!ownPick.value || ((tab.value === "outfit" || tab.value === "hair") && !!catalog.value)));
watchEffect(() => (draft.watching.value = open.value && tab.value === "outfit" && !!catalog.value));
watchEffect(() => (hairDraft.watching.value = open.value && tab.value === "hair" && !!catalog.value));

const firstName = computed(() => props.person?.trim().split(/\s+/)[0] ?? null);
const ownHair = computed(() => (firstName.value ? `${firstName.value}'s own` : "As described"));
/** What clashes with the picked hairstyle. Nothing is blocked. */
const hairNotes = computed(() => {
  const notes: HairNote[] = [];
  const style = hairOn.value;
  if (!style) return notes;
  if (style.archived) notes.push({ text: `${style.name} is archived. This draft still uses it.`, action: { label: "Remove", run: clearHair } });
  const on = piecesOf(draft.result.value);
  const hat = hatOver(style, on);
  if (hat) notes.push({ text: `${hat.name} covers ${style.name}.`, action: { label: "Remove the hat", run: () => draft.takeOff(hat.id) } });
  if (spareClip(style, on)) notes.push({ text: `${style.name} already includes a clip.` });
  if (hairDraft.bangsOff.value) notes.push({ text: hairDraft.bangsOff.value });
  if (props.photosSkipped && firstName.value) notes.push({ text: `${firstName.value}'s written look and this hairstyle are sent. The photos are not.` });
  return notes;
});
function clearHair() {
  hairDraft.clear();
  ownScreen.value = false;
}

function openDrawer(start: Kind = "shot") {
  pick.value = { shot: shot.value, mood: mood.value, place: place.value };
  pickEnvironment.value = environment.value;
  hairDraft.start(hairPick.value);
  draft.start(worn.value);
  queryBy.value = { shot: "", mood: "", place: "" };
  naming.value = false;
  ownScreen.value = false;
  ownError.value = null;
  tab.value = start;
  open.value = true;
  void load();
  void loadWardrobe();
}
/** Escape and the back button leave a screen inside the drawer first. */
function close() {
  const wasOnJob = onJob.value;
  if (!own.leave()) return;
  if (naming.value) naming.value = false;
  else if (onOutfit.value || onHair.value || onOwnPick.value) ownScreen.value = false;
  else if (!wasOnJob) open.value = false;
}
function toggle(kind: Listed, id: string) {
  pick.value = { ...pick.value, [kind]: pick.value[kind] === id ? null : id };
}
function apply() {
  if (!own.leave()) return;
  for (const k of LISTED) models[k].value = pick.value[k];
  const o = draft.result.value;
  outfit.value = o.outfit;
  colour.value = o.outfitColour;
  custom.value = o.outfitCustom;
  occasion.value = o.outfitOccasion;
  const h = hairDraft.result.value;
  hair.value = h.hair;
  hairColour.value = h.hairColour;
  hairBangs.value = h.hairBangs;
  environment.value = hasWeather(pick.value.place) ? pickEnvironment.value : null;
  open.value = false;
}
function none() {
  if (!own.leave()) return;
  for (const k of LISTED) models[k].value = null;
  outfit.value = colour.value = custom.value = occasion.value = hair.value = hairColour.value = hairBangs.value = environment.value = null;
  open.value = false;
}
const barTitle = computed(() => {
  if (mode.value === "custom") return pieces.value.pieces.length ? `Your outfit · ${pieces.value.pieces.length}` : null;
  return outfits.value.get(draft.outfit.value ?? "")?.name ?? null;
});
const YOURS = "Yours";
const offered = computed(() => listOf(listed.value).filter((p) => !p.archived));
const groupOf = (p: ImagePreset) => (p.own ? YOURS : p.group);
/** Headings, for places only. */
const headings = computed(() => [...new Set(listOf(listed.value).flatMap((p) => p.group ?? []))]);
const chips = computed(() => [...(offered.value.some((p) => p.own) ? [YOURS] : []), ...headings.value]);
/** The group picked, unless it is gone: "Yours" goes with the last of yours. */
const group = computed(() => chips.value.find((c) => c === groupBy.value[listed.value]) ?? null);
/** The cards that match the search: places under their headings (or just one group), shots and moods as one untitled list. */
const sections = computed(() => {
  const words = plain(queryBy.value[listed.value]).split(/\s+/).filter(Boolean);
  const found = offered.value.filter((p) => {
    const text = plain([p.label, p.blurb, groupOf(p), p.line].join(" "));
    return words.every((w) => text.includes(w));
  });
  const all =
    headings.value.length || group.value
      ? chips.value.filter((g) => !group.value || g === group.value).map((g) => ({ title: g, items: found.filter((p) => groupOf(p) === g) }))
      : [{ title: "", items: found }];
  return all.filter((s) => s.items.length);
});
/** The upload tile leads the first section, not search results or a group it wouldn't land in. */
const uploadAt = computed(() => (!queryBy.value[listed.value].trim() && (!group.value || group.value === YOURS) ? sections.value[0]?.title : null));
function clearFilters() {
  queryBy.value = { ...queryBy.value, [listed.value]: "" };
  groupBy.value = { ...groupBy.value, [listed.value]: null };
}
const pickSummary = computed(() => describe(pick.value, draft.result.value, hairDraft.result.value, pickEnvironment.value) || "Nothing picked");
const pickedLine = computed(() => (tab.value === "outfit" || tab.value === "hair" ? null : (find(tab.value, pick.value[tab.value])?.line ?? null)));
const nameInput = ref<HTMLInputElement | null>(null);
watch(naming, (on) => on && void nextTick(() => nameInput.value?.focus()));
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
        <span v-for="t in thumbs" :key="t.key" class="relative grid h-[50px] w-10 place-items-center overflow-hidden rounded bg-raised text-fg-3">
          <img v-if="t.src" :src="t.src" alt="" class="absolute inset-0 size-full object-cover" @error="hideBroken" />
          <Icon v-else :name="t.icon" :size="16" />
        </span>
      </span>
      <span class="min-w-0 flex-1">
        <span class="line-clamp-2 text-body font-medium md:line-clamp-1">{{ summary }}</span>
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
      <span class="flex-1 text-body font-medium text-fg-2">Choose a shot, mood, outfit, hair or place</span>
      <span class="text-small font-medium text-accent">Browse</span>
    </button>

    <p v-if="hidden" class="mt-2 text-small text-fg-2">
      {{ hidden }}
      <button type="button" class="font-medium text-accent hover:underline max-md:min-h-11" :disabled="disabled" @click="shot = 'full-outfit'">Use Full outfit</button>
    </p>
    <p v-if="covering && hairstyle" class="mt-2 text-small text-fg-2">
      {{ covering.name }} covers {{ hairstyle.name }}.
      <button type="button" class="font-medium text-accent hover:underline max-md:min-h-[44px]" :disabled="disabled" @click="removeHat">Remove the hat</button>
    </p>

    <Drawer :open="open" wide :title="onJob ? `${ownJob!.id ? 'Edit' : 'New'} ${OWN_NOUN[ownJob!.kind]}` : onOwnPick ? ownPick!.label : onHair ? (hairOn?.name ?? 'Hairstyle') : onOutfit ? (mode === 'custom' ? 'Your outfit' : (barTitle ?? 'Outfit')) : 'Photo setup'" @close="close">
      <template v-if="(onOutfit || onOwnPick) && !onJob" #lead>
        <button type="button" class="btn btn-ghost -ml-3 size-[44px] p-0" :aria-label="onOutfit ? 'Back to the wardrobe' : `Back to ${tab}s`" @click="ownScreen = false"><Icon name="chevron-left" /></button>
      </template>
      <template v-if="(onOutfit || onHair) && !onJob" #action>
        <button v-if="onHair" type="button" class="min-h-[44px] min-w-[44px] text-small font-medium text-accent hover:underline" @click="clearHair">Clear</button>
        <button v-else-if="barTitle" type="button" class="min-h-[44px] min-w-[44px] text-small font-medium text-accent hover:underline" @click="draft.clear()">Clear</button>
      </template>
      <OwnPresetPanel v-if="onJob" :draft="own" sheet @move="moveOwn" />
      <template v-else>
      <p v-if="ownError" role="alert" class="notice notice-bad mb-4">{{ ownError }}</p>
      <OutfitPanel v-if="onOutfit" :draft="draft" :colours="cache?.colours ?? []" sheet @edit="editOwn" @remove="removeOwn" />
      <HairPanel v-else-if="onHair" :draft="hairDraft" :notes="hairNotes" :own="ownHair" sheet @edit="editOwn" @remove="removeOwn" />
      <div v-else-if="onOwnPick" class="space-y-4">
        <img :src="ownPick!.image" alt="" class="aspect-[4/5] w-[120px] rounded-md bg-black object-cover" @error="hideBroken" />
        <p class="text-small text-fg-2">{{ ownPick!.line }}</p>
        <OwnActions v-if="!ownPick!.archived" @edit="editOwn" @remove="removeOwn" />
      </div>
      <template v-else>
      <div class="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div class="flex rounded-md bg-hover/40 p-0.5 max-md:w-full" role="tablist" aria-label="Preset type">
          <button
            v-for="k in KINDS"
            :key="k"
            type="button"
            role="tab"
            :aria-selected="tab === k"
            class="h-8 rounded px-3 text-small font-medium capitalize max-md:h-[44px] max-md:flex-1"
            :class="tab === k ? 'bg-app text-fg' : 'text-fg-2 hover:text-fg'"
            @click="tab = k"
          >
            {{ k }}
          </button>
        </div>
        <button v-if="tab === 'hair'" type="button" class="text-small font-medium text-accent hover:underline max-md:hidden" @click="hairDraft.clear()">{{ firstName ? `None: keep ${firstName}'s own hair` : "None: write the hair yourself" }}</button>
        <button v-else type="button" class="text-small font-medium text-accent hover:underline max-md:min-h-[44px]" :class="{ 'max-md:hidden': tab === 'outfit' }" @click="none">None: write it yourself</button>
      </div>

      <OutfitBrowser v-if="tab === 'outfit'" :draft="draft" @upload="own.start('outfit', $event)" />
      <HairBrowser v-else-if="tab === 'hair'" :draft="hairDraft" @upload="own.start('hair', $event)" />
      <template v-else>
      <label class="relative mb-4 block">
        <span class="sr-only">Search {{ listed }}s</span>
        <Icon name="search" class="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-fg-3" />
        <input v-model="queryBy[listed]" type="search" class="field h-9 pl-9 max-md:h-[44px] max-md:text-[16px]" :placeholder="`Search ${listed}s`" />
      </label>

      <div v-if="chips.length" class="mb-4 flex flex-wrap gap-2 max-md:-mx-4 max-md:flex-nowrap max-md:overflow-x-auto max-md:px-4 max-md:[scrollbar-width:none]" role="group" :aria-label="`${listed[0]!.toUpperCase()}${listed.slice(1)} type`">
        <button
          v-for="g in [null, ...chips]"
          :key="g ?? 'all'"
          type="button"
          :aria-pressed="group === g"
          class="h-8 shrink-0 rounded-full border px-3 text-small font-medium max-md:h-11"
          :class="group === g ? 'border-accent bg-accent-soft text-fg' : 'border-line-strong text-fg-2 hover:text-fg'"
          @click="groupBy = { ...groupBy, [listed]: g }"
        >
          {{ g ?? "All" }}
        </button>
      </div>

      <p v-if="loadError" role="alert" class="text-small text-bad">Couldn't load the presets: {{ loadError }}</p>
      <ul v-else-if="!cache" class="grid grid-cols-2 gap-4 sm:grid-cols-4 lg:grid-cols-7" aria-hidden="true">
        <li v-for="i in 8" :key="i" class="bone aspect-[4/5] rounded-md" />
      </ul>
      <div v-else-if="!sections.length" role="status" class="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 rounded-md border border-line-strong px-3.5 py-3 text-small">
        No {{ listed }}s match “{{ queryBy[listed].trim() }}”{{ group ? ` in ${group}` : "" }}.
        <button type="button" class="font-medium text-accent hover:underline max-md:min-h-[44px]" @click="clearFilters">Clear filters</button>
      </div>
      <div v-else role="radiogroup" :aria-label="`${tab[0]!.toUpperCase()}${tab.slice(1)}`" class="flex flex-col gap-6">
      <section v-for="s in sections" :key="`${tab}-${s.title}`" :aria-label="s.title || undefined">
      <h3 v-if="s.title && !group" class="mb-2.5 text-small font-semibold">{{ s.title }}</h3>
      <div class="grid grid-cols-2 gap-x-4 gap-y-5 sm:grid-cols-4" :class="side ? 'lg:grid-cols-5' : 'lg:grid-cols-7'">
        <UploadTile v-if="uploadAt === s.title" @file="own.start(listed, $event)" />
        <button
          v-for="p in s.items"
          :key="p.id"
          type="button"
          role="radio"
          :aria-checked="pick[listed] === p.id"
          :aria-description="`Adds to the prompt: ${p.line}`"
          class="group/card min-w-0 self-start text-left outline-none"
          @click="toggle(listed, p.id)"
        >
          <span
            class="relative block aspect-[4/5] overflow-hidden rounded-md border-2 bg-raised group-focus-visible/card:shadow-[0_0_0_2px_var(--color-accent)]"
            :class="pick[listed] === p.id ? 'border-accent' : 'border-transparent'"
          >
            <img :src="sample(listed, p.id) ?? undefined" alt="" loading="lazy" class="size-full object-cover" @error="hideBroken" />
            <!-- Tooltip: inside the card so the drawer never clips it -->
            <span
              class="pointer-events-none absolute inset-x-1 bottom-1 rounded bg-app/70 px-2 py-1.5 text-[11px] leading-snug text-fg opacity-0 backdrop-blur-[2px] transition-opacity duration-150 group-hover/card:opacity-100 group-focus-visible/card:opacity-100 motion-reduce:transition-none max-md:hidden"
              aria-hidden="true"
            >
              <span class="block font-semibold">Adds to the prompt</span>{{ p.line }}
            </span>
          </span>
          <span class="mt-1.5 flex items-center gap-1 text-small font-medium" :class="pick[listed] === p.id ? 'text-accent' : 'text-fg'">
            <span class="truncate">{{ p.label }}</span>
            <Icon v-if="pick[listed] === p.id" name="check" :size="14" class="shrink-0" />
          </span>
          <span v-if="p.blurb" class="block text-cap text-fg-3">{{ p.blurb }}</span>
        </button>
      </div>
      </section>
      </div>
      </template>
      </template>
      </template>

      <template v-if="side" #side>
        <OwnPresetPanel v-if="jobHere" :draft="own" @move="moveOwn" />
        <HairPanel v-else-if="tab === 'hair'" :draft="hairDraft" :notes="hairNotes" :own="ownHair" @edit="editOwn" @remove="removeOwn" />
        <OutfitPanel v-else-if="tab === 'outfit'" :draft="draft" :colours="cache?.colours ?? []" @edit="editOwn" @remove="removeOwn" />
        <div v-else-if="ownPick" class="pb-5">
          <header class="flex min-h-[52px] items-center border-b border-line px-5"><h3 class="truncate text-section font-semibold">{{ ownPick.label }}</h3></header>
          <div class="space-y-3.5 px-5 pt-4">
            <p v-if="ownPick.archived" class="text-small text-fg-2">Removed from the list. This draft still uses it.</p>
            <p class="text-small text-fg-2">{{ ownPick.line }}</p>
            <OwnActions v-if="!ownPick.archived" @edit="editOwn" @remove="removeOwn" />
          </div>
        </div>
      </template>

      <template v-if="!onJob" #footer>
        <div class="flex w-full flex-col gap-2">
          <p v-if="pickedLine && !onOwnPick" class="text-cap text-fg-2 md:hidden">
            <span class="block font-semibold text-fg-3">Adds to the prompt</span>{{ pickedLine }}
          </p>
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
          <OutfitNotice v-if="tab === 'outfit' && mode === 'custom' && !wide && !onOutfit" :draft="draft" />
          <HairNotes v-if="tab === 'hair' && !wide && !onHair && hairNotes.length" :notes="hairNotes" />
          <form v-if="naming" class="flex flex-wrap items-center gap-2.5" @submit.prevent="draft.save()">
            <label class="flex min-w-0 flex-1 items-center gap-2.5 text-small text-fg-2 max-md:basis-full">
              Name
              <input ref="nameInput" v-model="name" type="text" maxlength="60" autocomplete="off" class="field h-9 min-w-0 flex-1 max-md:h-[44px] max-md:text-[16px]" />
            </label>
            <button type="button" class="btn btn-secondary max-md:flex-1" :disabled="saving" @click="naming = false">Cancel</button>
            <button type="submit" class="btn btn-primary max-md:flex-1" :disabled="!name.trim() || saving">{{ saving ? "Saving…" : "Save preset" }}</button>
            <p v-if="saveError" role="alert" class="notice notice-bad flex basis-full flex-wrap items-center justify-between gap-x-4">
              {{ saveError.text }}
              <button v-if="saveError.taken" type="button" class="font-medium hover:underline max-md:min-h-[44px]" :disabled="saving" @click="draft.save(true)">Replace it</button>
            </p>
          </form>
          <div v-else-if="onOutfit" class="flex gap-2.5">
            <button v-if="mode === 'custom' && pieces.pieces.length" type="button" class="btn btn-secondary flex-1" @click="draft.askName()">Save as preset</button>
            <button type="button" class="btn btn-primary flex-1" @click="apply">Use these</button>
          </div>
          <div v-else-if="onHair || onOwnPick" class="flex gap-2.5">
            <button type="button" class="btn btn-secondary flex-1" @click="ownScreen = false">Back to {{ onHair ? "styles" : `${tab}s` }}</button>
            <button type="button" class="btn btn-primary flex-1" @click="apply">Use these</button>
          </div>
          <div v-else class="flex items-center gap-2.5">
            <button v-if="tab === 'outfit' && !wide && barTitle" type="button" class="flex min-h-[44px] min-w-0 flex-1 items-center gap-3 pr-1.5 text-left" @click="ownScreen = true">
              <span class="min-w-0 flex-1">
                <span class="block truncate text-body font-medium">{{ barTitle }}</span>
                <span class="block text-cap text-fg-3">{{ mode === "custom" ? "Colours and prompt" : "Colour and prompt" }}</span>
              </span>
              <Icon name="chevron-down" :size="14" class="rotate-180 text-fg-3" />
            </button>
            <button v-else-if="tab === 'hair' && !wide && hairOn" type="button" class="flex min-h-[44px] min-w-0 flex-1 items-center gap-3 pr-1.5 text-left" @click="ownScreen = true">
              <span class="relative grid h-11 w-9 shrink-0 place-items-center overflow-hidden rounded bg-hover/60 text-fg-3" aria-hidden="true">
                <Icon name="hair" :size="16" />
                <img v-if="hairOn.image" :key="hairOn.image" :src="hairOn.image" alt="" class="absolute inset-0 size-full object-cover" @error="hideBroken" />
              </span>
              <span class="min-w-0 flex-1">
                <span class="block truncate text-body font-medium">{{ hairOn.name }}</span>
                <span class="block text-cap text-fg-3">Colour, bangs, prompt</span>
              </span>
              <Icon name="chevron-down" :size="14" class="rotate-180 text-fg-3" />
            </button>
            <button v-else-if="ownPick && !wide" type="button" class="flex min-h-[44px] min-w-0 flex-1 items-center gap-3 pr-1.5 text-left" @click="ownScreen = true">
              <span class="min-w-0 flex-1">
                <span class="block truncate text-body font-medium">{{ ownPick.label }}</span>
                <span class="block text-cap text-fg-3">Prompt, edit, remove</span>
              </span>
              <Icon name="chevron-down" :size="14" class="rotate-180 text-fg-3" />
            </button>
            <span v-else class="min-w-0 flex-1 truncate text-small text-fg-2">{{ pickSummary }}</span>
            <button v-if="tab === 'outfit' && wide && mode === 'custom' && pieces.pieces.length" type="button" class="btn btn-secondary" @click="draft.askName()">Save as preset</button>
            <button type="button" class="btn btn-primary" @click="apply">Use these</button>
          </div>
        </div>
      </template>
    </Drawer>
  </div>
</template>

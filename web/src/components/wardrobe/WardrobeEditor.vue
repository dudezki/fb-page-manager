<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { useAiJob } from "../../composables/useAiJob";
import { loadImage } from "../../lib/cropImage";
import { useImageModelChoice } from "../../lib/imageModels";
import { useStopGeneration } from "../../lib/stopGeneration";
import { cardJpeg, itemIcon, keepEntry, listNames, SPOT_LABELS, useWardrobe } from "../../lib/wardrobe";
import { wardrobeApi, type AttributeKind, type ChangeKind, type HairFields, type PicturedEntry, type WardrobeAttribute, type WardrobeHair, type WardrobeItem, type WardrobeOutfit } from "../../lib/wardrobeApi";
import AiStatus from "../AiStatus.vue";
import Drawer from "../Drawer.vue";
import Dropdown from "../Dropdown.vue";
import Icon from "../Icon.vue";
import AiKeyNotice from "../AiKeyNotice.vue";
import { useAiReady } from "../../lib/aiReady";
import ChipField from "./ChipField.vue";

/** Adds or edits one entry of the wardrobe catalog (Figma 43 L, 44 I). Mounted per entry; `id` null adds a new one. */
export type EntryType = "items" | "outfits" | "hair" | "attributes";
const props = defineProps<{ type: EntryType; id: string | null }>();
const emit = defineEmits<{ close: []; created: [id: string] }>();
const { catalog, items, outfits, attributes, hairs } = useWardrobe();
/** Opened after mounting and closed before unmounting, so the drawer slides, takes focus and gives it back. */
const open = ref(false);
onMounted(() => (open.value = true));
function finish() {
  open.value = false;
  setTimeout(() => emit("close"), 200);
}

/** These pictures belong to the workspace, so a Page's own key doesn't make them. */
const aiReady = useAiReady("pictures", null);
const NOUN = { items: "piece", outfits: "outfit", hair: "hairstyle", attributes: "attribute" }[props.type];
const item = computed(() => (props.type === "items" && props.id ? items.value.get(props.id) : undefined));
const outfit = computed(() => (props.type === "outfits" && props.id ? outfits.value.get(props.id) : undefined));
const attribute = computed(() => (props.type === "attributes" && props.id ? attributes.value.get(props.id) : undefined));
const hair = computed(() => (props.type === "hair" && props.id ? hairs.value.get(props.id) : undefined));
const entry = computed<PicturedEntry | WardrobeAttribute | undefined>(() => item.value ?? outfit.value ?? hair.value ?? attribute.value);
const saved = computed(() => outfit.value?.kind === "saved");
const image = computed(() => item.value?.image ?? outfit.value?.image ?? hair.value?.image ?? null);

/** One form for every kind; only the fields that apply are shown and sent. */
const blank = () => ({
  name: item.value?.name ?? outfit.value?.name ?? hair.value?.name ?? attribute.value?.label ?? "",
  category: item.value?.category ?? "tops",
  spot: item.value?.spot ?? "bag",
  prompt: item.value?.prompt ?? outfit.value?.prompt ?? hair.value?.prompt ?? attribute.value?.words ?? "",
  tags: [...(item.value?.tags ?? outfit.value?.tags ?? hair.value?.tags ?? [])],
  aesthetics: [...(item.value?.aesthetics ?? [])],
  occasions: [...(item.value?.occasions ?? outfit.value?.occasions ?? [])],
  materials: [...(item.value?.materials ?? [])],
  canChange: [...(item.value?.canChange ?? ["colour", "fit", "material", "pattern"])] as ChangeKind[],
  group: outfit.value?.group ?? hair.value?.group ?? (props.type === "hair" ? "Down" : "Casual"),
  hairChange: (hair.value?.canChange ?? ["colour", "bangs"]).join(),
  kind: (attribute.value?.kind ?? "fit") as AttributeKind,
  categories: [...(attribute.value?.categories ?? [])],
  excludes: [...(attribute.value?.excludes ?? [])],
});
const form = ref(blank());
const initial = ref(JSON.stringify(form.value));
const dirty = computed(() => JSON.stringify(form.value) !== initial.value);

const categories = computed(() => catalog.value?.categories.map((c) => ({ value: c.id, label: c.label })) ?? []);
const spots = Object.entries(SPOT_LABELS).map(([value, label]) => ({ value, label }));
const of = (kind: AttributeKind) => catalog.value?.attributes.filter((a) => a.kind === kind).map((a) => ({ value: a.id, label: a.label })) ?? [];
const aesthetics = computed(() => catalog.value?.outfits.filter((o) => o.kind === "aesthetic").map((o) => ({ value: o.id, label: o.name })) ?? []);
/** Made from a photo in Photo setup: it stays under "Yours". */
const own = computed(() => !!(outfit.value ?? hair.value)?.own);
/** An aesthetic stays one, because pieces are tagged with it. */
const groups = computed(() => {
  if (props.type === "hair") return catalog.value?.hairGroups.map((g) => ({ value: g, label: g })) ?? [];
  const all = [...new Set(catalog.value?.outfits.filter((o) => o.kind !== "saved" && !o.own).map((o) => o.group) ?? [])];
  return all.filter((g) => !outfit.value || (g === "Aesthetics") === (outfit.value.kind === "aesthetic")).map((g) => ({ value: g, label: g }));
});
const KINDS: { value: AttributeKind; label: string }[] = [
  { value: "fit", label: "Fit" },
  { value: "material", label: "Material" },
  { value: "pattern", label: "Pattern" },
  { value: "occasion", label: "Occasion" },
];
const CHANGES: { id: ChangeKind; label: string }[] = [
  { id: "colour", label: "Colour" },
  { id: "fit", label: "Fit" },
  { id: "material", label: "Material" },
  { id: "pattern", label: "Pattern" },
];
const HAIR_CHANGES = [
  { value: "colour,bangs", label: "Colour, bangs" },
  { value: "colour", label: "Colour" },
  { value: "bangs", label: "Bangs" },
  { value: "", label: "Nothing" },
];
const toggleChange = (id: ChangeKind) => (form.value.canChange = CHANGES.map((c) => c.id).filter((c) => (c === id) !== form.value.canChange.includes(c)));

// ---- Save and archive ----
const busy = ref(false);
const error = ref<string | null>(null);
async function run(fn: () => Promise<void>) {
  if (busy.value) return;
  busy.value = true;
  error.value = null;
  try {
    await fn();
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    busy.value = false;
  }
}
const save = () =>
  run(async () => {
    const f = form.value;
    const id = props.id;
    let made: string;
    if (props.type === "items") {
      const fields = { name: f.name, category: f.category, prompt: f.prompt, tags: f.tags, aesthetics: f.aesthetics, occasions: f.occasions, materials: f.materials, canChange: f.canChange, spot: f.category === "accessories" ? f.spot : null };
      const r = await (id ? wardrobeApi.updateItem(id, fields) : wardrobeApi.createItem(fields));
      keepEntry("items", r.item);
      made = r.item.id;
    } else if (props.type === "outfits") {
      const shared = { name: f.name, tags: f.tags, occasions: f.occasions };
      const r = await (id ? wardrobeApi.updateOutfit(id, saved.value ? shared : { ...shared, ...(own.value ? {} : { group: f.group }), prompt: f.prompt }) : wardrobeApi.createOutfit({ ...shared, group: f.group, prompt: f.prompt }));
      keepEntry("outfits", r.outfit);
      made = r.outfit.id;
    } else if (props.type === "hair") {
      const fields: HairFields = { name: f.name, group: f.group, prompt: f.prompt, tags: f.tags, canChange: f.hairChange.split(",").filter(Boolean) as WardrobeHair["canChange"] };
      const r = await (id ? wardrobeApi.updateHair(id, own.value ? { ...fields, group: undefined } : fields) : wardrobeApi.createHair(fields));
      keepEntry("hair", r.hair);
      made = r.hair.id;
    } else {
      const fields = { label: f.name, words: f.prompt, categories: f.kind === "occasion" ? [] : f.categories, excludes: f.kind === "occasion" ? [] : f.excludes };
      const r = await (id ? wardrobeApi.updateAttribute(id, fields) : wardrobeApi.createAttribute({ ...fields, kind: f.kind }));
      keepEntry("attributes", r.attribute);
      made = r.attribute.id;
    }
    initial.value = JSON.stringify(form.value);
    // Anything new that can be pictured stays open, now that it can take a photo.
    if (!id && props.type !== "attributes") emit("created", made);
    else finish();
  });
const archive = (archived: boolean) =>
  run(async () => {
    const id = props.id!;
    if (props.type === "items") keepEntry("items", (await wardrobeApi.updateItem(id, { archived })).item);
    else if (props.type === "outfits") keepEntry("outfits", (await wardrobeApi.updateOutfit(id, { archived })).outfit);
    else if (props.type === "hair") keepEntry("hair", (await wardrobeApi.updateHair(id, { archived })).hair);
    else keepEntry("attributes", (await wardrobeApi.updateAttribute(id, { archived })).attribute);
    finish();
  });
function close() {
  if (!dirty.value || confirm("Close without saving your changes?")) finish();
}

// ---- Photo ----
const file = ref<HTMLInputElement | null>(null);
const pictured = props.type === "attributes" ? "items" : props.type;
const keepPhoto = (e: PicturedEntry) => keepEntry(pictured, e);
const store = async (src: string, whole = false) => keepPhoto((await wardrobeApi.setImage(pictured, props.id!, await cardJpeg(await loadImage(src), whole))).entry);
function upload(f: File | undefined) {
  if (file.value) file.value.value = "";
  if (!f) return;
  void run(async () => {
    if (!["image/jpeg", "image/png", "image/webp"].includes(f.type)) throw new Error("Choose a JPEG, PNG or WebP image.");
    const url = URL.createObjectURL(f);
    try {
      await store(url);
    } finally {
      URL.revokeObjectURL(url);
    }
  });
}
const { currentModel } = useImageModelChoice();
const gen = useStopGeneration();
const job = useAiJob();
const generating = computed(() => job.state.value === "working");
/** Known only for models priced per image. */
const about = computed(() => (/ per image$/.test(currentModel.value.price) ? `, about ${currentModel.value.price.replace(" per image", "")}` : ""));
async function generate() {
  if (generating.value || busy.value) return;
  error.value = null;
  if (dirty.value) return void (error.value = "Save your changes first, so the photo matches the wording.");
  job.start([`Photographing it with ${currentModel.value.label}…`]);
  try {
    const { entry: made } = await wardrobeApi.generateImage(pictured, props.id!, currentModel.value.id || undefined, gen.begin());
    keepPhoto(made);
    // The full-size picture is already kept; a small copy makes the lists quick. Losing this step costs nothing.
    if (made.image) await store(made.image, props.type !== "hair").catch(() => {});
    job.done("Photo added");
  } catch (e) {
    if (gen.handled(e)) job.fail("Stopped · nothing saved");
    else job.fail(e instanceof Error ? e.message : String(e));
  }
}
</script>

<template>
  <Drawer :open="open" :title="entry ? form.name || 'Untitled' : `New ${NOUN}`" :locked="generating" @close="close">
    <form id="wardrobe-form" class="space-y-4" @submit.prevent="save">
      <div class="flex gap-4">
        <div v-if="type !== 'attributes'" class="relative grid h-[140px] w-28 shrink-0 place-items-center overflow-hidden rounded-md bg-hover/60 text-fg-3">
          <img v-if="image" :src="image" alt="" class="absolute inset-0 size-full object-cover" />
          <Icon v-else :name="type === 'items' ? itemIcon({ category: form.category, spot: form.category === 'accessories' ? form.spot : null }) : type === 'hair' ? 'hair' : 'hanger'" :size="44" />
        </div>
        <div class="min-w-0 flex-1 space-y-3">
          <label class="block"><span class="label">Name</span><input v-model="form.name" class="field" maxlength="60" required /></label>
          <div v-if="type === 'items'" class="flex gap-3 [&>div]:min-w-0 [&>div]:flex-1">
            <div><span class="label">Category</span><Dropdown v-model="form.category" class="w-full" :options="categories" label="Category" /></div>
            <div v-if="form.category === 'accessories'"><span class="label">Worn</span><Dropdown v-model="form.spot" class="w-full" :options="spots" label="Worn" /></div>
          </div>
          <div v-else-if="!own && (type === 'hair' || (type === 'outfits' && !saved && outfit?.kind !== 'aesthetic'))"><span class="label">Group</span><Dropdown v-model="form.group" class="w-full" :options="groups" label="Group" /></div>
          <div v-else-if="type === 'attributes' && !entry"><span class="label">Kind</span><Dropdown v-model="form.kind" class="w-full" :options="KINDS" label="Kind" /></div>
          <template v-if="type !== 'attributes' && entry">
            <div class="flex gap-2">
              <button type="button" class="btn btn-secondary shrink-0" :disabled="busy || generating" @click="file?.click()">Upload photo</button>
              <button v-if="aiReady && !generating" type="button" class="btn btn-secondary" :disabled="busy || !currentModel.id" @click="generate">Generate{{ about }}</button>
              <button v-else-if="aiReady" type="button" class="btn border border-bad text-bad hover:bg-bad-soft" @click="gen.stop()">Stop</button>
              <input ref="file" type="file" accept="image/jpeg,image/png,image/webp" class="hidden" tabindex="-1" aria-hidden="true" @change="upload(($event.target as HTMLInputElement).files?.[0])" />
              <AiStatus v-if="job.state.value" class="h-8! flex-1" :state="job.state.value" :steps="job.steps.value" :label="job.label.value" :started-at="job.startedAt.value" @retry="generate" />
            </div>
            <AiKeyNotice v-if="!aiReady" to="make pictures with AI" />
            <p v-if="gen.stoppedNote.value" class="text-cap text-fg-3">The model may still bill that image.</p>
          </template>
        </div>
      </div>

      <div v-if="saved && outfit?.custom" class="text-small text-fg-2"><span class="label">Pieces</span>{{ listNames(outfit.custom.pieces.flatMap((p) => items.get(p.id)?.name ?? [])) }}</div>
      <label v-else class="block">
        <span class="label">Prompt wording</span>
        <textarea v-model="form.prompt" class="field min-h-[58px] resize-y" rows="2" :maxlength="type === 'attributes' ? 120 : 400" required @keydown.enter.prevent />
      </label>

      <ChipField v-if="type === 'items'" v-model="form.aesthetics" label="Aesthetics (tags only, never a limit)" :options="aesthetics" />
      <ChipField v-if="type === 'items' || type === 'outfits'" v-model="form.occasions" label="Occasions" :options="of('occasion')" />
      <ChipField v-if="type === 'items'" v-model="form.materials" label="Materials" :options="of('material')" />
      <ChipField v-if="type !== 'attributes'" v-model="form.tags" label="Tags" />
      <div v-if="type === 'hair'"><span class="label">Can be changed</span><Dropdown v-model="form.hairChange" class="w-full" :options="HAIR_CHANGES" label="Can be changed" /></div>
      <template v-if="type === 'attributes' && form.kind !== 'occasion'">
        <ChipField v-model="form.categories" label="Offered for (every category when empty)" :options="categories" />
        <ChipField v-model="form.excludes" label="Not offered for pieces tagged" />
      </template>
      <div v-if="type === 'items'" role="group" aria-label="Can be changed when dressing someone">
        <span class="label">Can be changed when dressing someone</span>
        <div class="flex flex-wrap gap-1.5">
          <button
            v-for="c in CHANGES"
            :key="c.id"
            type="button"
            :aria-pressed="form.canChange.includes(c.id)"
            class="flex h-8 items-center gap-1.5 rounded-full border px-3 text-small font-medium"
            :class="form.canChange.includes(c.id) ? 'border-accent bg-accent-soft text-fg' : 'border-line-strong text-fg-2 hover:text-fg'"
            @click="toggleChange(c.id)"
          >
            {{ c.label }}
          </button>
        </div>
      </div>
    </form>

    <template #footer>
      <p v-if="error" role="alert" class="notice notice-bad basis-full">{{ error }}</p>
      <button v-if="entry && !entry.archived" type="button" class="btn border border-bad text-bad hover:bg-bad-soft" :disabled="busy || generating" @click="archive(true)">
        <span class="max-w-[220px] truncate">Archive {{ item?.name ?? outfit?.name ?? hair?.name ?? attribute?.label }}</span>
      </button>
      <button v-else-if="entry" type="button" class="btn btn-secondary" :disabled="busy || generating" @click="archive(false)">Restore</button>
      <button type="submit" form="wardrobe-form" class="btn btn-primary ml-auto" :disabled="busy || generating">Save {{ NOUN }}</button>
    </template>
  </Drawer>
</template>

<script setup lang="ts">
import { computed, ref } from "vue";
import { useSkeleton } from "../../composables/useSkeleton";
import { itemIcon, keepEntry, listNames, loadWardrobe, useWardrobe } from "../../lib/wardrobe";
import { wardrobeApi } from "../../lib/wardrobeApi";
import Dropdown from "../Dropdown.vue";
import Icon, { type IconName } from "../Icon.vue";
import StatusBar from "../StatusBar.vue";
import WardrobeEditor, { type EntryType } from "../wardrobe/WardrobeEditor.vue";
import EmptyState from "../EmptyState.vue";

/** Settings → Wardrobe: every piece, outfit, hairstyle and attribute offered for someone in a photo (Figma 43 K, 44 H). */
const { catalog, loadError, items, outfits, attributes, hairs } = useWardrobe();
void loadWardrobe();
const skeleton = useSkeleton(() => !catalog.value && !loadError.value);

const TABS: { id: EntryType; label: string; one: string; many: string }[] = [
  { id: "items", label: "Pieces", one: "piece", many: "pieces" },
  { id: "outfits", label: "Outfits", one: "outfit", many: "outfits" },
  { id: "hair", label: "Hair", one: "hairstyle", many: "hairstyles" },
  { id: "attributes", label: "Attributes", one: "attribute", many: "attributes" },
];
const tab = ref<EntryType>("items");
const words = computed(() => TABS.find((t) => t.id === tab.value)!);
const query = ref("");
const kind = ref<Record<EntryType, string>>({ items: "", outfits: "", hair: "", attributes: "" });
const show = ref<"active" | "archived">("active");
const SHOW = [
  { value: "active", label: "Active" },
  { value: "archived", label: "Archived" },
] as const;

interface Row {
  id: string;
  name: string;
  kind: string;
  kindLabel: string;
  detail: string;
  text: string;
  image: string | null;
  icon: IconName | null;
  archived: boolean;
}
const KIND_LABEL: Record<string, string> = { fit: "Fit", material: "Material", pattern: "Pattern", occasion: "Occasion" };
const nameOf = (id: string) => outfits.value.get(id)?.name ?? "";
const rows = computed<Row[]>(() => {
  const c = catalog.value;
  if (!c) return [];
  if (tab.value === "items")
    return c.items.map((i) => ({
      id: i.id,
      name: i.name,
      kind: i.category,
      kindLabel: c.categories.find((x) => x.id === i.category)?.label ?? i.category,
      detail: [i.aesthetics.map(nameOf).filter(Boolean).join(", "), i.tags.join(", ")].filter(Boolean).join(" · "),
      text: `${i.name} ${i.prompt} ${i.tags.join(" ")}`,
      image: i.image,
      icon: itemIcon(i),
      archived: i.archived,
    }));
  if (tab.value === "outfits")
    return c.outfits.map((o) => ({
      id: o.id,
      name: o.name,
      kind: o.group,
      kindLabel: o.group,
      detail: o.custom ? listNames(o.custom.pieces.flatMap((p) => items.value.get(p.id)?.name ?? [])) : (o.prompt ?? ""),
      text: `${o.name} ${o.prompt ?? ""} ${o.tags.join(" ")}`,
      image: o.image,
      icon: "hanger",
      archived: o.archived,
    }));
  if (tab.value === "hair")
    return c.hair.map((h) => ({ id: h.id, name: h.name, kind: h.group, kindLabel: h.group, detail: h.tags.join(", "), text: `${h.name} ${h.prompt} ${h.tags.join(" ")}`, image: h.image, icon: "hair", archived: h.archived }));
  return c.attributes.map((a) => ({ id: a.id, name: a.label, kind: a.kind, kindLabel: KIND_LABEL[a.kind] ?? a.kind, detail: a.words, text: `${a.label} ${a.words}`, image: null, icon: null, archived: a.archived }));
});
const kinds = computed(() => {
  const seen = new Map(rows.value.map((r) => [r.kind, r.kindLabel]));
  return [{ value: "", label: "All" }, ...[...seen].map(([value, label]) => ({ value, label }))];
});
const inView = computed(() => rows.value.filter((r) => r.archived === (show.value === "archived")));
const shown = computed(() => {
  const q = query.value.toLowerCase().split(/\s+/).filter(Boolean);
  return inView.value.filter((r) => (!kind.value[tab.value] || r.kind === kind.value[tab.value]) && q.every((w) => r.text.toLowerCase().includes(w)));
});
const filtered = computed(() => !!query.value.trim() || !!kind.value[tab.value]);
const noPhoto = computed(() => (tab.value === "attributes" ? 0 : shown.value.filter((r) => !r.image).length));
const DETAIL: Record<EntryType, string> = { items: "Aesthetics and tags", outfits: "Wording", hair: "Tags", attributes: "Wording" };

// ---- Editing ----
const editing = ref<{ type: EntryType; id: string | null } | null>(null);
const busy = ref<string | null>(null);
const note = ref<string | null>(null);
async function setArchived(r: Row) {
  busy.value = r.id;
  note.value = null;
  const archived = !r.archived;
  try {
    if (tab.value === "items") keepEntry("items", (await wardrobeApi.updateItem(r.id, { archived })).item);
    else if (tab.value === "outfits") keepEntry("outfits", (await wardrobeApi.updateOutfit(r.id, { archived })).outfit);
    else if (tab.value === "hair") keepEntry("hair", (await wardrobeApi.updateHair(r.id, { archived })).hair);
    else keepEntry("attributes", (await wardrobeApi.updateAttribute(r.id, { archived })).attribute);
  } catch (e) {
    note.value = e instanceof Error ? e.message : String(e);
  } finally {
    busy.value = null;
  }
}
function clear() {
  query.value = "";
  kind.value = { ...kind.value, [tab.value]: "" };
}
const exists = computed(() => editing.value?.id == null || { items, outfits, hair: hairs, attributes }[editing.value.type].value.has(editing.value.id));
</script>

<template>
  <div>
    <header class="mb-4 flex items-center justify-between gap-4">
      <h2 class="text-section font-semibold">Wardrobe</h2>
      <button type="button" class="btn btn-primary" :disabled="!catalog" @click="editing = { type: tab, id: null }">Add {{ words.one }}</button>
    </header>

    <div class="mb-4 flex flex-wrap gap-3">
      <div class="flex rounded-md bg-hover/40 p-0.5" role="group" aria-label="What to list">
        <button
          v-for="t in TABS"
          :key="t.id"
          type="button"
          :aria-pressed="tab === t.id"
          class="h-8 rounded px-3 text-small font-medium"
          :class="tab === t.id ? 'bg-app text-fg' : 'text-fg-2 hover:text-fg'"
          @click="((tab = t.id), (note = null))"
        >
          {{ t.label }}
        </button>
      </div>
      <!-- Search and filters wait until this tab has something to find. -->
      <label v-if="!catalog || rows.length" class="relative min-w-40 flex-1">
        <span class="sr-only">Search</span>
        <Icon name="search" class="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-fg-3" />
        <input v-model="query" type="search" class="field h-9 pl-9" :placeholder="tab === 'attributes' ? 'Search name or wording' : 'Search name, tag or prompt'" />
      </label>
      <div v-if="!catalog || rows.length" class="flex divide-x divide-line-strong rounded-md border border-line-strong">
        <Dropdown v-model="kind[tab]" :options="kinds" :label="tab === 'items' ? 'Category' : tab === 'attributes' ? 'Kind' : 'Group'" label-at="before" grouped />
        <Dropdown v-model="show" :options="SHOW" label="Show" label-at="before" grouped />
      </div>
    </div>

    <p v-if="loadError" role="alert" class="notice notice-bad flex items-center justify-between gap-4">
      Couldn't load the wardrobe.
      <button type="button" class="font-medium hover:underline" @click="loadWardrobe(true)">Try again</button>
    </p>
    <ul v-else-if="!catalog || skeleton" class="divide-y divide-line border-y border-line" :class="{ invisible: !skeleton }" aria-label="Loading the wardrobe">
      <li v-for="i in 8" :key="i" class="flex h-[55px] items-center gap-3.5">
        <span class="bone h-10 w-8 rounded" /><span class="bone h-3 w-32 rounded" /><span class="bone ml-16 h-3 w-16 rounded" /><span class="bone h-3 flex-1 rounded" />
      </li>
    </ul>
    <template v-else>
      <EmptyState v-if="!shown.length && filtered" graphic="no-match" :title="`No ${words.many} match`">
        <button type="button" class="btn btn-secondary" @click="clear">Clear filters</button>
      </EmptyState>
      <EmptyState v-else-if="!shown.length && show === 'archived'" graphic="no-match" :title="`No archived ${words.many}`">
        <button type="button" class="btn btn-secondary" @click="show = 'active'">Show active</button>
      </EmptyState>
      <EmptyState v-else-if="!shown.length" graphic="wardrobe" :title="tab === 'items' ? 'No clothing yet' : `No ${words.many} yet`" :text="tab === 'items' ? 'Add pieces to dress your characters in.' : 'What you add here can be used in any image of your characters.'">
        <button type="button" class="btn btn-secondary" @click="editing = { type: tab, id: null }">Add {{ words.one }}</button>
      </EmptyState>
      <div v-else class="overflow-x-auto">
        <table class="w-full min-w-[640px] table-fixed text-left text-small">
          <thead class="border-y border-line text-cap text-fg-2">
            <tr>
              <th scope="col" class="w-[30%] py-2.5 pr-3 font-normal" :class="{ 'pl-[40px]': tab !== 'attributes' }">Name</th>
              <th scope="col" class="w-[16%] py-2.5 pr-3 font-normal">{{ tab === "items" ? "Category" : tab === "attributes" ? "Kind" : "Group" }}</th>
              <th scope="col" class="py-2.5 pr-3 font-normal">{{ DETAIL[tab] }}</th>
              <th scope="col" class="w-[70px]"><span class="sr-only">Actions</span></th>
            </tr>
          </thead>
          <tbody class="divide-y divide-line border-b border-line">
            <tr v-for="r in shown" :key="r.id" class="group/row cursor-pointer hover:bg-raised/60 focus-within:bg-raised/60" @click="editing = { type: tab, id: r.id }">
              <td class="py-[7px] pr-3">
                <span class="flex items-center gap-3.5">
                  <span v-if="r.icon" class="relative grid h-10 w-8 shrink-0 place-items-center overflow-hidden rounded bg-hover/60 text-fg-3" aria-hidden="true">
                    <img v-if="r.image" :src="r.image" alt="" loading="lazy" class="absolute inset-0 size-full object-cover" />
                    <Icon v-else :name="r.icon" :size="14" />
                  </span>
                  <span class="min-w-0">
                    <button type="button" class="block max-w-full truncate text-left font-medium" @click.stop="editing = { type: tab, id: r.id }">{{ r.name }}</button>
                    <span v-if="!r.id.startsWith('saved-')" class="block truncate text-cap text-fg-3">{{ r.id }}</span>
                  </span>
                </span>
              </td>
              <td class="truncate pr-3 text-fg-2">{{ r.kindLabel }}</td>
              <td class="truncate pr-3 text-fg-2" :title="r.detail">{{ r.detail }}</td>
              <td class="pr-1 text-right">
                <button
                  type="button"
                  class="font-medium text-accent opacity-0 group-hover/row:opacity-100 group-focus-within/row:opacity-100 hover:underline [@media(hover:none)]:opacity-100"
                  :aria-label="`${r.archived ? 'Restore' : 'Archive'} ${r.name}`"
                  :disabled="busy === r.id"
                  @click.stop="setArchived(r)"
                >
                  {{ r.archived ? "Restore" : "Archive" }}
                </button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <StatusBar>
        <span class="tnum flex-1 text-fg-2" role="status">{{ shown.length }} {{ shown.length === 1 ? words.one : words.many }}</span>
        <span v-if="note" role="alert" class="text-bad">{{ note }}</span>
        <span v-else-if="noPhoto" class="tnum text-warn">{{ noPhoto }} without a thumbnail</span>
      </StatusBar>
    </template>

    <WardrobeEditor v-if="editing && exists" :key="`${editing.type}-${editing.id}`" :type="editing.type" :id="editing.id" @close="editing = null" @created="editing = { type: editing.type, id: $event }" />
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { onBeforeRouteLeave } from "vue-router";
import { api, type CatalogImageModel, type ImageModel } from "../../api";
import { useSkeleton } from "../../composables/useSkeleton";
import { loadImageModels } from "../../lib/imageModels";
import Icon from "../Icon.vue";
import ModelLogo from "../ModelLogo.vue";
import SectionsSkeleton from "../skeletons/SectionsSkeleton.vue";

/**
 * Settings → Artwork models: which AI Gateway image models the artwork picker offers, in what order,
 * how each handles the title, and which one is the default. Nothing changes until "Save models".
 */
type Row = ImageModel & { added?: boolean };

const rows = ref<Row[] | null>(null);
const defaultId = ref("");
const saved = ref(""); // fingerprint of the last saved state, to tell when there are unsaved changes
const catalogReadable = ref(true);
const loadError = ref<string | null>(null);
const skeleton = useSkeleton(() => !rows.value && !loadError.value);
const saveBusy = ref(false);
const saveMsg = ref<{ ok: boolean; text: string } | null>(null);

const fingerprint = () =>
  JSON.stringify({
    d: defaultId.value,
    m: rows.value?.map((r) => [r.gateway, r.letters]),
  });
const dirty = computed(
  () => rows.value !== null && fingerprint() !== saved.value,
);
const label = (r: Pick<Row, "label" | "name">) => r.label || r.name;

function take(r: {
  models: ImageModel[];
  defaultId: string;
  catalogReadable: boolean;
}) {
  rows.value = r.models.map((m) => ({ ...m }));
  defaultId.value = r.defaultId;
  catalogReadable.value = r.catalogReadable;
  saved.value = fingerprint();
}

onMounted(async () => {
  try {
    take(await api.imageModelSettings());
  } catch (e) {
    loadError.value = e instanceof Error ? e.message : String(e);
  }
});

// ---- List edits ----
function move(i: number, to: number) {
  const list = rows.value!;
  if (to < 0 || to >= list.length || to === i) return;
  const [r] = list.splice(i, 1);
  list.splice(to, 0, r!);
  saveMsg.value = null;
}
function remove(r: Row) {
  rows.value = rows.value!.filter((x) => x !== r);
  if (defaultId.value === r.id)
    defaultId.value =
      rows.value.find((x) => x.available)?.id ?? rows.value[0]?.id ?? "";
  saveMsg.value = null;
}
function setLetters(r: Row, letters: boolean) {
  r.letters = letters;
  saveMsg.value = null;
}

// Pointer drag to reorder; the grip is also a keyboard handle (arrow keys).
const dragFrom = ref<number | null>(null);
const dragOver = ref<number | null>(null);
function onGripKey(e: KeyboardEvent, i: number) {
  if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
  e.preventDefault();
  const to = e.key === "ArrowUp" ? i - 1 : i + 1;
  move(i, to);
  requestAnimationFrame(() =>
    document.querySelector<HTMLButtonElement>(`[data-grip="${to}"]`)?.focus(),
  );
}
function onDrop(i: number) {
  if (dragFrom.value !== null) move(dragFrom.value, i);
  dragFrom.value = dragOver.value = null;
}

// ---- Add a model ----
const catalog = ref<CatalogImageModel[] | null>(null);
const catalogError = ref<string | null>(null);
const query = ref("");
async function loadCatalog() {
  if (catalog.value) return;
  catalogError.value = null;
  try {
    catalog.value = (await api.imageModelCatalog()).models;
  } catch (e) {
    catalogError.value = e instanceof Error ? e.message : String(e);
  }
}
const inList = computed(() => new Set(rows.value?.map((r) => r.gateway) ?? []));
const results = computed(() => {
  const q = query.value.trim().toLowerCase();
  if (!q || !catalog.value) return [];
  return catalog.value
    .filter((c) =>
      `${c.name} ${c.gateway} ${c.owner}`.toLowerCase().includes(q),
    )
    .slice(0, 12);
});
function add(c: CatalogImageModel) {
  // FLUX paints clean art best; every other model is asked to letter the title, as before.
  rows.value!.push({
    id: c.gateway,
    gateway: c.gateway,
    label: "",
    letters: !c.gateway.startsWith("bfl/"),
    api: c.api,
    name: c.name.replace(/\s*\([^)]*\)\s*$/, "") || c.name,
    owner: c.owner,
    description: c.description,
    price: c.price,
    available: true,
    added: true,
  });
  saveMsg.value = null;
}

// ---- Save ----
async function save() {
  if (!rows.value) return;
  saveBusy.value = true;
  saveMsg.value = null;
  try {
    const r = await api.saveImageModelSettings({
      models: rows.value.map(({ id, gateway, label, letters, api: how }) => ({
        id,
        gateway,
        label,
        letters,
        api: how,
      })),
      defaultId: defaultId.value,
    });
    take(r);
    void loadImageModels(true); // pickers elsewhere in the app pick up the new list
    saveMsg.value = {
      ok: true,
      text: "Models saved. The artwork picker uses them now.",
    };
  } catch (e) {
    saveMsg.value = {
      ok: false,
      text: e instanceof Error ? e.message : String(e),
    };
  } finally {
    saveBusy.value = false;
  }
}

onBeforeRouteLeave(
  () => !dirty.value || confirm("Leave without saving your model changes?"),
);
</script>

<template>
  <div class="space-y-8">
    <header>
      <h2 class="text-section font-semibold">Artwork models</h2>
      <p class="mt-0.5 max-w-[68ch] text-small text-fg-3">
        The image models in the artwork picker, all through Vercel AI Gateway.
        Names, descriptions and prices come from AI Gateway; you choose which
        ones appear and how each handles the title.
      </p>
    </header>

    <p
      v-if="loadError"
      role="alert"
      class="rounded-md bg-bad-soft px-3 py-2 text-small text-bad"
    >
      Couldn't load the models: {{ loadError }}
    </p>
    <SectionsSkeleton
      v-if="skeleton"
      label="Loading the artwork models…"
      :sections="[
        { title: 'In the picker', fields: 2 },
        { title: 'Add a model', fields: 1 },
      ]"
    />

    <form v-else-if="rows" class="fade-in space-y-8" @submit.prevent="save">
      <section class="border-t border-line pt-8" aria-labelledby="picker-h">
        <h2 id="picker-h" class="text-section font-semibold">In the picker</h2>
        <p class="mt-1 max-w-[68ch] text-small text-fg-3">
          Shown in this order; drag a row, or focus its handle and use the arrow
          keys. <strong class="font-medium text-fg-2">Letters it</strong> asks
          the model to paint the title into the art.
          <strong class="font-medium text-fg-2">App adds it</strong> keeps the
          art clean and the app letters your styled title on top.
        </p>
        <p
          v-if="!catalogReadable"
          role="status"
          class="mt-3 rounded-md bg-warn-soft px-3 py-2 text-small text-warn"
        >
          AI Gateway's model list can't be read right now, so prices are missing
          and new models can't be added. Reordering and removing still work.
        </p>

        <ul
          class="mt-4 overflow-hidden rounded-lg border border-line bg-surface"
          aria-label="Models in the picker"
        >
          <li
            v-for="(r, i) in rows"
            :key="r.gateway"
            class="flex flex-wrap items-center gap-x-3.5 gap-y-2 py-3 pr-3 pl-2 transition-colors"
            :class="[
              i ? 'border-t border-line' : '',
              dragOver === i && dragFrom !== i ? 'bg-hover' : '',
              dragFrom === i ? 'opacity-50' : '',
            ]"
            @dragover.prevent="dragOver = i"
            @dragleave="dragOver = dragOver === i ? null : dragOver"
            @drop.prevent="onDrop(i)"
          >
            <button
              type="button"
              :data-grip="i"
              draggable="true"
              class="grid h-9 w-6 shrink-0 cursor-grab place-items-center rounded text-fg-3 hover:text-fg-2 focus-visible:text-fg active:cursor-grabbing"
              :aria-label="`Move ${label(r)}, position ${i + 1} of ${rows.length}. Use the up and down arrow keys.`"
              @keydown="onGripKey($event, i)"
              @dragstart="dragFrom = i"
              @dragend="dragFrom = dragOver = null"
            >
              <svg
                width="10"
                height="16"
                viewBox="0 0 10 16"
                fill="currentColor"
                aria-hidden="true"
              >
                <circle cx="2.5" cy="3" r="1.3" />
                <circle cx="7.5" cy="3" r="1.3" />
                <circle cx="2.5" cy="8" r="1.3" />
                <circle cx="7.5" cy="8" r="1.3" />
                <circle cx="2.5" cy="13" r="1.3" />
                <circle cx="7.5" cy="13" r="1.3" />
              </svg>
            </button>
            <ModelLogo
              :provider="r.owner"
              :size="36"
              :class="{ 'opacity-50': !r.available }"
            />
            <div class="min-w-0 flex-1 basis-56">
              <div class="flex flex-wrap items-center gap-2">
                <span
                  class="text-small font-medium"
                  :class="r.available ? 'text-fg' : 'text-fg-3'"
                  >{{ label(r) }}</span
                >
                <span
                  v-if="r.id === defaultId"
                  class="rounded bg-accent/15 px-1.5 text-[11px] font-medium text-accent"
                  >Default</span
                >
                <span
                  v-if="r.added"
                  class="rounded bg-warn-soft px-1.5 text-[11px] font-medium text-warn"
                  >Added · not saved</span
                >
              </div>
              <p
                class="mt-0.5 flex min-w-0 flex-wrap gap-x-2 text-cap text-fg-3"
              >
                <span class="truncate font-mono">{{ r.gateway }}</span>
                <span v-if="r.price" class="tnum text-fg-2"
                  ><span aria-hidden="true" class="text-fg-3">· </span
                  >{{ r.price }}</span
                >
              </p>
              <p v-if="!r.available" class="mt-1 text-cap text-warn">
                No longer on AI Gateway, so it is hidden from the picker. Drafts
                made with it keep their name.
              </p>
            </div>

            <div class="ml-auto flex shrink-0 items-center gap-3">
              <div v-if="r.available" class="flex items-center gap-2">
                <span :id="`title-${i}`" class="text-cap text-fg-3">Title</span>
                <div
                  role="radiogroup"
                  :aria-labelledby="`title-${i}`"
                  class="flex rounded-md bg-raised p-0.5"
                >
                  <button
                    v-for="opt in [
                      { v: true, t: 'Letters it' },
                      { v: false, t: 'App adds it' },
                    ]"
                    :key="opt.t"
                    type="button"
                    role="radio"
                    :aria-checked="r.letters === opt.v"
                    class="rounded px-2.5 py-1 text-cap font-medium transition-colors"
                    :class="
                      r.letters === opt.v
                        ? 'bg-hover text-fg'
                        : 'text-fg-3 hover:text-fg-2'
                    "
                    @click="setLetters(r, opt.v)"
                  >
                    {{ opt.t }}
                  </button>
                </div>
              </div>

              <div class="flex shrink-0 items-center">
                <button
                  v-if="r.available && r.id !== defaultId"
                  type="button"
                  class="btn btn-ghost h-8 px-2 text-cap"
                  @click="
                    defaultId = r.id;
                    saveMsg = null;
                  "
                >
                  Make default
                </button>
                <button
                  type="button"
                  class="btn btn-ghost h-8 px-2 text-cap text-fg-3"
                  :disabled="rows.length === 1"
                  :aria-label="`Remove ${label(r)} from the picker`"
                  @click="remove(r)"
                >
                  Remove
                </button>
              </div>
            </div>
          </li>
        </ul>
      </section>

      <section class="border-t border-line pt-8" aria-labelledby="add-h">
        <h2 id="add-h" class="text-section font-semibold">Add a model</h2>
        <p class="mt-1 max-w-[68ch] text-small text-fg-3">
          Search the image models AI Gateway offers right now, including Gemini
          image models. Generating with a model is billed to AI Gateway as
          usual.
        </p>
        <label
          class="mt-4 flex items-center gap-2 rounded-md border border-line bg-app px-3 focus-within:border-accent"
        >
          <Icon name="search" class="text-fg-3" />
          <span class="sr-only">Search AI Gateway image models</span>
          <input
            v-model="query"
            type="search"
            autocomplete="off"
            spellcheck="false"
            placeholder="Search by name or maker, e.g. seedream, gemini, recraft"
            class="h-10 flex-1 bg-transparent text-small text-fg outline-none placeholder:text-fg-3"
            :disabled="!catalogReadable"
            @focus="loadCatalog"
            @keydown.enter.prevent
          />
        </label>
        <p v-if="catalogError" role="alert" class="mt-2 text-small text-bad">
          {{ catalogError }}
        </p>
        <p
          v-else-if="query.trim() && !catalog"
          class="mt-2 text-small text-fg-3"
        >
          Loading AI Gateway's models…
        </p>
        <p
          v-else-if="query.trim() && !results.length"
          class="mt-2 text-small text-fg-3"
        >
          No image model matches “{{ query.trim() }}”.
        </p>

        <ul
          v-if="results.length"
          class="mt-2 overflow-hidden rounded-lg border border-line-strong bg-raised py-1"
          aria-label="Matching image models"
        >
          <li
            v-for="c in results"
            :key="c.gateway"
            class="flex items-center gap-3 px-3 py-2.5"
          >
            <ModelLogo :provider="c.owner" :size="36" />
            <div class="min-w-0 flex-1">
              <p class="flex flex-wrap items-baseline gap-x-2">
                <span class="text-small font-medium text-fg">{{ c.name }}</span>
                <span class="truncate font-mono text-cap text-fg-3">{{
                  c.gateway
                }}</span>
              </p>
              <p class="mt-0.5 line-clamp-2 text-cap text-fg-2">
                {{ c.description
                }}<template v-if="c.price"
                  ><span class="text-fg-3"> · </span
                  ><span class="tnum">{{ c.price }}</span></template
                >
              </p>
            </div>
            <span
              v-if="inList.has(c.gateway)"
              class="flex shrink-0 items-center gap-1 text-cap font-medium text-ok"
              ><Icon name="check" :size="14" /> In the picker</span
            >
            <button
              v-else
              type="button"
              class="btn btn-secondary h-8 shrink-0 px-2.5 text-cap"
              :aria-label="`Add ${c.name} to the picker`"
              @click="add(c)"
            >
              + Add
            </button>
          </li>
        </ul>
        <p class="mt-3 text-cap text-fg-3">
          Names and prices refresh from AI Gateway once a day. Removing a model
          only hides it from the picker; drafts made with it keep their name and
          cost.
        </p>
      </section>

      <div
        class="sticky bottom-0 flex items-center gap-3 border-t border-line bg-app/95 py-3 backdrop-blur-sm"
      >
        <button class="btn btn-primary" :disabled="saveBusy || !dirty">
          {{ saveBusy ? "Saving…" : "Save models" }}
        </button>
        <p
          v-if="saveMsg"
          role="status"
          class="text-small"
          :class="saveMsg.ok ? 'text-ok' : 'text-bad'"
        >
          {{ saveMsg.text }}
        </p>
        <p v-else-if="dirty" class="text-small text-fg-3">Unsaved changes</p>
      </div>
    </form>
  </div>
</template>

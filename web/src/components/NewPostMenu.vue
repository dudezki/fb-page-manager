<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, useId } from "vue";
import { useRouter } from "vue-router";
import { api } from "../api";
import { useAppStore } from "../stores/app";
import Icon, { type IconName } from "./Icon.vue";

/**
 * New post (concept 77): the one way to start a post. It asks one thing: Photo, Video or Text. Photo and Text start a
 * draft in the post editor; Video opens the movie upload (File or Motion). Contributors can only upload movies, so
 * for them it opens the upload straight away. On phones the choices open as a bottom sheet.
 *
 * The trigger is this component's own button: pass its classes and label as usual. `at` (ISO time) starts a photo or
 * text draft with its Schedule drawer on that time, as a Calendar day does.
 */
defineOptions({ inheritAttrs: false });
const props = defineProps<{ at?: string }>();

const store = useAppStore();
const router = useRouter();
const uid = useId();

const KINDS: { kind: "photo" | "video" | "text"; label: string; hint: string; icon: IconName }[] = [
  { kind: "photo", label: "Photo", hint: "Generate or upload an image", icon: "image" },
  { kind: "video", label: "Video", hint: "Upload a movie, or make one with Motion", icon: "film" },
  { kind: "text", label: "Text", hint: "Write it with AI, no photo", icon: "edit" },
];

const open = ref(false);
const busy = ref(false);
const error = ref<string | null>(null);
const trigger = ref<HTMLButtonElement | null>(null);
const menu = ref<HTMLElement | null>(null);
const items = ref<HTMLButtonElement[]>([]);
/** Where the menu floats on wider screens: under the button, or above it when there's no room below. */
const pos = ref<{ left: number; top?: number; bottom?: number }>({ left: 0 });
const MENU_W = 300;
const MENU_H = 200;

async function onTrigger() {
  if (busy.value) return;
  if (!store.isOwner) return void router.push({ name: "new-batch" });
  if (open.value) return close();
  const r = trigger.value!.getBoundingClientRect();
  const left = Math.max(8, Math.min(r.left, window.innerWidth - MENU_W - 8));
  pos.value = window.innerHeight - r.bottom < MENU_H + 16 ? { left, bottom: window.innerHeight - r.top + 6 } : { left, top: r.bottom + 6 };
  error.value = null;
  open.value = true;
  document.addEventListener("pointerdown", onOutside, true);
  window.addEventListener("resize", closeQuiet);
  window.addEventListener("scroll", closeQuiet, true);
  await nextTick();
  items.value[0]?.focus();
}
function teardown() {
  document.removeEventListener("pointerdown", onOutside, true);
  window.removeEventListener("resize", closeQuiet);
  window.removeEventListener("scroll", closeQuiet, true);
}
function close() {
  open.value = false;
  teardown();
  trigger.value?.focus();
}
function closeQuiet(e?: Event) {
  if (e?.type === "scroll" && menu.value?.contains(e.target as Node)) return;
  open.value = false;
  teardown();
}
function onOutside(e: PointerEvent) {
  const t = e.target as Node;
  if (menu.value?.contains(t) || trigger.value?.contains(t)) return;
  closeQuiet();
}
onBeforeUnmount(teardown);

function onKey(e: KeyboardEvent) {
  const i = items.value.indexOf(document.activeElement as HTMLButtonElement);
  if (e.key === "Escape") {
    e.preventDefault();
    close();
  } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    const n = items.value.length;
    items.value[(i + (e.key === "ArrowDown" ? 1 : n - 1) + n) % n]?.focus();
  } else if (e.key === "Home" || e.key === "End") {
    e.preventDefault();
    items.value[e.key === "Home" ? 0 : items.value.length - 1]?.focus();
  } else if (e.key === "Tab") closeQuiet();
}

async function choose(kind: "photo" | "video" | "text") {
  if (kind === "video") {
    closeQuiet();
    return void router.push({ name: "new-batch" });
  }
  const page = store.selectedPage;
  if (!page) return void (error.value = "Choose a Page first.");
  busy.value = true;
  error.value = null;
  try {
    const { post } = await api.createDraft(page.id, kind);
    closeQuiet();
    await router.push({ name: "post", params: { id: post.id }, query: props.at ? { at: props.at } : {} });
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    busy.value = false;
  }
}
const label = computed(() => (busy.value ? "Starting…" : null));
</script>

<template>
  <button
    ref="trigger"
    type="button"
    v-bind="$attrs"
    :aria-haspopup="store.isOwner ? 'menu' : undefined"
    :aria-expanded="store.isOwner ? open : undefined"
    :aria-controls="open ? `${uid}-menu` : undefined"
    @click="onTrigger"
  >
    <template v-if="label">{{ label }}</template>
    <slot v-else />
  </button>
  <Teleport to="body">
    <template v-if="open">
      <div class="fixed inset-0 z-50 bg-black/50 md:hidden" aria-hidden="true" @click="close" />
      <div
        :id="`${uid}-menu`"
        ref="menu"
        role="menu"
        aria-label="New post"
        class="fixed z-50 flex flex-col border border-line-strong bg-raised shadow-2xl max-md:inset-x-0 max-md:bottom-0 max-md:rounded-t-2xl max-md:pb-[calc(16px+env(safe-area-inset-bottom))] md:w-[300px] md:rounded-xl md:py-1.5"
        :style="{ '--l': `${pos.left}px`, '--t': pos.top != null ? `${pos.top}px` : 'auto', '--b': pos.bottom != null ? `${pos.bottom}px` : 'auto' }"
        @keydown="onKey"
      >
        <span class="mx-auto mt-2 mb-1 h-1 w-9 rounded-full bg-line-strong md:hidden" aria-hidden="true" />
        <p class="px-5 pt-1 pb-2 text-section font-semibold md:hidden">New post</p>
        <button
          v-for="k in KINDS"
          :key="k.kind"
          ref="items"
          type="button"
          role="menuitem"
          :disabled="busy"
          class="flex w-full items-center gap-3 px-3 py-2.5 text-left outline-none hover:bg-hover focus-visible:bg-hover disabled:opacity-60 max-md:min-h-14 max-md:gap-3.5 max-md:px-5"
          @click="choose(k.kind)"
        >
          <span class="grid size-8 shrink-0 place-items-center rounded-lg border border-line bg-surface max-md:size-10"><Icon :name="k.icon" :size="16" /></span>
          <span class="min-w-0">
            <span class="block text-small font-medium max-md:text-body">{{ k.label }}</span>
            <span class="block text-cap text-fg-3 max-md:text-small">{{ k.hint }}</span>
          </span>
        </button>
        <p v-if="error" role="alert" class="px-3 pt-1 pb-1.5 text-cap text-bad max-md:px-5">{{ error }}</p>
      </div>
    </template>
  </Teleport>
</template>

<style scoped>
@media (min-width: 768px) {
  [role="menu"] {
    left: var(--l);
    top: var(--t);
    bottom: var(--b);
  }
}
</style>

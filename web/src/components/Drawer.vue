<script setup lang="ts">
import { nextTick, onBeforeUnmount, ref, useId, watch } from "vue";
import Icon from "./Icon.vue";

/**
 * Side drawer that slides in from the right over a dimmed backdrop; on phones (under 768px) it is a
 * bottom sheet that slides up, with a grab handle, up to 92% of the screen.
 * Esc, the backdrop and the close button dismiss it (unless `locked`); focus stays inside while
 * open and returns to whatever opened it. Motion is skipped for people who prefer reduced motion.
 */
/** `wide`: room for two columns on large screens (Generate asset, Figma 35). The `side` slot is a second column there, scrolling on its own (Figma 43). */
const props = defineProps<{ open: boolean; title: string; subtitle?: string; locked?: boolean; wide?: boolean }>();
const emit = defineEmits<{ close: [] }>();

const panel = ref<HTMLElement | null>(null);
const titleId = useId();
let opener: HTMLElement | null = null;
/** Open drawers, page-wide: a drawer opened from another keeps the page locked until the last one closes. */
const lock = (d: 1 | -1) => {
  const w = window as unknown as { __drawers?: number };
  w.__drawers = Math.max(0, (w.__drawers ?? 0) + d);
  document.documentElement.style.overflow = w.__drawers ? "hidden" : "";
};

function dismiss() {
  if (!props.locked) emit("close");
}

const focusable = () =>
  [...(panel.value?.querySelectorAll<HTMLElement>('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])') ?? [])].filter(
    (el) => !el.hasAttribute("disabled") && el.offsetParent !== null,
  );

function onKeydown(e: KeyboardEvent) {
  if (e.key === "Escape") {
    e.stopPropagation();
    dismiss();
  } else if (e.key === "Tab") {
    const els = focusable();
    if (!els.length) return;
    const first = els[0]!;
    const last = els[els.length - 1]!;
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  }
}

watch(
  () => props.open,
  async (isOpen) => {
    if (isOpen) {
      opener = document.activeElement as HTMLElement | null;
      lock(1);
      await nextTick();
      panel.value?.focus();
    } else {
      lock(-1);
      opener?.focus?.();
      opener = null;
    }
  },
);
onBeforeUnmount(() => {
  if (props.open) lock(-1);
});
</script>

<template>
  <Teleport to="body">
    <Transition
      enter-from-class="opacity-0"
      leave-to-class="opacity-0"
      enter-active-class="transition-opacity duration-300 ease-out motion-reduce:transition-none"
      leave-active-class="transition-opacity duration-200 ease-in motion-reduce:transition-none"
    >
      <div v-if="open" class="fixed inset-0 z-50 bg-black/60" aria-hidden="true" @click="dismiss" />
    </Transition>
    <Transition
      enter-from-class="max-md:translate-y-full md:translate-x-full"
      leave-to-class="max-md:translate-y-full md:translate-x-full"
      enter-active-class="transition-transform duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none"
      leave-active-class="transition-transform duration-200 ease-[cubic-bezier(0.4,0,1,1)] motion-reduce:transition-none"
    >
      <aside
        v-if="open"
        ref="panel"
        role="dialog"
        aria-modal="true"
        :aria-labelledby="titleId"
        tabindex="-1"
        class="fixed z-50 flex w-full flex-col border-line-strong bg-raised shadow-[-16px_0_40px_-12px_rgb(0_0_0/0.6)] outline-none max-md:inset-x-0 max-md:bottom-0 max-md:max-h-[92dvh] max-md:rounded-t-[20px] max-md:border-t md:inset-y-0 md:right-0 md:max-w-[600px] md:border-l"
        :class="{ 'lg:max-w-[1120px]': wide }"
        @keydown="onKeydown"
      >
        <span class="mx-auto mt-2 mb-[-4px] h-[5px] w-9 shrink-0 rounded-full bg-line-strong md:hidden" aria-hidden="true" />
        <header class="flex gap-3 border-b border-line px-5 py-4 max-md:py-2" :class="subtitle ? 'items-start' : 'items-center'">
          <slot name="lead" />
          <div class="min-w-0 flex-1">
            <h2 :id="titleId" class="text-section font-semibold wrap-anywhere">{{ title }}</h2>
            <p v-if="subtitle" class="mt-0.5 truncate text-small text-fg-3">{{ subtitle }}</p>
          </div>
          <!-- Replaces Close on a screen inside the drawer, which has a back button in `lead` -->
          <slot name="action">
            <button class="btn btn-ghost -mr-2 size-8 p-0 max-md:size-[44px]" aria-label="Close" :disabled="locked" @click="dismiss">
              <Icon name="x" />
            </button>
          </slot>
        </header>
        <div class="flex min-h-0 flex-1">
          <div
            class="min-w-0 flex-1 overflow-y-auto overscroll-contain px-5 py-4"
            :class="{ 'max-md:pb-[max(1rem,env(safe-area-inset-bottom))]': !$slots.footer }"
          >
            <slot />
          </div>
          <div v-if="$slots.side" class="w-[394px] shrink-0 overflow-y-auto overscroll-contain border-l border-line max-lg:hidden">
            <slot name="side" />
          </div>
        </div>
        <footer v-if="$slots.footer" class="flex flex-wrap gap-2 border-t border-line px-5 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
          <slot name="footer" />
        </footer>
      </aside>
    </Transition>
  </Teleport>
</template>

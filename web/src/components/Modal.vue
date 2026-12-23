<script setup lang="ts">
import { nextTick, onBeforeUnmount, ref, useId, watch } from "vue";

/**
 * A centred dialog over a dimmed page; on phones it fills the screen (`full`) or rises from the bottom. Esc and the
 * backdrop close it unless `locked`; focus stays inside and returns to what opened it. Side panels use Drawer.vue.
 */
const props = defineProps<{ open: boolean; title: string; width: string; full?: boolean; locked?: boolean }>();
const emit = defineEmits<{ close: [] }>();
const panel = ref<HTMLElement | null>(null);
const titleId = useId();
let opener: HTMLElement | null = null;

const dismiss = () => !props.locked && emit("close");
function onKeydown(e: KeyboardEvent) {
  if (e.key === "Escape") {
    e.stopPropagation();
    dismiss();
  } else if (e.key === "Tab") {
    const els = [...(panel.value?.querySelectorAll<HTMLElement>('button, [href], input, textarea, [tabindex]:not([tabindex="-1"])') ?? [])].filter((el) => !el.hasAttribute("disabled") && el.offsetParent !== null);
    const [first, last] = [els[0], els.at(-1)];
    if (!first || !last) return;
    if (e.shiftKey && (document.activeElement === first || document.activeElement === panel.value)) {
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
  async (on) => {
    document.documentElement.style.overflow = on ? "hidden" : "";
    if (on) {
      opener = document.activeElement as HTMLElement | null;
      await nextTick();
      (panel.value?.querySelector<HTMLElement>("[data-autofocus]") ?? panel.value)?.focus();
    } else {
      opener?.focus?.();
      opener = null;
    }
  },
  { immediate: true },
);
onBeforeUnmount(() => {
  if (props.open) document.documentElement.style.overflow = "";
});
</script>

<template>
  <Teleport to="body">
    <Transition
      enter-from-class="opacity-0"
      leave-to-class="opacity-0"
      enter-active-class="transition-opacity duration-150 ease-out motion-reduce:transition-none"
      leave-active-class="transition-opacity duration-100 ease-in motion-reduce:transition-none"
    >
      <div v-if="open" class="fixed inset-0 z-50 grid bg-black/60 p-4" :class="full ? 'place-items-center max-md:p-0' : 'place-items-center max-md:items-end max-md:p-0'" @pointerdown.self="dismiss">
        <section
          ref="panel"
          role="dialog"
          aria-modal="true"
          :aria-labelledby="titleId"
          tabindex="-1"
          class="flex w-full min-w-0 flex-col md:max-w-(--w) overflow-hidden border-line-strong bg-raised shadow-[0_24px_64px_-12px_rgb(0_0_0/0.7)] outline-none md:rounded-[10px] md:border"
          :class="full ? 'h-[min(720px,calc(100dvh-2rem))] max-md:h-dvh' : 'max-h-[calc(100dvh-2rem)] max-md:rounded-t-[20px] max-md:border-t max-md:pb-[env(safe-area-inset-bottom)]'"
          :style="{ '--w': width }"
          @keydown="onKeydown"
        >
          <slot :title-id="titleId" />
        </section>
      </div>
    </Transition>
  </Teleport>
</template>

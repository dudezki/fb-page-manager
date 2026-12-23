import { onBeforeUnmount, ref, shallowRef } from "vue";

/**
 * Hover state for a detail card. Opens after a short hover (or at once on keyboard focus), swaps instantly between
 * neighbours once open, and closes on leave, blur or Escape. Touch input is ignored: it has no hover.
 */
export function useHoverCard<T>(delay = 300) {
  const item = shallowRef<T | null>(null);
  const anchor = shallowRef<HTMLElement | null>(null);
  const open = ref(false);
  let showTimer: ReturnType<typeof setTimeout> | undefined;
  let hideTimer: ReturnType<typeof setTimeout> | undefined;

  const show = (i: T, el: HTMLElement, now: boolean) => {
    clearTimeout(hideTimer);
    clearTimeout(showTimer);
    const go = () => {
      if (!el.isConnected) return;
      item.value = i;
      anchor.value = el;
      open.value = true;
    };
    if (now || open.value) go();
    else showTimer = setTimeout(go, delay);
  };
  const close = () => {
    clearTimeout(showTimer);
    clearTimeout(hideTimer);
    open.value = false;
  };
  const hide = () => {
    clearTimeout(showTimer);
    clearTimeout(hideTimer);
    hideTimer = setTimeout(() => (open.value = false), 80); // bridges the gap between neighbours
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape" && open.value) {
      e.stopPropagation(); // close the card, not the drawer
      open.value = false;
    }
  };
  window.addEventListener("keydown", onKey, true);
  onBeforeUnmount(() => {
    window.removeEventListener("keydown", onKey, true);
    clearTimeout(showTimer);
    clearTimeout(hideTimer);
  });

  return {
    item,
    anchor,
    open,
    close,
    /** For a tap or Enter: opens the card at once, or closes the one already open for this item. */
    toggle: (i: T, el: HTMLElement) => (open.value && item.value === i ? close() : show(i, el, true)),
    bind: (i: T) => ({
      onPointerenter: (e: PointerEvent) => e.pointerType === "mouse" && show(i, e.currentTarget as HTMLElement, false),
      onPointerleave: (e: PointerEvent) => e.pointerType === "mouse" && hide(),
      onFocus: (e: FocusEvent) => (e.currentTarget as HTMLElement).matches(":focus-visible") && show(i, e.currentTarget as HTMLElement, true),
      onBlur: hide,
    }),
  };
}

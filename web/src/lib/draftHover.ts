import { onBeforeUnmount, ref, shallowRef } from "vue";
import type { Artwork } from "../api";

/**
 * Hover state for the draft thumbnails' detail card. Opens after a short hover (or at once on keyboard
 * focus), swaps instantly between drafts once open, and closes on leave, blur or Escape. Touch input is
 * ignored: the selected draft already shows these details under the preview.
 */
export function useDraftHover(delay = 300) {
  const artwork = shallowRef<Artwork | null>(null);
  const anchor = shallowRef<HTMLElement | null>(null);
  const open = ref(false);
  let showTimer: ReturnType<typeof setTimeout> | undefined;
  let hideTimer: ReturnType<typeof setTimeout> | undefined;

  const show = (a: Artwork, el: HTMLElement, now: boolean) => {
    clearTimeout(hideTimer);
    clearTimeout(showTimer);
    const go = () => {
      artwork.value = a;
      anchor.value = el;
      open.value = true;
    };
    if (now || open.value) go();
    else showTimer = setTimeout(go, delay);
  };
  const hide = () => {
    clearTimeout(showTimer);
    clearTimeout(hideTimer);
    hideTimer = setTimeout(() => (open.value = false), 80); // bridges the gap between neighbouring thumbnails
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
    artwork,
    anchor,
    open,
    bind: (a: Artwork) => ({
      onPointerenter: (e: PointerEvent) => e.pointerType === "mouse" && show(a, e.currentTarget as HTMLElement, false),
      onPointerleave: (e: PointerEvent) => e.pointerType === "mouse" && hide(),
      onFocus: (e: FocusEvent) => (e.currentTarget as HTMLElement).matches(":focus-visible") && show(a, e.currentTarget as HTMLElement, true),
      onBlur: hide,
    }),
    close: () => (open.value = false),
  };
}

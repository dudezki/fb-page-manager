import { onUnmounted, ref, watch, type WatchSource } from "vue";

/**
 * Whether to show a loading skeleton. Fast loads (under `delay` ms) never show one, so nothing
 * flickers; once shown it stays at least `min` ms, so it never flashes for a split second.
 */
export function useSkeleton(loading: WatchSource<boolean>, delay = 150, min = 300) {
  const show = ref(false);
  let shownAt = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  watch(
    loading,
    (on) => {
      clearTimeout(timer);
      if (on) {
        if (show.value) return;
        timer = setTimeout(() => {
          show.value = true;
          shownAt = Date.now();
        }, delay);
      } else if (show.value) {
        const left = min - (Date.now() - shownAt);
        if (left > 0) timer = setTimeout(() => (show.value = false), left);
        else show.value = false;
      }
    },
    { immediate: true },
  );
  onUnmounted(() => clearTimeout(timer));
  return show;
}

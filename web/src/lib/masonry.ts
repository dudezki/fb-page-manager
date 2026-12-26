import { computed, onBeforeUnmount, ref, watch } from "vue";
import type { PhotoPost } from "../api";

type Aspect = PhotoPost["aspect"];
/** A photo's height for a width of 1. */
export const HEIGHT_RATIO: Record<Aspect, number> = { "16:9": 9 / 16, "9:16": 16 / 9, "1:1": 1, "4:5": 5 / 4 };
/** Columns and rows of the painting tiles (GeneratingTiles) for each photo shape. */
export const TILE_GRID: Record<Aspect, [number, number]> = { "16:9": [12, 7], "9:16": [6, 10], "1:1": [8, 8], "4:5": [6, 8] };

/**
 * Cards at each photo's own shape in 2, 3 or 4 columns, by the width of `el`. Each card goes to the shortest column so
 * far, so the order still reads left to right. `text` is roughly the height of a card's words, in column widths.
 */
export function useMasonry<T extends { aspect: Aspect }>(items: () => T[], text = 0.45) {
  const el = ref<HTMLElement | null>(null);
  const width = ref(0);
  let observer: ResizeObserver | null = null;
  watch(el, (e) => {
    observer?.disconnect();
    if (!e) return;
    observer = new ResizeObserver(([entry]) => (width.value = entry!.contentRect.width));
    observer.observe(e);
  });
  onBeforeUnmount(() => observer?.disconnect());

  const count = computed(() => (width.value >= 1024 ? 4 : width.value >= 640 ? 3 : 2));
  const columns = computed(() => {
    const cols: T[][] = Array.from({ length: count.value }, () => []);
    const heights = Array(count.value).fill(0) as number[];
    for (const item of items()) {
      const i = heights.indexOf(Math.min(...heights));
      cols[i]!.push(item);
      heights[i]! += HEIGHT_RATIO[item.aspect] + text;
    }
    return cols;
  });
  return { el, width, count, columns };
}

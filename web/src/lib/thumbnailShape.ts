import { reactive } from "vue";
import type { ThumbnailChange } from "../api";

type Side = "before" | "after";
/** Width over height of each thumbnail seen so far, so a larger view opens in the right shape at once. */
const shapes = reactive(new Map<string, number>());

export function noteShape(id: string, side: Side, img: HTMLImageElement) {
  if (img.naturalWidth && img.naturalHeight) shapes.set(`${id}/${side}`, img.naturalWidth / img.naturalHeight);
}

/** A box in the picture's own shape, as large as fits in these limits (CSS lengths). Until it loads: its video's usual shape. */
export function boxOf(change: Pick<ThumbnailChange, "id" | "format">, side: Side, maxWidth: string, maxHeight: string) {
  const ratio = shapes.get(`${change.id}/${side}`) ?? (change.format === "reel" ? 9 / 16 : 16 / 9);
  return { width: `min(${maxWidth}, calc(${maxHeight} * ${ratio}))`, aspectRatio: String(ratio) };
}

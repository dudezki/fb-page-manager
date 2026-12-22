import type { Artwork } from "../api";
import { useHoverCard } from "./hoverCard";

/** The draft thumbnails' detail card. On touch, the selected draft already shows these details under the preview. */
export function useDraftHover(delay = 300) {
  const { item: artwork, ...rest } = useHoverCard<Artwork>(delay);
  return { artwork, ...rest };
}

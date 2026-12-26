import type { ArtworkReference } from "../api";

/** Who the artwork shows (Figma 87): a photo from this device or Assets, or a character with its first pictures. */
export interface ReferencePhoto {
  source: "upload" | "character";
  /** `sent` goes to the server; `src` is only for showing it here. */
  photo: { src: string; name: string; detail: string; sent: Extract<ArtworkReference, { jpeg: string } | { assetId: string }> } | null;
  character: { id: string; name: string; images: number } | null;
}

export const noReference = (): ReferencePhoto => ({ source: "upload", photo: null, character: null });

/** What goes with the prompt: only what is on show, so a photo waiting behind the other tab isn't sent by surprise. */
export function referenceToSend(r: ReferencePhoto): { sent: ArtworkReference; images: number } | null {
  if (r.source === "upload") return r.photo && { sent: r.photo.sent, images: 1 };
  return r.character?.images ? { sent: { characterId: r.character.id }, images: r.character.images } : null;
}

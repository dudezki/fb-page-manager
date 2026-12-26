import type { ArtworkReference } from "../api";
import { canvasJpegBase64 } from "./cropImage";

/**
 * What the artwork is made from: a photo from this device or Assets, or a character with its first pictures (Figma 87),
 * or a frame of the video to repaint (Figma 90).
 */
export interface ReferencePhoto {
  source: "upload" | "character" | "frame";
  /** `sent` goes to the server; `src` is only for showing it here. */
  photo: { src: string; name: string; detail: string; sent: Extract<ArtworkReference, { jpeg: string } | { assetId: string }> } | null;
  character: { id: string; name: string; images: number } | null;
  /** Set once the video shows a frame. `take` waits for the one under the handle. */
  frame: { take: () => Promise<{ canvas: HTMLCanvasElement; at: number }> } | null;
}

export const noReference = (): ReferencePhoto => ({ source: "upload", photo: null, character: null, frame: null });

const FRAME_SIDE = 1536; // as for an uploaded photo: plenty for the model, well under the request limit
async function frameToSend(take: NonNullable<ReferencePhoto["frame"]>["take"]): Promise<ArtworkReference> {
  const { canvas, at } = await take();
  const k = Math.min(1, FRAME_SIDE / Math.max(canvas.width, canvas.height));
  const c = document.createElement("canvas");
  c.width = Math.round(canvas.width * k);
  c.height = Math.round(canvas.height * k);
  c.getContext("2d")!.drawImage(canvas, 0, 0, c.width, c.height);
  return { jpeg: await canvasJpegBase64(c), frameAt: at };
}

/** What goes with the prompt: only what is on show, so a photo waiting behind another tab isn't sent by surprise. */
export function referenceToSend(r: ReferencePhoto): { get: () => Promise<ArtworkReference>; images: number } | null {
  const now = (sent: ArtworkReference, images: number) => ({ get: async () => sent, images });
  if (r.source === "upload") return r.photo && now(r.photo.sent, 1);
  if (r.source === "frame") {
    const f = r.frame;
    return f && { get: () => frameToSend(f.take), images: 1 };
  }
  return r.character?.images ? now({ characterId: r.character.id }, r.character.images) : null;
}

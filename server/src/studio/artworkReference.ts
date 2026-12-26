import { z } from "zod";
import { CHARACTER_REFERENCES, type ReferenceImage } from "../facebook/imageModels.js";
import { getCharacter, getImage, isJpeg, loadRefs, StudioError, UPLOAD_MAX_BYTES } from "./studio.js";

/**
 * Who to show on a thumbnail (Figma 87): one uploaded photo, one image from Assets, or a character. An uploaded photo
 * goes to the image model with this one request and is never stored.
 */
export const ArtworkReference = z.union([
  z.object({ jpeg: z.string().min(100).max(4_000_000).regex(/^[A-Za-z0-9+/=]+$/) }).strict(),
  z.object({ assetId: z.uuid() }).strict(),
  z.object({ characterId: z.uuid() }).strict(),
]);
export type ArtworkReference = z.infer<typeof ArtworkReference>;

/** The images to send. Assets and characters are the super admin's, and must belong to the Page the artwork is for. */
export async function artworkReferences(ref: ArtworkReference | undefined, pageId: string, isOwner: boolean): Promise<ReferenceImage[]> {
  if (!ref) return [];
  if ("jpeg" in ref) {
    const bytes = Buffer.from(ref.jpeg, "base64");
    if (!isJpeg(bytes) || bytes.length > UPLOAD_MAX_BYTES) throw new StudioError("The reference photo is not a valid JPEG under 3 MB.");
    return [{ bytes, mime: "image/jpeg" }];
  }
  if (!isOwner) throw new StudioError("Only the super admin can use characters and Assets. Upload a photo instead.", 403);
  let ids: string[];
  if ("characterId" in ref) {
    const c = await getCharacter(ref.characterId);
    if (!c || c.pageId !== pageId) throw new StudioError("Character not found on this Page.", 404);
    ids = c.setIds.slice(0, CHARACTER_REFERENCES);
  } else {
    const img = await getImage(ref.assetId);
    if (!img || img.pageId !== pageId || img.purpose === "reference") throw new StudioError("Image not found in this Page's Assets.", 404);
    ids = [img.id];
  }
  const images = (await loadRefs(ids)).map((r) => r.ref);
  if (!images.length) throw new StudioError("This character has no pictures yet. Add some in Assets, or upload a photo.", 409);
  return images;
}

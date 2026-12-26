/**
 * The lines added to an image prompt that tell the model what its reference images are. Kept free of imports so it
 * can be tested without a database.
 */
const SAME_HAIR = ", hair and build.";
const NEW_HAIR = (colour: boolean) => `${colour ? "" : ", hair colour"} and build. Do not copy the hairstyle${colour ? " or hair colour" : ""} in the reference photos: the hair comes from the description above.`;
const span = (from: number, to: number) => (from === to ? `Image ${from} shows` : `Images ${from}–${to} show`);

/** For one frame of the film itself, to be repainted as its poster: the scene stays, the look changes. */
export const FRAME_NOTE =
  "The reference image is a frame from this film. Repaint that scene as the film's poster. Keep the same people (face and features, skin tone, hair and build), the clothes they wear and the place they are in. " +
  "Make the light, colour, camera angle and framing cinematic instead of copying the frame as it is. Leave out any subtitles, captions, logos or watermarks in it.";

/**
 * Empty when no images go with the prompt. They are numbered, in the order sent, only when a clothes or background
 * photo is among them. `character`: how many show the character. `hair`: a hairstyle was picked, and whether it
 * changes the colour too.
 */
export function referenceNote(o: { character: number; clothes?: boolean; background?: boolean; name?: string; hair?: { colour: boolean } | null }) {
  const same = `Keep them identical: same face and features, skin tone, eye colour${o.hair ? NEW_HAIR(o.hair.colour) : SAME_HAIR}`;
  const described = "the clothes come from the description above, or suit it when none are named.";
  if (!o.clothes && !o.background) return o.character ? `The reference images show this exact person. ${same} Do not copy the reference photos' clothes, backgrounds or poses: ${described}` : "";
  const lines: string[] = [];
  let n = o.character;
  if (o.character) lines.push(`${span(1, n)} this exact person. ${same} Do not copy ${n === 1 ? "its" : "their"} clothes, backgrounds or poses${o.clothes ? "." : `: ${described}`}`);
  if (o.clothes) lines.push(`Image ${++n} shows the clothes: dress ${o.name ?? "the person"} in exactly this outfit. Copy only the clothes from it, not the person wearing them, their hair, the pose or the background.`);
  if (o.background) lines.push(`Image ${++n} shows the place: set the scene here, matching its light and details. Do not copy any people in it.`);
  return lines.join("\n");
}

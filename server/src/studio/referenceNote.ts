/**
 * The line added to an image prompt that tells the model what its reference images are. Kept free of imports so it
 * can be tested without a database.
 */

const SAME_PERSON =
  "The reference images show this exact person. Keep them identical: same face and features, skin tone, eye colour, hair and build. Do not copy the reference photos' clothes, backgrounds or poses: the clothes come from the scene described above, or suit it when none are named.";

const span = (from: number, to: number) => (from === to ? `Image ${from} shows` : `Images ${from}–${to} show`);

/** Tells the model which reference image is which, when clothes or a background go with the character's images. */
export function referenceNote(o: { character: number; clothes: boolean; background: boolean; name?: string }) {
  if (!o.clothes && !o.background) return o.character ? SAME_PERSON : "";
  const lines: string[] = [];
  let n = 0;
  if (o.character) {
    lines.push(
      `${span(1, o.character)} this exact person. Keep them identical: same face and features, skin tone, eye colour, hair and build. Do not copy ${o.character === 1 ? "its" : "their"} clothes, backgrounds or poses.${o.clothes ? "" : " The clothes come from the scene described above, or suit it when none are named."}`,
    );
    n = o.character;
  }
  if (o.clothes) lines.push(`Image ${++n} shows the clothes: dress ${o.name ?? "the person"} in exactly this outfit.`);
  if (o.background) lines.push(`Image ${++n} shows the place: set the scene here, matching its light and details.`);
  return lines.join("\n");
}

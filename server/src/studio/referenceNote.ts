/**
 * The line added to an image prompt that tells the model what its reference images are. Kept free of imports so it
 * can be tested without a database.
 */
const SAME_PERSON =
  "The reference images show this exact person. Keep them identical: same face and features, skin tone, eye colour, hair and build. Do not copy the reference photos' clothes, backgrounds or poses: the clothes come from the description above, or suit it when none are named.";

/** Empty when no images go with the prompt. */
export const referenceNote = (characterImages: number) => (characterImages ? SAME_PERSON : "");

/**
 * The line added to an image prompt that tells the model what its reference images are. Kept free of imports so it
 * can be tested without a database.
 */
const samePerson = (hair: string) =>
  `The reference images show this exact person. Keep them identical: same face and features, skin tone, eye colour${hair} Do not copy the reference photos' clothes, backgrounds or poses: the clothes come from the description above, or suit it when none are named.`;

const SAME_HAIR = ", hair and build.";
const NEW_HAIR = (colour: boolean) => `${colour ? "" : ", hair colour"} and build. Do not copy the hairstyle${colour ? " or hair colour" : ""} in the reference photos: the hair comes from the description above.`;

/** Empty when no images go with the prompt. `hair`: a hairstyle was picked, and whether it changes the colour too. */
export const referenceNote = (characterImages: number, hair?: { colour: boolean } | null) => (characterImages ? samePerson(hair ? NEW_HAIR(hair.colour) : SAME_HAIR) : "");

/**
 * Which image models can be given reference images. Kept free of imports so the model list and its tests can use it
 * without a database.
 */

/** Most of a character's reference images sent with one request: enough for a face, an angle and a full body. */
export const CHARACTER_REFERENCES = 4;
/** Most reference images in one request: the character's, plus a post's clothes and background photos. */
export const MAX_REFERENCES = CHARACTER_REFERENCES + 2;

/**
 * Image-only models that AI Gateway's /images/edits accepts source images for (Vercel AI Gateway docs, Dec 2026).
 * Chat models (Gemini / Nano Banana) take images in the message instead. Others are text-only here until tested.
 */
const EDIT_MODELS = new Set(["openai/gpt-image-2", "bfl/flux-kontext-pro", "google/gemini-3.1-flash-image", "spacexai/grok-imagine-image"]);

/** Whether a model can be given reference images. */
export const takesReferences = (gateway: string, api: "images" | "chat") => (api === "chat" ? gateway.startsWith("google/") : EDIT_MODELS.has(gateway));

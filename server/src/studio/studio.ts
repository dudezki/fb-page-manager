import { randomUUID } from "node:crypto";
import { sceneLines } from "./ownPresets.js";
import type { PhotoSetup } from "./setup.js";
import type { HairPick } from "./hairPrompt.js";
import { lookText, type OutfitPick } from "./wardrobe.js";
import { z } from "zod";
import { currentWorkspace, pageInWorkspace } from "../workspace.js";
import { AiError, getProvider, type RequestRef } from "../ai/providers.js";
import { leaksPersonaNotes } from "./captionCheck.js";
import { one, q } from "../db.js";
import { GraphError, graphGet, graphPost } from "../facebook/graph.js";
import { recordSpend } from "../spend/spend.js";
import { resolveImageModel } from "../facebook/imageModelList.js";
import { referenceNote } from "./referenceNote.js";
import { CHARACTER_REFERENCES, drawWith, ImageModelError, imageMime, takesReferences, type Aspect, type ReferenceImage } from "../facebook/imageModels.js";
import { getPage, getPageToken } from "../facebook/pages.js";
import { getPageSettings } from "../pageSettings.js";
import { identityBlock } from "../pageSettingsSchema.js";

/**
 * The AI persona studio: characters (fictional people) kept per Page, a reference set of images for each so
 * the same person appears in every picture, photo-post images drawn from a prompt (with the character's set
 * when the model takes references), AI captions in the character's voice, and posting the photo to the Page.
 * Images are drafts stored in Postgres; nothing reaches Facebook until the owner presses Post.
 */

export class StudioError extends Error {
  constructor(
    message: string,
    readonly status = 400,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}

export const LIMITS = {
  name: 60,
  look: 1500,
  voice: 800,
  brief: 600,
  prompt: 1500,
  notes: 600,
  caption: 5000,
  /** Images in a character's reference set. Only the first CHARACTER_REFERENCES go with each prompt. */
  set: 8,
} as const;
export const UPLOAD_MAX_BYTES = 3 * 1024 ** 2;

export const friendly = (e: unknown) => (e instanceof GraphError ? e.friendly : e instanceof Error ? e.message : String(e));
const stopped = (painting: boolean) => new StudioError(painting ? "Stopped · the model may still bill this image" : "Stopped · nothing saved", 499);

// ---- Characters -------------------------------------------------------------------------

export interface Character {
  id: string;
  pageId: string;
  name: string;
  look: string;
  voice: string;
  /** Reference set, in the order it was built. */
  setIds: string[];
  createdAt: string;
  updatedAt: string;
}

const CHAR_COLS = `c.id, c.page_id, c.name, c.look, c.voice, c.created_at, c.updated_at,
  coalesce((SELECT array_agg(i.id ORDER BY i.created_at) FROM ai_images i
            WHERE i.character_id = c.id AND i.in_set AND i.image IS NOT NULL), '{}') AS set_ids`;

const charRow = (r: Record<string, unknown>): Character => ({
  id: r.id as string,
  pageId: r.page_id as string,
  name: r.name as string,
  look: r.look as string,
  voice: r.voice as string,
  setIds: (r.set_ids as string[]) ?? [],
  createdAt: (r.created_at as Date).toISOString(),
  updatedAt: (r.updated_at as Date).toISOString(),
});

export async function listCharacters(pageId: string) {
  return (await q<Record<string, unknown>>(`SELECT ${CHAR_COLS} FROM characters c WHERE c.page_id = $1 ORDER BY c.created_at`, [pageId])).map(charRow);
}

export async function getCharacter(id: string) {
  const r = await one<Record<string, unknown>>(`SELECT ${CHAR_COLS} FROM characters c WHERE c.id = $1 AND ${pageInWorkspace("$2", "c.page_id")}`, [id, currentWorkspace()]);
  return r ? charRow(r) : null;
}

export const CharacterFields = z.object({
  name: z.string().trim().min(1).max(LIMITS.name),
  look: z.string().trim().max(LIMITS.look),
  voice: z.string().trim().max(LIMITS.voice),
});

export async function createCharacter(pageId: string, userId: string, f: z.infer<typeof CharacterFields>) {
  const count = await one<{ n: number }>("SELECT count(*)::int AS n FROM characters WHERE page_id = $1", [pageId]);
  if ((count?.n ?? 0) >= 50) throw new StudioError("This Page already has 50 characters. Delete one first.", 409);
  const id = randomUUID();
  await q("INSERT INTO characters (id, page_id, name, look, voice, created_by) VALUES ($1,$2,$3,$4,$5,$6)", [id, pageId, f.name, f.look, f.voice, userId]);
  return (await getCharacter(id))!;
}

export async function updateCharacter(id: string, f: Partial<z.infer<typeof CharacterFields>>) {
  const r = await q(
    `UPDATE characters SET name = coalesce($2, name), look = coalesce($3, look), voice = coalesce($4, voice), updated_at = now()
     WHERE id = $1 RETURNING id`,
    [id, f.name ?? null, f.look ?? null, f.voice ?? null],
  );
  if (!r.length) throw new StudioError("Character not found.", 404);
  return (await getCharacter(id))!;
}

/** Deletes the character and its own images. Post images made with it stay, no longer linked. */
export async function deleteCharacter(id: string) {
  await q("DELETE FROM ai_images WHERE character_id = $1 AND purpose = 'character'", [id]);
  const r = await q("DELETE FROM characters WHERE id = $1 RETURNING id", [id]);
  if (!r.length) throw new StudioError("Character not found.", 404);
}

const PersonaDraft = z.object({
  name: z.string().min(1).max(LIMITS.name),
  look: z.string().min(20).max(LIMITS.look),
  voice: z.string().min(10).max(LIMITS.voice),
});

const PERSONA_SYSTEM = `You design original, fictional AI influencer personas for a Facebook Page.
From the brief, write:
- "name": a first name, optionally with a last name, that is not the name of a real public figure.
- "look": a stable physical description an image model can repeat across many photos: apparent age (an adult, 21 or older), face shape, eyes, eyebrows, nose, lips, skin tone and texture, hair colour, length and style, build and height, any distinctive marks, and a signature style of dress. 80 to 150 words in plain sentences. No camera, pose or lighting words.
- "voice": how this persona writes captions: personality, tone, favourite topics, emoji and slang habits, and what they never say. 40 to 90 words.
Rules: invent a new person. Never describe, name or resemble a real person, celebrity or existing influencer. Adults only. Nothing sexual.
Reply with JSON: {"name": "...", "look": "...", "voice": "..."}.`;

/** Writes a persona (name, look, voice) from a short brief with the Page's AI provider. */
export async function draftPersona(pageId: string, brief: string, stop?: AbortSignal) {
  const provider = await getProvider("Character draft", await getPageSettings(pageId), pageId);
  try {
    const r = await provider.generateJson({ system: PERSONA_SYSTEM, prompt: `Brief: ${brief.trim()}`, schema: PersonaDraft, effort: "low", signal: stop });
    return { name: r.name.trim().slice(0, LIMITS.name), look: r.look.trim(), voice: r.voice.trim(), provider: provider.label };
  } catch (e) {
    if (stop?.aborted) throw stopped(false);
    throw e instanceof AiError ? e : new StudioError(`Couldn't draft the persona: ${friendly(e)}`, 502);
  }
}

// ---- Images ----------------------------------------------------------------------------

export interface AiImage {
  id: string;
  characterId: string | null;
  /** The photo post (draft) this image was made for. */
  postId: string | null;
  /** "reference": a clothes or background photo attached to a post. */
  purpose: "character" | "post" | "reference";
  source: "ai" | "upload";
  prompt: string;
  model: string | null;
  aspect: Aspect | null;
  refsUsed: number;
  tokensIn: number | null;
  tokensOut: number | null;
  costUsd: number | null;
  rating: number | null;
  inSet: boolean;
  /** The images that went with the prompt, in the order sent (character images first, then clothes, then background). */
  refIds: string[];
  createdAt: string;
}

const IMG_COLS = "id, page_id, character_id, post_id, purpose, source, prompt, model, aspect, refs_used, tokens_in, tokens_out, cost_usd, rating, in_set, ref_ids, created_at";
const imgRow = (r: Record<string, unknown>): AiImage => ({
  id: r.id as string,
  characterId: (r.character_id as string | null) ?? null,
  postId: (r.post_id as string | null) ?? null,
  purpose: r.purpose as AiImage["purpose"],
  source: r.source as AiImage["source"],
  prompt: r.prompt as string,
  model: (r.model as string | null) ?? null,
  aspect: (r.aspect as Aspect | null) ?? null,
  refsUsed: Number(r.refs_used ?? 0),
  tokensIn: (r.tokens_in as number | null) ?? null,
  tokensOut: (r.tokens_out as number | null) ?? null,
  costUsd: r.cost_usd == null ? null : Number(r.cost_usd),
  rating: (r.rating as number | null) ?? null,
  inSet: Boolean(r.in_set),
  refIds: (r.ref_ids as string[] | null) ?? [],
  createdAt: (r.created_at as Date).toISOString(),
});

export async function getImage(id: string) {
  const r = await one<Record<string, unknown>>(`SELECT ${IMG_COLS} FROM ai_images WHERE id = $1 AND image IS NOT NULL AND ${pageInWorkspace("$2")}`, [id, currentWorkspace()]);
  return r ? { ...imgRow(r), pageId: r.page_id as string } : null;
}

export async function imageBytes(id: string): Promise<Buffer | null> {
  return (await one<{ image: Buffer | null }>(`SELECT image FROM ai_images WHERE id = $1 AND ${pageInWorkspace("$2")}`, [id, currentWorkspace()]))?.image ?? null;
}

export async function listCharacterImages(characterId: string) {
  const rows = await q<Record<string, unknown>>(
    `SELECT ${IMG_COLS} FROM ai_images WHERE character_id = $1 AND purpose = 'character' AND image IS NOT NULL ORDER BY created_at DESC LIMIT 200`,
    [characterId],
  );
  return rows.map(imgRow);
}

/** Images made for one photo post, newest first. */
export async function listImagesForPost(postId: string) {
  const rows = await q<Record<string, unknown>>(
    `SELECT ${IMG_COLS} FROM ai_images WHERE post_id = $1 AND purpose = 'post' AND image IS NOT NULL ORDER BY created_at DESC LIMIT 60`,
    [postId],
  );
  return rows.map(imgRow);
}

async function setSize(characterId: string) {
  return (await one<{ n: number }>("SELECT count(*)::int AS n FROM ai_images WHERE character_id = $1 AND in_set AND image IS NOT NULL", [characterId]))?.n ?? 0;
}

/** Adds an image to its character's reference set, or takes it out. */
export async function setInSet(id: string, inSet: boolean) {
  const img = await getImage(id);
  if (!img || img.purpose !== "character" || !img.characterId) throw new StudioError("Image not found.", 404);
  if (inSet && !img.inSet && (await setSize(img.characterId)) >= LIMITS.set) {
    throw new StudioError(`A reference set holds up to ${LIMITS.set} images. Take one out first.`, 409);
  }
  const r = await one<Record<string, unknown>>(`UPDATE ai_images SET in_set = $2 WHERE id = $1 RETURNING ${IMG_COLS}`, [id, inSet]);
  return imgRow(r!);
}

export async function rateImage(id: string, rating: number | null) {
  const r = await one<Record<string, unknown>>(`UPDATE ai_images SET rating = $2 WHERE id = $1 AND image IS NOT NULL RETURNING ${IMG_COLS}`, [id, rating]);
  if (!r) throw new StudioError("Image not found.", 404);
  return imgRow(r);
}

/** Drops the image bytes but keeps the row, so its rating still counts toward the model's average. */
export async function deleteImage(id: string) {
  if (await one("SELECT 1 FROM photo_posts WHERE status = 'scheduled' AND $1::uuid = ANY(image_ids) LIMIT 1", [id]))
    throw new StudioError("This image is in a scheduled post. Cancel its schedule first.", 409);
  const r = await q("UPDATE ai_images SET image = NULL, in_set = false WHERE id = $1 AND image IS NOT NULL RETURNING id", [id]);
  if (!r.length) throw new StudioError("Image not found.", 404);
  // A deleted image leaves any draft's photo list (the next one becomes the cover).
  await q(
    `UPDATE photo_posts SET image_ids = array_remove(image_ids, $1::uuid), image_id = (array_remove(image_ids, $1::uuid))[1], updated_at = now()
     WHERE status = 'draft' AND $1::uuid = ANY(image_ids)`,
    [id],
  );
}

export const isJpeg = (b: Buffer) => b.length > 4 && b[0] === 0xff && b[1] === 0xd8 && b[b.length - 2] === 0xff && b[b.length - 1] === 0xd9;

/** Stores an image the owner uploaded (resized to JPEG in the browser). Character uploads go straight into the set. */
export async function uploadImage(o: { pageId: string; userId: string; purpose: AiImage["purpose"]; characterId: string | null; jpeg: Buffer; postId?: string | null }) {
  if (!isJpeg(o.jpeg) || o.jpeg.length > UPLOAD_MAX_BYTES) throw new StudioError("The image is not a valid JPEG under 3 MB.");
  const inSet = o.purpose === "character";
  if (inSet && o.characterId && (await setSize(o.characterId)) >= LIMITS.set) {
    throw new StudioError(`A reference set holds up to ${LIMITS.set} images. Take one out first.`, 409);
  }
  const r = await one<Record<string, unknown>>(
    `INSERT INTO ai_images (id, page_id, character_id, purpose, source, image, in_set, created_by, post_id)
     VALUES ($1,$2,$3,$4,'upload',$5,$6,$7,$8) RETURNING ${IMG_COLS}`,
    [randomUUID(), o.pageId, o.characterId, o.purpose, o.jpeg, inSet, o.userId, o.postId ?? null],
  );
  return imgRow(r!);
}

/** Adds a finished photo to a draft as it is, for a file that didn't come through the browser. JPEG or PNG, up to what Facebook takes. */
export async function addPostPhoto(o: { pageId: string; userId: string; postId: string; bytes: Buffer }) {
  const mime = imageMime(o.bytes);
  if ((mime !== "image/jpeg" && mime !== "image/png") || o.bytes.length > 10 * 1024 ** 2) throw new StudioError("Facebook takes JPEG or PNG photos up to 10 MB.", 415);
  const r = await one<Record<string, unknown>>(
    `INSERT INTO ai_images (id, page_id, purpose, source, image, in_set, created_by, post_id) VALUES ($1, $2, 'post', 'upload', $3, false, $4, $5) RETURNING ${IMG_COLS}`,
    [randomUUID(), o.pageId, o.bytes, o.userId, o.postId],
  );
  return imgRow(r!);
}

/** A post's clothes and background photos, sent after the character's images. */
export interface PostReferences {
  clothesId: string | null;
  backgroundId: string | null;
}

/** Loads images by id, in that order, skipping any whose bytes are gone. */
export async function loadRefs(ids: string[]): Promise<{ id: string; ref: ReferenceImage }[]> {
  if (!ids.length) return [];
  const rows = await q<{ id: string; image: Buffer }>("SELECT id, image FROM ai_images WHERE id = ANY($1::uuid[]) AND image IS NOT NULL", [ids]);
  return ids.flatMap((id) => {
    const bytes = rows.find((r) => r.id === id)?.image;
    return bytes ? [{ id, ref: { bytes, mime: imageMime(bytes) ?? "image/jpeg" } }] : [];
  });
}

async function draw(o: {
  pageId: string;
  userId: string;
  purpose: "character" | "post";
  character: Character | null;
  modelId: string;
  aspect: Aspect;
  prompt: string;
  /** A picked hairstyle, which the reference photos must not override. */
  hair?: { colour: boolean } | null;
  postId?: string | null;
  extra?: PostReferences;
  /** What was picked, kept with the photo so it can be used again. */
  setup?: PhotoSetup;
}, stop?: AbortSignal): Promise<AiImage> {
  const model = await resolveImageModel(o.modelId);
  let sent: { id: string; ref: ReferenceImage }[] = [];
  let note = "";
  let setup = o.setup ? { ...o.setup, clothesId: null as string | null, backgroundId: null as string | null } : null;
  if (takesReferences(model.saved.gateway, model.saved.api)) {
    const [person, clothes, background] = await Promise.all([
      loadRefs(o.character?.setIds.slice(0, CHARACTER_REFERENCES) ?? []),
      loadRefs(o.extra?.clothesId ? [o.extra.clothesId] : []),
      loadRefs(o.extra?.backgroundId ? [o.extra.backgroundId] : []),
    ]);
    sent = [...person, ...clothes, ...background];
    if (setup) setup = { ...setup, clothesId: clothes[0]?.id ?? null, backgroundId: background[0]?.id ?? null };
    note = referenceNote({ character: person.length, clothes: clothes.length > 0, background: background.length > 0, name: o.character?.name, hair: o.hair });
  }
  const refs = sent.map((s) => s.ref);
  const prompt = note ? `${o.prompt}\n\n${note}` : o.prompt;
  if (stop?.aborted) throw stopped(false);
  let drawn;
  try {
    drawn = await drawWith({ gateway: model.saved.gateway, api: model.saved.api, ...model.price }, prompt, o.aspect, model.label, stop, refs, o.pageId);
  } catch (e) {
    if (stop?.aborted) throw stopped(true);
    if (e instanceof ImageModelError) throw new StudioError(e.message, e.status);
    throw e;
  }
  // Paid for even if the person pressed Stop meanwhile.
  await recordSpend({ feature: "photo", what: o.purpose === "character" ? "Character photo" : "Photo", model: o.modelId, pageId: o.pageId, tokensIn: drawn.tokensIn, tokensOut: drawn.tokensOut, costUsd: drawn.costUsd });
  if (stop?.aborted) throw stopped(true);
  const r = await one<Record<string, unknown>>(
    `INSERT INTO ai_images (id, page_id, character_id, purpose, source, image, prompt, model, aspect, refs_used, tokens_in, tokens_out, cost_usd, created_by, post_id, ref_ids, setup)
     VALUES ($1,$2,$3,$4,'ai',$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) RETURNING ${IMG_COLS}`,
    [randomUUID(), o.pageId, o.character?.id ?? null, o.purpose, drawn.image, prompt, o.modelId, o.aspect, refs.length, drawn.tokensIn, drawn.tokensOut, drawn.costUsd, o.userId, o.postId ?? null, sent.map((s) => s.id), setup],
  );
  return imgRow(r!);
}

export const SHOTS = {
  portrait: "Head-and-shoulders portrait facing the camera, relaxed neutral expression, plain light-grey background, soft even light.",
  three_quarter: "Three-quarter view of the face and shoulders, plain light-grey background, soft even light.",
  profile: "Side profile of the head and shoulders, plain light-grey background, soft even light.",
  full_body: "Full-body photo standing, head to toe in frame, plain light-grey studio background, even light.",
  candid: "Candid lifestyle photo in a real-world setting, natural light, as if taken by a friend.",
} as const;
export type Shot = keyof typeof SHOTS;

const REAL = "Photorealistic, natural skin texture and realistic proportions, sharp focus. No text, captions, logos or watermarks.";

/** One image of the character for building its reference set. */
export async function generateCharacterImage(c: Character, userId: string, o: { shot: Shot; modelId: string; aspect: Aspect; notes?: string }, stop?: AbortSignal) {
  if (!c.look.trim()) throw new StudioError("Describe how the character looks first.");
  const notes = (o.notes ?? "").replace(/\s+/g, " ").trim().slice(0, LIMITS.notes);
  const prompt = [
    `Photograph of ${c.name}, a fictional adult (not a real person).`,
    `Appearance: ${c.look.trim()}`,
    `Shot: ${SHOTS[o.shot]}`,
    notes ? `Direction: ${notes}` : "",
    REAL,
  ]
    .filter(Boolean)
    .join("\n");
  return draw({ pageId: c.pageId, userId, purpose: "character", character: c, modelId: o.modelId, aspect: o.aspect, prompt }, stop);
}

export const STYLES = {
  phone: "Candid smartphone photo, like an influencer's Instagram post: natural light, real-world setting, true-to-life colour, slight everyday imperfections.",
  editorial: "Polished editorial photo: professional lighting, magazine-quality composition and colour grading.",
  as_written: "",
} as const;
export type Style = keyof typeof STYLES;

/**
 * The person's own words from a stored post-photo prompt: its Scene line, without the appearance, presets, style and
 * reference note around it. Empty when they wrote nothing (a preset-only photo, a character image).
 */
export function sceneOf(prompt: string) {
  const start = /(?:^|\n)Scene: /.exec(prompt);
  if (!start) return "";
  const rest = prompt.slice(start.index + start[0].length);
  const ends = [REAL, ...Object.values(STYLES).filter(Boolean)].map((line) => rest.indexOf(`\n${line}`)).filter((i) => i >= 0);
  return rest.slice(0, ends.length ? Math.min(...ends) : undefined).trim().slice(0, LIMITS.prompt);
}

/** A photo for a post: the person's own scene, with the character (and its reference set) when one is chosen. */
export async function generatePostImage(
  pageId: string,
  userId: string,
  o: { character: Character | null; prompt: string; style: Style; modelId: string; aspect: Aspect; postId: string | null; extra?: PostReferences; shot?: string | null; mood?: string | null; place?: string | null; environment?: string | null } & OutfitPick & HairPick,
  stop?: AbortSignal,
) {
  const c = o.character;
  // A clothes photo and an outfit do the same job, as do a background photo and a place; the photo wins if both are sent.
  const { outfit, hair } = await lookText(o.extra?.clothesId ? { ...o, outfit: null, outfitColour: null, outfitCustom: null, outfitOccasion: null } : o, !!c);
  const own = { clothes: !!o.extra?.clothesId, background: !!o.extra?.backgroundId };
  const scene = await sceneLines(own.background ? { ...o, place: null } : o);
  const setup: PhotoSetup = {
    prompt: o.prompt.trim(),
    style: o.style,
    shot: o.shot ?? null,
    mood: o.mood ?? null,
    outfit: own.clothes ? null : (o.outfit ?? null),
    outfitColour: own.clothes ? null : (o.outfitColour ?? null),
    outfitCustom: own.clothes ? null : (o.outfitCustom ?? null),
    outfitOccasion: own.clothes ? null : (o.outfitOccasion ?? null),
    hair: o.hair ?? null,
    hairColour: o.hairColour ?? null,
    hairBangs: o.hairBangs ?? null,
    place: own.background ? null : (o.place ?? null),
    environment: own.background ? null : (o.environment ?? null),
    clothesId: null,
    backgroundId: null,
  };
  const prompt = [
    c ? `Photograph of ${c.name}, a fictional adult (not a real person).` : "",
    c?.look.trim() ? `Appearance: ${c.look.trim()}` : "",
    scene.shot ? `Shot: ${scene.shot}` : "",
    scene.mood ? `Mood: ${scene.mood}` : "",
    outfit ? `Outfit: ${outfit.line}` : "",
    outfit?.keep ?? "",
    hair ? `Hair: ${hair.line}` : "",
    hair?.keep ?? "",
    scene.place ? `Place: ${scene.place}` : "",
    o.prompt.trim() ? `Scene: ${o.prompt.trim()}` : "",
    STYLES[o.style],
    REAL,
  ]
    .filter(Boolean)
    .join("\n");
  return draw({ pageId, userId, purpose: "post", character: c, modelId: o.modelId, aspect: o.aspect, prompt, hair, postId: o.postId, extra: o.extra, setup }, stop);
}

// ---- Captions --------------------------------------------------------------------------

const PhotoCaption = z.object({
  caption: z.string().describe("The caption without hashtags. Short paragraphs separated by a blank line."),
  hashtags: z.array(z.string()).describe("3 to 6 hashtags, each starting with #, no spaces."),
});

/** How every photo caption is written, one by one or for a whole week (plan/weekPlan.ts). */
export const CAPTION_RULES = `- When a persona is given, write as them, in first person, as if they posted the photo themselves. Otherwise write in the Page's voice.
- The <voice> notes describe HOW the persona writes (tone, emoji habits, slang). Apply them silently. Never copy, quote, summarise or mention them, and never name the techniques ("emojis like", "slang", "italic", "keep it light").
- Write only about the moment in the photo. Don't introduce the persona or describe who they are ("Hi, I'm…", "a twenty-something who…").
- Plain text only: no markdown, no bullet points, no headings, no @mentions or placeholders such as @topfan.
- Open with a line that makes people stop scrolling; it shows before "See more".
- Keep it natural and short: 1 to 3 short paragraphs, under 600 characters unless told otherwise.
- End with an easy, genuine question or invitation to comment. No engagement bait ("like if", "share if", "tag 3 friends").
- Never state or imply the persona is a real human. Make no claims about real people, brands, places or events beyond what the operator gives.
- 3 to 6 relevant hashtags, separate from the caption, each starting with #.`;
const CAPTION_SYSTEM = `You write Facebook captions for photo posts on a Page run by an AI influencer persona.
${CAPTION_RULES}
Reply with JSON: {"caption": "...", "hashtags": ["#..."]}.`;

export type CaptionRefinement = "shorter" | "stronger_hook" | "warmer" | "in_voice" | "fix_spelling" | "custom";
const REFINE: Record<Exclude<CaptionRefinement, "custom">, string> = {
  shorter: "Rewrite the current caption about 40% shorter. Keep the hook and the question.",
  stronger_hook: "Rewrite the current caption with a stronger first line: more curiosity or warmth, still honest. Keep the rest close.",
  warmer: "Rewrite the current caption warmer and friendlier. Keep its meaning and length.",
  in_voice: "Rewrite the current caption so it sounds more like the persona or the Page's own voice. Keep its meaning.",
  fix_spelling: "Fix spelling, grammar and punctuation in the current caption only. Change nothing else, including its words and tone.",
};
/** A text post (concept 77) has no photo: the rules that talk about one are swapped for these. */
const TEXT_POST_NOTE = `This post is a text-only status update: there is NO photo. Never mention or describe a photo, picture or image.
Write it as a short update from the persona (or the Page) about the topic the operator gives; when none is given, a light, everyday update that invites comments.`;

export function normalizeHashtags(tags: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of tags) {
    const body = raw.replace(/^#+/, "").replace(/[^\p{L}\p{N}_]/gu, "");
    if (!body || seen.has(body.toLowerCase())) continue;
    seen.add(body.toLowerCase());
    out.push(`#${body}`);
  }
  return out.slice(0, 8);
}

export interface CaptionInput {
  character: Character | null;
  scene: string;
  notes?: string;
  refinement?: CaptionRefinement;
  current?: string;
  /** A text post: no photo (concept 77). */
  textOnly?: boolean;
}

/** The exact instructions a caption is written from: used to write it, and shown by "Show prompt". */
export async function captionPrompt(pageId: string, o: CaptionInput) {
  const [page, settings] = await Promise.all([getPage(pageId), getPageSettings(pageId)]);
  const identity = settings ? identityBlock(page?.name ?? "", settings) : "";
  const c = o.character;
  const custom = o.refinement === "custom";
  const lines = [
    page ? `Facebook Page: ${page.name}` : "",
    page?.captionRules.length ? `Page-specific rules:\n- ${page.captionRules.join("\n- ")}` : "",
    c ? `Persona: ${c.name}${c.voice.trim() ? `\n<voice>\n${c.voice.trim()}\n</voice>` : ""}` : "",
    "",
    ...(o.textOnly
      ? [TEXT_POST_NOTE]
      : ["The photo shows:", o.scene.trim() || "(not described; keep the caption about the moment and the persona)"]),
    o.notes?.trim() && !custom ? `\nOperator's instructions (follow these): ${o.notes.trim()}` : "",
  ];
  if (o.refinement && o.current?.trim()) {
    const change = custom ? `Rewrite the current caption as the operator asks: ${o.notes?.trim() || "improve it"}. Keep anything they didn't ask to change.` : REFINE[o.refinement as Exclude<CaptionRefinement, "custom">];
    lines.push("", "Current caption:", o.current.trim(), "", change);
  } else lines.push("", o.textOnly ? "Write the post and hashtags." : "Write the caption and hashtags.");
  const base = o.textOnly ? CAPTION_SYSTEM.replace("for photo posts", "for posts") : CAPTION_SYSTEM;
  return { system: identity ? `${base}\n\n${identity}` : base, prompt: lines.filter((l) => l !== "").join("\n"), settings };
}

export async function writePhotoCaption(pageId: string, o: CaptionInput, stop?: AbortSignal) {
  const { system, prompt, settings } = await captionPrompt(pageId, o);
  const provider = await getProvider("Photo caption", settings, pageId);
  const c = o.character;
  const notes = c ? [c.voice, c.look] : [];
  let request: RequestRef | null = null;
  const onRequest = (ref: RequestRef | null) => (request = ref);
  try {
    let r = await provider.generateJson({ system, prompt, schema: PhotoCaption, effort: "low", signal: stop, onRequest });
    // Smaller models sometimes paste the persona notes into the caption; ask once more, plainly.
    if (leaksPersonaNotes(r.caption, notes)) {
      r = await provider.generateJson({
        system,
        prompt: `${prompt}\n\nYour last caption copied the persona's notes or used formatting:\n${r.caption}\n\nWrite it again${o.textOnly ? "" : " about the photo only"}, in plain text, following the voice without mentioning it.`,
        schema: PhotoCaption,
        effort: "low",
        signal: stop,
        onRequest,
      });
    }
    return { caption: r.caption.trim().slice(0, LIMITS.caption), hashtags: normalizeHashtags(r.hashtags), provider: provider.label, request: request as RequestRef | null };
  } catch (e) {
    if (stop?.aborted) throw stopped(false);
    throw e instanceof AiError ? e : new StudioError(`Couldn't write the caption: ${friendly(e)}`, 502);
  }
}

// ---- Posting ---------------------------------------------------------------------------

/** Joins caption and hashtags the way the post shows them. */
export const postMessage = (caption: string, hashtags: string[]) => [caption.trim(), normalizeHashtags(hashtags).join(" ")].filter(Boolean).join("\n\n");

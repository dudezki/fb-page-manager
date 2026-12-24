import { q } from "../db.js";
import { imageModelsForPicker } from "../facebook/imageModelList.js";
import type { Aspect } from "../facebook/imageModels.js";
import { HAIR_BANGS, HAIR_COLOURS } from "./hairPrompt.js";
import { ENVIRONMENTS, MOOD_PRESETS, OUTFIT_COLOURS, PLACE_PRESETS, SHOT_PRESETS } from "./presets.js";
import { type AiImage, getCharacter, sceneOf, type Style, STYLES } from "./studio.js";
import { readWardrobe, savedLine } from "./wardrobe.js";
import type { CustomOutfit } from "./wardrobePrompt.js";

/** What was picked for a photo (Figma 80), kept with it so it can be used again. The model and size are the photo's own columns. */
export interface PhotoSetup {
  prompt: string;
  style: Style;
  shot: string | null;
  mood: string | null;
  outfit: string | null;
  outfitColour: string | null;
  outfitCustom: CustomOutfit | null;
  outfitOccasion: string | null;
  hair: string | null;
  hairColour: string | null;
  hairBangs: string | null;
  place: string | null;
  environment: string | null;
  clothesId: string | null;
  backgroundId: string | null;
}
export type Lost = "character" | "model" | "shot" | "mood" | "outfit" | "hair" | "place" | "clothes" | "background";
export interface ReusedSetup {
  setup: PhotoSetup & { characterId: string | null; model: string | null; aspect: Aspect | null };
  /** What was in the photo's setup but can't come back. */
  lost: Lost[];
}

interface Words {
  id: string;
  line: string;
}
export interface SetupCatalog {
  outfits: Words[];
  hair: Words[];
  occasions: { id: string; words: string }[];
}

/** The longest entry `line` starts with, so "A dress" never wins over "A dress with a belt". */
const startsWith = (line: string, list: Words[]) => list.filter((x) => x.line && line.startsWith(x.line.trim())).sort((a, b) => b.line.length - a.line.length)[0]?.id ?? null;
const saying = <T extends { id: string }>(line: string, list: T[], said: (x: T) => string) => list.find((x) => line.includes(said(x)))?.id ?? null;

/**
 * Reads a setup back from the prompt of a photo made before setups were kept. Only what matches a preset exactly comes
 * back; the rest is named in `lost`. `refIds`: the images sent with the prompt, which its note numbers.
 */
export function setupFromPrompt(prompt: string, refIds: string[], cat: SetupCatalog): { setup: PhotoSetup; lost: Lost[] } {
  const scene = /(?:^|\n)Scene: /.exec(prompt);
  const head = scene ? prompt.slice(0, scene.index) : prompt;
  // The last one: a character's written look comes first and may say anything.
  const labelled = (label: string) => [...head.matchAll(new RegExp(`^${label}: (.*)$`, "gm"))].at(-1)?.[1]?.trim() ?? null;
  const lost: Lost[] = [];
  const found = (what: Lost, line: string | null, id: string | null) => {
    if (line && !id) lost.push(what);
    return id;
  };
  const [shotIs, moodIs, outfitIs, hairIs, placeIs] = ["Shot", "Mood", "Outfit", "Hair", "Place"].map(labelled) as (string | null)[];
  const exact = (line: string | null | undefined, list: Words[]) => list.find((p) => p.line === line)?.id ?? null;
  const outfit = found("outfit", outfitIs!, outfitIs ? startsWith(outfitIs, cat.outfits) : null);
  const hair = found("hair", hairIs!, hairIs ? startsWith(hairIs, cat.hair) : null);
  const place = found("place", placeIs!, placeIs ? startsWith(placeIs, PLACE_PRESETS) : null);
  const sent = (what: string) => {
    const n = new RegExp(`^Image (\\d+) shows the ${what}: `, "m").exec(prompt)?.[1];
    return n ? (refIds[Number(n) - 1] ?? null) : null;
  };
  const style = (Object.keys(STYLES) as Style[]).find((s) => STYLES[s] && prompt.includes(`\n${STYLES[s]}`)) ?? "as_written";
  return {
    setup: {
      prompt: sceneOf(prompt),
      style,
      shot: found("shot", shotIs!, exact(shotIs, SHOT_PRESETS)),
      mood: found("mood", moodIs!, exact(moodIs, MOOD_PRESETS)),
      outfit,
      outfitColour: outfit && saying(outfitIs!, OUTFIT_COLOURS, (c) => `Main colour: ${c.label.toLowerCase()},`),
      outfitCustom: null,
      outfitOccasion: outfit && saying(outfitIs!, cat.occasions, (o) => `Styled for ${o.words}.`),
      hair,
      hairColour: hair && saying(hairIs!, HAIR_COLOURS, (c) => `Hair colour: ${c.words},`),
      hairBangs: hair && saying(hairIs!, HAIR_BANGS, (b) => `Bangs: ${b.words},`),
      place,
      environment: place && saying(placeIs!, ENVIRONMENTS, (e) => `Time and weather: ${e.words} (`),
      clothesId: sent("clothes"),
      backgroundId: sent("place"),
    },
    lost,
  };
}

async function catalogNow(): Promise<SetupCatalog> {
  const { outfits, hair, attributes } = await readWardrobe();
  const saved = await Promise.all(outfits.map(async (o) => ({ id: o.id, line: o.custom ? await savedLine(o.custom) : (o.prompt ?? "") })));
  return { outfits: saved, hair: hair.map((h) => ({ id: h.id, line: h.prompt })), occasions: attributes.filter((a) => a.kind === "occasion") };
}

/** A photo's setup, ready for the form: what no longer exists is taken out and named. */
export async function reuseSetup(img: AiImage & { pageId: string }, stored: PhotoSetup | null): Promise<ReusedSetup> {
  const read = stored ? { setup: { ...stored }, lost: [] as Lost[] } : setupFromPrompt(img.prompt, img.refIds, await catalogNow());
  const { setup, lost } = read;
  const refs = [setup.clothesId, setup.backgroundId].filter((x) => x !== null);
  const kept = new Set(
    refs.length ? (await q<{ id: string }>("SELECT id FROM ai_images WHERE id = ANY($1::uuid[]) AND page_id = $2 AND purpose = 'reference' AND image IS NOT NULL", [refs, img.pageId])).map((r) => r.id) : [],
  );
  // Known to have been sent, whether or not its id could be read back.
  if (setup.clothesId && !kept.has(setup.clothesId)) (setup.clothesId = null), lost.push("clothes");
  if (setup.backgroundId && !kept.has(setup.backgroundId)) (setup.backgroundId = null), lost.push("background");
  const character = img.characterId ? await getCharacter(img.characterId) : null;
  if (!character && /^Photograph of .+, a fictional adult/.test(img.prompt)) lost.unshift("character");
  const { models } = await imageModelsForPicker();
  const model = models.some((m) => m.id === img.model) ? img.model : null;
  if (img.model && !model) lost.push("model");
  return { setup: { ...setup, characterId: character?.id ?? null, model, aspect: img.aspect }, lost };
}

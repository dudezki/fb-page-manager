import { z } from "zod";

/**
 * Turns a picked hairstyle into its lines of an image prompt. No database here, so it can be tested alone; wardrobe.ts
 * loads the style. The web app shows this text as its preview but never writes it.
 */
export const HAIR_COLOURS = [
  { id: "black", label: "Black", hex: "#17161a", words: "natural black" },
  { id: "dark-brown", label: "Dark brown", hex: "#3b2620", words: "dark brown" },
  { id: "chestnut", label: "Chestnut", hex: "#6b3a26", words: "chestnut brown" },
  { id: "caramel", label: "Caramel", hex: "#a9713f", words: "caramel brown" },
  { id: "honey-blonde", label: "Honey blonde", hex: "#d3a765", words: "honey blonde" },
  { id: "platinum", label: "Platinum", hex: "#e9dfca", words: "platinum blonde" },
  { id: "copper", label: "Copper", hex: "#b4532a", words: "copper red" },
  { id: "burgundy", label: "Burgundy", hex: "#6a1f33", words: "deep burgundy" },
  { id: "rose-pink", label: "Rose pink", hex: "#d98fa3", words: "soft rose pink" },
  { id: "ash-grey", label: "Ash grey", hex: "#94969b", words: "cool ash grey" },
];
export const HAIR_BANGS = [
  { id: "none", label: "No bangs", words: "none, the forehead is clear" },
  { id: "curtain", label: "Curtain bangs", words: "curtain bangs parted in the middle" },
  { id: "wispy", label: "Wispy bangs", words: "light, wispy bangs" },
  { id: "full", label: "Full bangs", words: "a full, straight fringe above the eyes" },
  { id: "side-swept", label: "Side-swept bangs", words: "bangs swept to one side" },
];

/** A hairstyle as the generate routes and the preview take it. None means the person keeps their own hair. */
export const HairPickFields = {
  hair: z.string().min(1).max(80).nullable().optional(),
  hairColour: z.enum(HAIR_COLOURS.map((c) => c.id) as [string, ...string[]]).nullable().optional(),
  hairBangs: z.enum(HAIR_BANGS.map((b) => b.id) as [string, ...string[]]).nullable().optional(),
};
export interface HairPick {
  hair?: string | null;
  hairColour?: string | null;
  hairBangs?: string | null;
}

/** What a picked hairstyle adds. `colour`: whether it also changes the hair colour. */
export interface HairText {
  line: string;
  /** For a character: this hair wins over the one in their written look and reference photos. */
  keep: string | null;
  colour: boolean;
}

/** A colour or bangs the style doesn't take are left out, so editing a style never breaks an older draft. */
export function hairText(style: { prompt: string; canChange: string[] }, pick: HairPick, hasCharacter: boolean): HairText {
  const colour = style.canChange.includes("colour") ? HAIR_COLOURS.find((c) => c.id === pick.hairColour) : undefined;
  const bangs = style.canChange.includes("bangs") ? HAIR_BANGS.find((b) => b.id === pick.hairBangs) : undefined;
  return {
    line: [style.prompt.trim(), colour ? `Hair colour: ${colour.words}, replacing any other hair colour named.` : "", bangs ? `Bangs: ${bangs.words}, replacing any bangs named here.` : ""].filter(Boolean).join(" "),
    keep: hasCharacter ? `This hairstyle replaces any hair described above or shown in the reference photos. Keep the same face, skin tone${colour ? " and build" : ", build and hair colour"}.` : null,
    colour: !!colour,
  };
}

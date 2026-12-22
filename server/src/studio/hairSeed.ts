import { slug } from "./wardrobeSeed.js";

/**
 * The 35 hairstyles the catalog starts with. Used once, by migrations/hair.ts; afterwards they are edited in
 * Settings → Wardrobe → Hair. Two tags carry rules: "high" (a hat would cover it) and "clip" (it already has a claw
 * clip). Styles without "bangs" in what can change set the front of the hair themselves.
 */
export const HAIR_GROUPS = ["Down", "Short and medium", "Ponytails", "Half-up", "Buns and updos", "Braids"] as const;
export type HairGroup = (typeof HAIR_GROUPS)[number];
export const HAIR_CHANGES = ["colour", "bangs"] as const;
export type HairChange = (typeof HAIR_CHANGES)[number];

const h = (group_name: HairGroup, name: string, prompt: string, tags: string, can_change: HairChange[] = ["colour", "bangs"]) => {
  const id = slug(name);
  return { id, name, group_name, prompt, tags: tags.split(", "), can_change, sample: `/presets/hair/${id}.jpg` };
};

export const SEED_HAIR = [
  // Down
  h("Down", "Long Waves", "Waist-length hair worn loose in soft S-shaped waves, centre part, long curtain bangs.", "long, wavy, romantic, everyday"),
  h("Down", "Sleek Straight", "Waist-length hair, pin-straight and glossy, sharp centre part, one side tucked behind the ear, no bangs.", "long, straight, sleek, office"),
  h("Down", "Beach Waves", "Chest-length hair in loose, undone waves with light texture, slightly off-centre part.", "medium, wavy, beach, casual"),
  h("Down", "Big Blowout", "Long hair in a bouncy salon blowout, lifted roots, rounded layers, ends flipped outward.", "long, volume, glam, party"),
  h("Down", "Defined Curls", "Long hair in full, springy ringlet curls with plenty of volume from root to tip.", "long, curly, volume"),
  h("Down", "Hollywood Waves", "Chest-length hair in smooth, sculpted vintage waves with a deep side part, no bangs.", "medium, wavy, vintage, glam, evening"),
  h("Down", "Side-Swept Waves", "Long wavy hair swept over one shoulder, the other side smoothed back behind the ear.", "long, wavy, romantic, evening"),
  h("Down", "Butterfly Layers", "Long layered hair, short chin-length layers flicking away from the face over longer lengths.", "long, layered, volume, everyday"),
  h("Down", "Hime Cut", "Long, straight hair with a blunt full fringe and straight cheek-length side locks.", "long, straight, fringe, k-pop", ["colour"]),
  h("Down", "Wet Look", "Long hair slicked straight back from the forehead with a glossy wet finish, no bangs.", "long, slicked back, wet, editorial, evening", ["colour"]),
  // Short and medium
  h("Short and medium", "Long Bob", "Collarbone-length straight hair, centre part, ends turned softly inward.", "medium, straight, office, everyday"),
  h("Short and medium", "Sleek Bob", "Chin-length blunt bob, straight and glossy, centre part, no bangs.", "short, straight, sleek, office"),
  h("Short and medium", "Wavy Bob", "Jaw-to-chin-length bob with loose, tousled waves and a side part.", "short, wavy, casual"),
  h("Short and medium", "Pixie Cut", "Short cropped pixie cut, soft longer top swept to one side, neat sides, ears showing.", "short, cropped, edgy", ["colour"]),
  h("Short and medium", "Wolf Cut", "Shoulder-length shaggy wolf cut, choppy layers, volume at the crown, wispy fringe.", "medium, layered, edgy, street"),
  // Ponytails
  h("Ponytails", "High Ponytail", "Long hair in a smooth high ponytail at the crown, a strand wrapped around the base, lengths falling over one shoulder.", "long, high, sporty, gym"),
  h("Ponytails", "Sleek Low Ponytail", "Long straight hair in a sleek low ponytail at the nape, sharp centre part, brought forward over one shoulder.", "long, straight, sleek, office"),
  h("Ponytails", "Bubble Ponytail", "Long ponytail tied at even intervals with thin black elastics to form rounded bubbles, brought forward over one shoulder.", "long, playful, sporty"),
  h("Ponytails", "Side Ponytail", "Long wavy hair in a loose low side ponytail resting on one shoulder, a few soft face-framing strands.", "long, wavy, soft, casual"),
  h("Ponytails", "Voluminous Ponytail", "Long wavy hair all pulled back into one full, mid-height ponytail behind the head, teased and lifted crown, soft curtain bangs framing the face.", "long, wavy, high, volume, party"),
  // Half-up
  h("Half-up", "Classic Half-Up", "Top half of the hair gathered at the back of the head, the rest falling in long soft waves, face-framing strands left out.", "long, wavy, everyday"),
  h("Half-up", "Half-Up Top Knot", "Top half of the hair in a small bun on top of the head, the rest falling long and loose.", "long, high, playful, casual"),
  h("Half-up", "Half-Up High Ponytail", "Top half of the hair in a high ponytail at the crown, the rest falling long and straight, two thin front strands left out.", "long, straight, high, night out"),
  h("Half-up", "Twisted Half-Up", "Two front sections twisted back and joined behind the head, the rest falling in long loose waves.", "long, wavy, romantic"),
  h("Half-up", "Braided Half-Up", "Two thin braids running back from the temples and joined behind the head, the rest falling in long waves.", "long, wavy, braid, boho"),
  // Buns and updos
  h("Buns and updos", "Sleek Low Bun", "Hair smoothed into a polished low bun at the nape, sharp centre part, no loose strands.", "sleek, bun, formal, office"),
  h("Buns and updos", "Messy Bun", "Hair in a loose, undone bun high on the head, soft strands falling around the face and neck.", "bun, high, casual, at home, beach"),
  h("Buns and updos", "Space Buns", "Hair parted in the middle into two neat buns high on the head, two thin front strands left out.", "bun, high, playful, festival"),
  h("Buns and updos", "French Twist", "Hair rolled into a smooth vertical French twist at the back of the head, a soft side-swept front.", "updo, high, formal, evening"),
  h("Buns and updos", "Claw-Clip Updo", "Hair twisted up at the back and held by a tortoiseshell claw clip, ends spilling over the top, curtain bangs loose.", "updo, high, clip, casual, 90s"),
  // Braids
  h("Braids", "Classic Braid", "Long hair in one thick three-strand braid brought forward over one shoulder.", "long, braid, everyday"),
  h("Braids", "Fishtail Braid", "Long hair in one loose fishtail braid brought forward over one shoulder, slightly pulled apart for volume.", "long, braid, boho, romantic"),
  h("Braids", "Dutch Braids", "Two tight Dutch braids raised along the scalp from the hairline, the ends falling over both shoulders.", "long, braid, sporty, gym, festival"),
  h("Braids", "Crown Braid", "A thick braid wrapped around the head like a crown, a few fine strands loose at the temples.", "braid, high, boho, wedding"),
  h("Braids", "Two Loose Braids", "Two loose, low three-strand braids falling over both shoulders, soft face-framing strands.", "long, braid, soft, casual"),
];

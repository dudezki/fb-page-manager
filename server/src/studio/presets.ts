/**
 * Shot and mood presets for post photos (Figma 32): each adds one fixed line to the image prompt, so the framing and
 * the light are stated rather than guessed. The web app lists them from GET /api/image-presets, with a sample image
 * per id at /presets/<shot|mood>/<id>.jpg (web/public/presets).
 */
export interface Preset {
  id: string;
  label: string;
  /** One short line shown on the card. */
  blurb: string;
  /** The exact line added to the prompt (shown in the card's tooltip). */
  line: string;
}

export const SHOT_PRESETS: Preset[] = [
  { id: "close-up-selfie", label: "Close-up selfie", blurb: "Face and shoulders, front camera", line: "Arm's-length front-camera selfie, face and shoulders fill the frame, phone not visible, slight wide-angle look." },
  { id: "mirror-selfie", label: "Mirror selfie", blurb: "Outfit in the mirror, phone in hand", line: "Mirror selfie, phone held at chest height and partly covering the chin, full outfit visible in the mirror, room behind." },
  { id: "waist-up", label: "Waist up", blurb: "Cut at the hips, no legs", line: "Medium shot framed from the waist up: the frame cuts at the hips, legs and feet out of frame. Camera at chest height." },
  { id: "full-outfit", label: "Full outfit", blurb: "Head to toe, standing", line: "Full-body outfit photo, head to toe in frame with a little space above and below, camera at waist height, weight on one leg." },
  { id: "sitting", label: "Sitting", blurb: "At a table or on a step", line: "Seated at a table or on a step, framed from the chest up, hands in frame (cup, phone or hair), foreground slightly blurred." },
  { id: "walking", label: "Walking", blurb: "Mid-step toward the camera", line: "Walking toward the camera mid-step, three-quarter body from the knees up, slight motion in the hair and clothes." },
  { id: "over-the-shoulder", label: "Over the shoulder", blurb: "Looking back at the camera", line: "Seen from behind, turning to look back over the shoulder at the camera, framed from the waist up." },
  { id: "candid-laugh", label: "Candid laugh", blurb: "Mid-laugh, looking away", line: "Candid mid-laugh, looking off camera, framed from the waist up, as if a friend took it without warning." },
  { id: "low-angle", label: "Low angle", blurb: "From knee height, looks tall", line: "Shot from knee height looking up, full body, sky or buildings behind, legs look long." },
  { id: "from-above", label: "From above", blurb: "Camera overhead, looking up", line: "Camera above the head looking down, face turned up to the lens, framed from the chest up." },
  { id: "leaning", label: "Leaning", blurb: "Against a wall or railing", line: "Leaning on a wall or railing, three-quarter body from the knees up, relaxed pose, one hand in a pocket or on the hair." },
  { id: "lying-down", label: "Lying down", blurb: "On a bed or the grass", line: "Lying on the back on a bed or grass, photographed from above, framed from the chest up, hair spread out." },
  { id: "side-profile", label: "Side profile", blurb: "Turned away, waist up", line: "Side profile looking away from the camera, framed from the waist up, background softly blurred." },
  { id: "by-the-window", label: "By the window", blurb: "Side light, waist up", line: "Standing by a window, soft side light on the face, framed from the waist up, looking outside or at the camera." },
  { id: "walking-away", label: "Walking away", blurb: "Back view, full body", line: "Walking away from the camera, seen from behind, full body, street or path leading ahead." },
  { id: "crouching", label: "Crouching", blurb: "Street style, low pose", line: "Crouching low in a street-style pose, full body in frame, elbows on knees, looking at the camera." },
];

export const MOOD_PRESETS: Preset[] = [
  { id: "warm-cozy", label: "Warm & cozy", blurb: "Warm light, earthy tones", line: "Warm indoor light, soft shadows, earthy tones, relaxed and content expression." },
  { id: "bright-airy", label: "Bright & airy", blurb: "Daylight, soft whites", line: "Bright daylight, soft white tones, clean background, fresh and cheerful expression." },
  { id: "golden-hour", label: "Golden hour", blurb: "Low sun, glowing hair", line: "Low sun behind or beside the person, warm glow and rim light on the hair, dreamy look." },
  { id: "night-out", label: "Night out", blurb: "City lights, flash", line: "Evening city lights, flash-lit subject, deep shadows, confident expression." },
  { id: "calm-minimal", label: "Calm & minimal", blurb: "Overcast, muted colour", line: "Soft overcast light, muted neutral colours, simple setting, calm expression." },
  { id: "playful", label: "Playful", blurb: "Bright colour, big smile", line: "Bright colours, lively pose, big natural smile." },
  { id: "moody", label: "Moody", blurb: "Low light, deep shadows", line: "Low-key light, deep shadows, rich dark tones, serious, thoughtful expression." },
  { id: "rainy-day", label: "Rainy day", blurb: "Wet streets, soft grey", line: "Rainy day, wet reflective streets, soft grey light, umbrella or raindrops, cosy calm expression." },
  { id: "summer-beach", label: "Summer beach", blurb: "Sun, sea and sand", line: "Bright summer sun, sea and sand, blue sky, sun-kissed skin, carefree expression." },
  { id: "soft-romantic", label: "Soft romantic", blurb: "Pastels, gentle light", line: "Soft diffused light, pastel tones, flowers or fabric nearby, gentle smile." },
];

export const SHOT_IDS = SHOT_PRESETS.map((p) => p.id) as [string, ...string[]];
export const MOOD_IDS = MOOD_PRESETS.map((p) => p.id) as [string, ...string[]];
export const shotLine = (id: string | null | undefined) => SHOT_PRESETS.find((p) => p.id === id)?.line ?? null;
export const moodLine = (id: string | null | undefined) => MOOD_PRESETS.find((p) => p.id === id)?.line ?? null;

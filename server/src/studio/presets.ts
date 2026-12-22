/**
 * Shot, mood, outfit and place presets for post photos (Figma 32, 36, 37): each adds one fixed line to the image prompt,
 * so the framing, light, clothes and setting are stated rather than guessed. The web app lists them from
 * GET /api/image-presets, with a sample image per id at /presets/<shot|mood|outfit|place>/<id>.jpg (web/public/presets).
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

/** An outfit or a place, listed by group in the drawer. Its card shows only the label. */
export interface GroupedPreset {
  id: string;
  group: string;
  label: string;
  line: string;
}
export const OUTFIT_PRESETS: GroupedPreset[] = [
  { id: "white-tee-jeans", group: "Casual", label: "White tee & jeans", line: "Fitted white cotton T-shirt, straight blue jeans, white sneakers." },
  { id: "hoodie-leggings", group: "Casual", label: "Hoodie & leggings", line: "Oversized hoodie, black leggings, chunky trainers." },
  { id: "knit-sweater-jeans", group: "Casual", label: "Knit sweater & jeans", line: "Chunky knit sweater, light-wash jeans, ankle boots." },
  { id: "denim-on-denim", group: "Casual", label: "Denim on denim", line: "Denim jacket over a white tee, matching jeans, white sneakers." },
  { id: "overalls-striped-tee", group: "Casual", label: "Overalls & tee", line: "Denim overalls over a striped long-sleeve tee, canvas shoes." },
  { id: "bomber-cargos", group: "Street", label: "Bomber & cargos", line: "Bomber jacket, plain tee, wide cargo trousers, chunky sneakers." },
  { id: "leather-jacket", group: "Street", label: "Leather jacket", line: "Black leather jacket, graphic tee, black jeans, boots." },
  { id: "varsity-pleats", group: "Street", label: "Varsity & pleats", line: "Varsity jacket, white tee, pleated skirt, knee socks, loafers." },
  { id: "oversized-shirt", group: "Street", label: "Oversized shirt", line: "Open oversized checked shirt over a tee, baggy jeans, cap." },
  { id: "tracksuit", group: "Street", label: "Tracksuit", line: "Matching zip-up tracksuit, white trainers, small crossbody bag." },
  { id: "blazer-trousers", group: "Work", label: "Blazer & trousers", line: "Tailored blazer, plain top, straight trousers, loafers." },
  { id: "shirt-pencil-skirt", group: "Work", label: "Shirt & pencil skirt", line: "Crisp button-up shirt tucked into a knee-length pencil skirt, low heels." },
  { id: "trouser-suit", group: "Work", label: "Trouser suit", line: "Matching single-breasted trouser suit, simple shell top, pointed flats." },
  { id: "turtleneck-wide-legs", group: "Work", label: "Turtleneck & wide legs", line: "Fine-knit turtleneck tucked into wide-leg trousers, slim belt." },
  { id: "knit-vest-shirt", group: "Work", label: "Knit vest & shirt", line: "Knit vest over a collared shirt, pleated trousers, loafers." },
  { id: "little-black-dress", group: "Dressy", label: "Little black dress", line: "Knee-length black dress with short sleeves, heels, small earrings." },
  { id: "satin-midi-dress", group: "Dressy", label: "Satin midi dress", line: "Satin midi dress, delicate necklace, strappy heels." },
  { id: "evening-gown", group: "Dressy", label: "Evening gown", line: "Floor-length evening gown, hair up, drop earrings." },
  { id: "jumpsuit", group: "Dressy", label: "Jumpsuit", line: "Wide-leg belted jumpsuit, heels, clutch bag." },
  { id: "sheer-blouse", group: "Dressy", label: "Sheer blouse", line: "Sheer organza blouse over an opaque matching top, high-waist trousers." },
  { id: "floral-sundress", group: "Summer", label: "Floral sundress", line: "Floral cotton sundress to the knee, sandals, straw bag." },
  { id: "linen-set", group: "Summer", label: "Linen set", line: "Loose linen shirt and matching shorts, flat sandals." },
  { id: "maxi-dress", group: "Summer", label: "Maxi dress", line: "Flowing tiered maxi dress, sandals, sun hat." },
  { id: "polo-tennis-skirt", group: "Summer", label: "Polo & tennis skirt", line: "Fitted polo shirt, pleated tennis skirt, white trainers." },
  { id: "beach-cover-up", group: "Summer", label: "Beach cover-up", line: "Long open kimono over a tank top and linen shorts, sun hat." },
  { id: "trench-coat", group: "Cold weather", label: "Trench coat", line: "Belted trench coat, knit top, jeans, ankle boots." },
  { id: "long-wool-coat", group: "Cold weather", label: "Long wool coat", line: "Long wool coat, turtleneck, trousers, wool scarf." },
  { id: "puffer-jacket", group: "Cold weather", label: "Puffer jacket", line: "Short puffer jacket, beanie, leggings, winter boots." },
  { id: "sweater-dress", group: "Cold weather", label: "Sweater dress", line: "Knee-length knit sweater dress, tights, tall boots." },
  { id: "shearling-jacket", group: "Cold weather", label: "Shearling jacket", line: "Suede shearling jacket, sweater, jeans, boots." },
  { id: "matching-pyjamas", group: "Home & active", label: "Matching pyjamas", line: "Long-sleeve button-up pyjama set, slippers." },
  { id: "loungewear-set", group: "Home & active", label: "Loungewear set", line: "Ribbed knit top and matching wide trousers, socks." },
  { id: "robe-over-pyjamas", group: "Home & active", label: "Robe over pyjamas", line: "Soft robe tied over long pyjamas, fluffy slippers." },
  { id: "gym-set", group: "Home & active", label: "Gym set", line: "Sports top under a light zip jacket, high-waist leggings, trainers." },
  { id: "yoga-layers", group: "Home & active", label: "Yoga layers", line: "Long-sleeve wrap top over a tank, flared yoga pants, barefoot." },
  { id: "modern-filipiniana", group: "Themed", label: "Modern Filipiniana", line: "Modern Filipiniana top with butterfly sleeves, long straight skirt." },
  { id: "vintage-seventies", group: "Themed", label: "Vintage 70s", line: "Printed blouse, suede waistcoat, flared trousers, platform shoes." },
  { id: "cottagecore", group: "Themed", label: "Cottagecore", line: "Puff-sleeve prairie dress to mid-calf, cardigan, woven basket." },
  { id: "preppy", group: "Themed", label: "Preppy", line: "Cable-knit jumper over the shoulders, oxford shirt, chinos, loafers." },
  { id: "holiday-sweater", group: "Themed", label: "Holiday sweater", line: "Festive patterned sweater, corduroy trousers, cosy socks." },
];

/** The outfit's main colour. None picked means "as shown". */
export const OUTFIT_COLOURS = [
  { id: "black", label: "Black", hex: "#111111" },
  { id: "white", label: "White", hex: "#f5f5f2" },
  { id: "cream", label: "Cream", hex: "#e9dfc8" },
  { id: "brown", label: "Brown", hex: "#7a5236" },
  { id: "red", label: "Red", hex: "#c2352f" },
  { id: "pink", label: "Pink", hex: "#e9a6ba" },
  { id: "blue", label: "Blue", hex: "#3e6fb5" },
  { id: "green", label: "Green", hex: "#4c7a55" },
];

export const OUTFIT_IDS = OUTFIT_PRESETS.map((p) => p.id) as [string, ...string[]];
export const OUTFIT_COLOUR_IDS = OUTFIT_COLOURS.map((c) => c.id) as [string, ...string[]];
/** The clothes, stated as a rule; the person's own scene text comes after it and still wins. */
export function outfitLine(id: string | null | undefined, colour?: string | null) {
  const line = OUTFIT_PRESETS.find((p) => p.id === id)?.line;
  if (!line) return null;
  const c = OUTFIT_COLOURS.find((x) => x.id === colour)?.label.toLowerCase();
  return `${line}${c ? ` Main colour: ${c}, replacing any main colour named here.` : ""} The person wears exactly this, unless the scene says otherwise.`;
}

export const PLACE_PRESETS: GroupedPreset[] = [
  { id: "cosy-bedroom", group: "Home", label: "Cosy bedroom", line: "A cosy bedroom with a made bed, soft bedding, a bedside lamp and a window." },
  { id: "bright-living-room", group: "Home", label: "Bright living room", line: "A bright living room with a sofa, plants and large windows." },
  { id: "kitchen", group: "Home", label: "Kitchen", line: "A tidy home kitchen with a counter, open shelves and a fruit bowl." },
  { id: "balcony", group: "Home", label: "Balcony", line: "An apartment balcony with potted plants, a small table and a city view." },
  { id: "home-desk", group: "Home", label: "Home desk", line: "A neat home desk with a laptop, books, a lamp and a plant." },
  { id: "cafe-window", group: "Food & drink", label: "Café window", line: "A café window table with a wooden top, coffee cups and the street outside." },
  { id: "rooftop-bar", group: "Food & drink", label: "Rooftop bar", line: "A rooftop bar with string lights and a skyline behind." },
  { id: "restaurant-booth", group: "Food & drink", label: "Restaurant booth", line: "A stylish restaurant booth with warm lamps and a set table." },
  { id: "bakery", group: "Food & drink", label: "Bakery", line: "A small bakery with bread on wooden shelves and a glass counter." },
  { id: "night-market", group: "Food & drink", label: "Night market", line: "An outdoor night market with food stalls, lanterns and a crowd behind." },
  { id: "city-street", group: "City", label: "City street", line: "A lively city street with shopfronts, parked cars and people in the distance." },
  { id: "mural-wall", group: "City", label: "Mural wall", line: "A sidewalk beside a large colourful painted mural." },
  { id: "crosswalk", group: "City", label: "Crosswalk", line: "A wide city crosswalk with tall buildings behind." },
  { id: "train-platform", group: "City", label: "Train platform", line: "A clean train platform with a train and signs behind." },
  { id: "old-town-alley", group: "City", label: "Old town alley", line: "A narrow old-town alley with stone walls, flower boxes and cobblestones." },
  { id: "beach", group: "Nature", label: "Beach", line: "A sandy beach with gentle waves and an open horizon." },
  { id: "forest-path", group: "Nature", label: "Forest path", line: "A forest path between tall trees with ferns at the sides." },
  { id: "flower-field", group: "Nature", label: "Flower field", line: "A wide field of blooming flowers with hills behind." },
  { id: "mountain-view", group: "Nature", label: "Mountain view", line: "A mountain viewpoint with layered peaks behind." },
  { id: "lakeside", group: "Nature", label: "Lakeside", line: "A calm lakeside with a wooden dock and trees across the water." },
  { id: "palm-lined-road", group: "Tropical", label: "Palm-lined road", line: "A coastal road lined with tall palm trees." },
  { id: "rice-terraces", group: "Tropical", label: "Rice terraces", line: "Green stepped rice terraces with a misty valley behind." },
  { id: "waterfall", group: "Tropical", label: "Waterfall", line: "A jungle waterfall with a clear pool and mossy rocks." },
  { id: "island-cove", group: "Tropical", label: "Island cove", line: "A turquoise island cove with limestone cliffs and a wooden boat." },
  { id: "resort-pool", group: "Tropical", label: "Resort pool", line: "A resort poolside with loungers, umbrellas and tropical plants." },
  { id: "airport-lounge", group: "Travel", label: "Airport lounge", line: "An airport lounge with floor-to-ceiling windows and planes outside." },
  { id: "hotel-lobby", group: "Travel", label: "Hotel lobby", line: "An elegant hotel lobby with marble floors and tall flowers." },
  { id: "hotel-room-view", group: "Travel", label: "Hotel room view", line: "A hotel room with crisp bedding and a big window over the city." },
  { id: "car-passenger-seat", group: "Travel", label: "Car passenger seat", line: "The passenger seat of a parked car with scenery outside the window." },
  { id: "camper-van", group: "Travel", label: "Camper van", line: "A camper van with its side door open, blankets and fairy lights." },
  { id: "modern-office", group: "Work & leisure", label: "Modern office", line: "A modern open office with glass walls, desks and plants." },
  { id: "library", group: "Work & leisure", label: "Library", line: "A quiet library with tall wooden bookshelves and reading lamps." },
  { id: "gym", group: "Work & leisure", label: "Gym", line: "A clean gym with weights, mirrors and good light." },
  { id: "art-gallery", group: "Work & leisure", label: "Art gallery", line: "A white art gallery with large abstract paintings." },
  { id: "shopping-mall", group: "Work & leisure", label: "Shopping mall", line: "A bright shopping mall with shop windows and escalators." },
  { id: "white-studio", group: "Studio", label: "White studio", line: "A seamless white studio backdrop with a soft floor shadow." },
  { id: "grey-studio", group: "Studio", label: "Grey studio", line: "A plain mid-grey studio backdrop." },
  { id: "pastel-backdrop", group: "Studio", label: "Pastel backdrop", line: "A smooth pastel pink studio backdrop." },
  { id: "draped-fabric", group: "Studio", label: "Draped fabric", line: "A studio backdrop of softly draped beige fabric." },
  { id: "neon-studio", group: "Studio", label: "Neon studio", line: "A dark studio with pink and blue neon tubes behind." },
];

/** Time of day or weather at the place. None picked means "as shown". */
export const ENVIRONMENTS = [
  { id: "morning", label: "Morning", words: "early morning light" },
  { id: "midday", label: "Midday", words: "bright midday sun" },
  { id: "golden-hour", label: "Golden hour", words: "golden hour, low warm sun" },
  { id: "night", label: "Night", words: "night" },
  { id: "cloudy", label: "Cloudy", words: "cloudy, soft overcast light" },
  { id: "rainy", label: "Rainy", words: "rainy, wet surfaces outside" },
  { id: "snowy", label: "Snowy", words: "snowy" },
  { id: "foggy", label: "Foggy", words: "foggy" },
];

export const PLACE_IDS = PLACE_PRESETS.map((p) => p.id) as [string, ...string[]];
export const ENVIRONMENT_IDS = ENVIRONMENTS.map((e) => e.id) as [string, ...string[]];
/** The setting. Studio backdrops have no time or weather; elsewhere it wins over the mood's own light. */
export function placeLine(id: string | null | undefined, environment?: string | null) {
  const p = PLACE_PRESETS.find((x) => x.id === id);
  if (!p) return null;
  const e = p.group === "Studio" ? undefined : ENVIRONMENTS.find((x) => x.id === environment)?.words;
  return `${p.line}${e ? ` Time and weather: ${e} (indoors, seen through the windows), over any light or weather the mood names.` : ""} The photo is set here, unless the scene says otherwise.`;
}

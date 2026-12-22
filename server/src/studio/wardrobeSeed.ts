/**
 * The wardrobe the catalog starts with: 105 pieces, 25 aesthetics, the 40 outfits from before the catalog and 47
 * attributes. Used once, by migrations/wardrobe.ts. After that the database is the source: pieces and outfits are
 * edited in Settings → Wardrobe, and a change here reaches only a brand-new database.
 */
export const CATEGORIES = [
  { id: "tops", label: "Tops" },
  { id: "bottoms", label: "Bottoms" },
  { id: "dresses", label: "Dresses" },
  { id: "outerwear", label: "Outerwear" },
  { id: "sets", label: "Matching sets" },
  { id: "footwear", label: "Footwear" },
  { id: "accessories", label: "Accessories" },
] as const;
export type Category = (typeof CATEGORIES)[number]["id"];

/** Where an accessory is worn. Only one hat and one pair of glasses fit at a time. */
export const SPOTS = ["bag", "hat", "glasses", "hair", "neck", "ears", "wrist", "waist"] as const;
export type Spot = (typeof SPOTS)[number];

export const CHANGES = ["colour", "fit", "material", "pattern"] as const;
export type Change = (typeof CHANGES)[number];

export const slug = (name: string) =>
  name
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

const words = (s: string) => (s ? s.split(" ") : []);
const list = (s: string) => (s ? s.split(", ") : []);

// ---- Attributes ----------------------------------------------------------------------------

export type AttributeKind = "fit" | "material" | "pattern" | "occasion";
export interface SeedAttribute {
  id: string;
  kind: AttributeKind;
  label: string;
  /** How it reads in the prompt. */
  words: string;
  /** Categories it can be used on; empty means every category. */
  categories: string[];
  /** Not offered on pieces with any of these tags ("fitted" on an oversized tee). */
  excludes: string[];
}

const WORN = "tops bottoms dresses outerwear sets";
const a = (kind: AttributeKind, label: string, categories = "", excludes = "", as = label.toLowerCase()): SeedAttribute => ({
  id: slug(label),
  kind,
  label,
  words: as,
  categories: words(categories),
  excludes: list(excludes),
});

export const SEED_ATTRIBUTES: SeedAttribute[] = [
  a("fit", "Fitted", WORN, "oversized"),
  a("fit", "Relaxed", WORN),
  a("fit", "Oversized", WORN, "fitted"),
  a("fit", "Cropped", WORN, "ankle-length"),
  a("fit", "Tailored", WORN, "oversized"),
  a("fit", "Slim-fit", WORN, "oversized, wide-leg, baggy"),
  a("fit", "Flowy", "tops bottoms dresses sets", "fitted, denim"),
  a("fit", "High-waisted", "bottoms"),
  a("fit", "Mid-rise", "bottoms"),
  a("fit", "Low-rise", "bottoms", "athletic"),
  a("material", "Cotton", `${WORN} accessories`),
  a("material", "Linen", WORN),
  a("material", "Denim", `${WORN} accessories`),
  a("material", "Satin", `${WORN} footwear accessories`),
  a("material", "Silk", `${WORN} accessories`),
  a("material", "Knit", `${WORN} accessories`),
  a("material", "Ribbed cotton", WORN),
  a("material", "Lace", `${WORN} accessories`, "", "lace over an opaque lining"),
  a("material", "Chiffon", "tops bottoms dresses sets", "", "chiffon over an opaque lining"),
  a("material", "Corduroy", `${WORN} accessories`),
  a("material", "Faux leather", "bottoms dresses outerwear footwear accessories"),
  a("material", "Athletic stretch fabric", "tops bottoms outerwear sets"),
  a("pattern", "Solid", "", "", "solid, no pattern"),
  a("pattern", "Floral"),
  a("pattern", "Striped"),
  a("pattern", "Plaid"),
  a("pattern", "Gingham"),
  a("pattern", "Argyle"),
  a("pattern", "Graphic print"),
  a("pattern", "Polka dot"),
  a("pattern", "Animal print"),
  a("pattern", "Tropical print"),
  a("occasion", "Everyday Casual", "", "", "an everyday casual day"),
  a("occasion", "Café Date", "", "", "a café date"),
  a("occasion", "Shopping"),
  a("occasion", "Street Photography"),
  a("occasion", "Beach Vacation", "", "", "a beach vacation"),
  a("occasion", "Travel"),
  a("occasion", "Gym", "", "", "the gym"),
  a("occasion", "Brunch"),
  a("occasion", "Dinner Date", "", "", "a dinner date"),
  a("occasion", "Night Out", "", "", "a night out"),
  a("occasion", "Office", "", "", "the office"),
  a("occasion", "Formal Event", "", "", "a formal event"),
  a("occasion", "Holiday Celebration", "", "", "a holiday celebration"),
  a("occasion", "At Home", "", "", "a day at home"),
  a("occasion", "Content Creation"),
];

// ---- Pieces --------------------------------------------------------------------------------

export interface SeedItem {
  id: string;
  name: string;
  category: Category;
  prompt: string;
  tags: string[];
  aesthetics: string[];
  occasions: string[];
  materials: string[];
  can_change: string[];
  spot: string | null;
}

/** Columns: name | prompt | tags | aesthetics | occasions | materials | what can be changed | (accessories) where it's worn */
const pieces = (category: Category, table: string): SeedItem[] =>
  table
    .trim()
    .split("\n")
    .map((line) => {
      const [name, prompt, tags, aesthetics, occasions, materials, can, spot] = line.split("|").map((c) => c.trim());
      return {
        id: slug(name!),
        name: name!,
        category,
        prompt: prompt!,
        tags: list(tags!),
        aesthetics: words(aesthetics!),
        occasions: words(occasions!),
        materials: words(materials!),
        can_change: words(can!),
        spot: spot || null,
      };
    });

export const SEED_ITEMS: SeedItem[] = [
  ...pieces(
    "tops",
    `
Baby Tee | Fitted short-sleeved cropped cotton t-shirt. | cropped, fitted, short sleeve, t-shirt | y2k clean-girl | everyday-casual shopping cafe-date | cotton | colour fit material pattern
Crop Top | Contemporary cropped fitted top. | cropped, fitted | y2k baddie tropical-chic | everyday-casual shopping night-out content-creation | cotton | colour fit material pattern
Tank Top | Sleeveless fitted ribbed cotton tank top. | sleeveless, fitted, ribbed, basic | clean-girl model-off-duty y2k sporty-chic grunge | everyday-casual shopping gym travel | ribbed-cotton cotton | colour fit material pattern
Camisole | Lightweight spaghetti-strap camisole, opaque, worn as a daytime top. | spaghetti strap, layering, light | clean-girl korean-casual balletcore | everyday-casual brunch dinner-date | satin cotton | colour fit material pattern
Lace Camisole | Delicate lace-trimmed camisole, opaque and lined, worn as a daytime top. | lace trim, spaghetti strap, layering, romantic | coquette balletcore soft-girl | cafe-date brunch dinner-date | lace satin | colour fit material pattern
Halter Top | Sleeveless halter-neck top. | halter, sleeveless, summer | y2k tropical-chic baddie coastal-girl | beach-vacation night-out brunch | cotton | colour fit material pattern
Tube Top | Fitted strapless bandeau-style top, opaque daywear, waist-length. | strapless, fitted, summer | y2k baddie tropical-chic | beach-vacation night-out shopping | cotton ribbed-cotton | colour fit material pattern
Graphic Tee | Relaxed printed graphic t-shirt. | relaxed, printed, short sleeve, t-shirt, vintage | streetwear y2k indie-sleaze downtown-girl grunge | everyday-casual street-photography shopping | cotton | colour fit material
Oversized Tee | Loose oversized cotton t-shirt. | oversized, loose, short sleeve, t-shirt | streetwear athleisure grunge | everyday-casual at-home travel | cotton | colour fit material pattern
Polo Shirt | Fitted collared polo shirt. | collar, fitted, short sleeve, sporty | modern-preppy old-money sporty-chic | everyday-casual brunch travel | cotton | colour fit material pattern
Button-Down Shirt | Classic long-sleeved button-down shirt. | collar, long sleeve, buttons, classic | old-money office-siren modern-preppy quiet-luxury | office brunch formal-event | cotton linen | colour fit material pattern
Oversized Shirt | Relaxed oversized button-down shirt. | oversized, collar, long sleeve, buttons | coastal-girl scandi-girl model-off-duty korean-casual | everyday-casual travel beach-vacation | cotton linen | colour fit material pattern
Puff-Sleeve Blouse | Feminine blouse with voluminous puff sleeves. | puff sleeve, blouse, romantic | cottagecore soft-girl coquette | brunch cafe-date holiday-celebration | cotton chiffon | colour fit material pattern
Off-Shoulder Top | Elegant off-shoulder fitted blouse. | off-shoulder, fitted, blouse | boho-chic tropical-chic filipina-casual | dinner-date brunch beach-vacation | cotton | colour fit material pattern
Corset-Style Top | Structured fitted corset-inspired fashion top. | structured, fitted, evening | baddie coquette | night-out dinner-date holiday-celebration | cotton satin | colour material pattern
Knit Sweater | Soft knitted long-sleeved sweater. | long sleeve, soft, winter | modern-preppy quiet-luxury scandi-girl korean-casual | everyday-casual cafe-date holiday-celebration at-home | knit | colour fit pattern
Knit Cardigan | Lightweight button-front knitted cardigan. | long sleeve, buttons, layering, soft | coquette soft-girl korean-casual balletcore | cafe-date everyday-casual shopping | knit | colour fit pattern
Sweater Vest | Sleeveless knitted sweater vest. | sleeveless, layering, collegiate | modern-preppy korean-casual | cafe-date office everyday-casual | knit | colour fit pattern
Football Jersey | Relaxed retro football jersey. | relaxed, sporty, retro, short sleeve | blokecore streetwear sporty-chic | everyday-casual street-photography shopping | athletic-stretch-fabric | colour fit pattern
Bodysuit | Minimalist fitted fashion bodysuit, opaque, worn as a top. | fitted, basic, sleek | baddie clean-girl model-off-duty | night-out dinner-date content-creation | cotton ribbed-cotton | colour material pattern
`,
  ),
  ...pieces(
    "bottoms",
    `
Wide-Leg Jeans | High-waisted wide-leg denim jeans. | wide-leg, high-waisted, jeans, denim | korean-casual scandi-girl model-off-duty | everyday-casual shopping travel | denim | colour fit
Baggy Jeans | Loose-fitting relaxed denim jeans. | baggy, relaxed, jeans, denim | y2k streetwear blokecore grunge | everyday-casual street-photography shopping | denim | colour fit
Straight-Leg Jeans | Classic straight-leg denim trousers. | straight-leg, classic, jeans, denim | downtown-girl korean-casual model-off-duty blokecore | everyday-casual shopping cafe-date travel | denim | colour fit
Flared Jeans | Fitted denim jeans with flared hems. | flared, fitted, jeans, denim, retro | y2k boho-chic indie-sleaze | shopping night-out street-photography | denim | colour fit
Cargo Pants | Relaxed utility trousers with side pockets. | utility, relaxed, pockets | streetwear y2k sporty-chic | street-photography everyday-casual travel | cotton | colour fit material pattern
Parachute Pants | Lightweight oversized parachute trousers. | oversized, light, utility | streetwear y2k athleisure | street-photography travel content-creation | cotton | colour fit pattern
Linen Trousers | Relaxed high-waisted linen trousers. | relaxed, high-waisted, summer, light | old-money coastal-girl scandi-girl | beach-vacation brunch travel office | linen | colour fit pattern
Tailored Trousers | Structured high-waisted tailored pants. | tailored, high-waisted, structured | clean-girl quiet-luxury old-money office-siren baddie | office formal-event dinner-date | cotton | colour fit material pattern
Track Pants | Sport-inspired loose-fitting track trousers. | sporty, loose, athletic | sporty-chic athleisure blokecore | gym travel everyday-casual | athletic-stretch-fabric | colour fit pattern
Denim Shorts | High-waisted casual denim shorts. | shorts, high-waisted, summer, denim | filipina-casual tropical-chic indie-sleaze | beach-vacation everyday-casual shopping | denim | colour fit
Bermuda Shorts | Relaxed knee-length tailored shorts. | shorts, knee-length, relaxed, tailored | scandi-girl old-money quiet-luxury | brunch travel shopping | cotton linen | colour fit material pattern
Linen Shorts | Lightweight relaxed linen shorts. | shorts, relaxed, summer, light | coastal-girl tropical-chic filipina-casual | beach-vacation brunch travel | linen | colour fit pattern
Pleated Skirt | High-waisted pleated mini skirt. | skirt, mini, pleated, high-waisted | modern-preppy coquette korean-casual | cafe-date shopping everyday-casual | cotton | colour material pattern
Denim Skirt | Casual high-waisted denim skirt. | skirt, high-waisted, denim | y2k filipina-casual downtown-girl | everyday-casual shopping cafe-date | denim | colour fit
A-Line Skirt | Feminine structured A-line skirt. | skirt, structured, a-line | soft-girl modern-preppy cottagecore-aesthetic | office cafe-date brunch | cotton | colour material pattern
Pencil Skirt | Fitted tailored pencil skirt. | skirt, fitted, tailored | office-siren quiet-luxury | office formal-event dinner-date | cotton | colour material pattern
Tennis Skirt | Sporty pleated tennis skirt. | skirt, pleated, sporty, athletic | sporty-chic modern-preppy athleisure | gym everyday-casual brunch | athletic-stretch-fabric cotton | colour pattern
Maxi Skirt | Flowing ankle-length skirt. | skirt, ankle-length, flowing | boho-chic cottagecore-aesthetic coastal-girl | beach-vacation brunch travel | cotton chiffon | colour material pattern
Cargo Skirt | Utility-inspired skirt with cargo pockets. | skirt, utility, pockets | streetwear y2k downtown-girl | street-photography shopping | cotton denim | colour fit material pattern
Satin Skirt | Flowing satin midi skirt. | skirt, midi, flowing, evening | quiet-luxury balletcore old-money | dinner-date holiday-celebration office | satin | colour pattern
Leggings | Fitted high-waisted athletic leggings. | fitted, high-waisted, athletic | athleisure sporty-chic | gym at-home travel | athletic-stretch-fabric | colour pattern
`,
  ),
  ...pieces(
    "dresses",
    `
Floral Sundress | Lightweight floral-print summer dress. | summer, light, floral | cottagecore-aesthetic soft-girl tropical-chic | beach-vacation brunch cafe-date | cotton | colour fit material
Slip Dress | Elegant satin spaghetti-strap dress. | spaghetti strap, evening, sleek | office-siren quiet-luxury | dinner-date night-out formal-event | satin silk | colour fit material pattern
Linen Dress | Breathable minimalist linen dress. | minimalist, summer, light | coastal-girl clean-girl scandi-girl | beach-vacation brunch travel | linen | colour fit pattern
Bodycon Dress | Contemporary fitted silhouette dress. | fitted, evening | baddie | night-out dinner-date holiday-celebration | cotton ribbed-cotton | colour material pattern
Maxi Dress | Flowing ankle-length dress. | ankle-length, flowing, summer | boho-chic coastal-girl tropical-chic | beach-vacation formal-event travel | cotton chiffon | colour material pattern
Midi Dress | Elegant mid-length dress. | midi, elegant | old-money quiet-luxury soft-girl | brunch office dinner-date holiday-celebration | cotton | colour fit material pattern
Shirt Dress | Relaxed button-down shirt-style dress. | relaxed, collar, buttons | scandi-girl coastal-girl modern-preppy | office brunch travel | cotton linen | colour fit material pattern
Cocktail Dress | Sophisticated evening cocktail dress. | evening, elegant | office-siren old-money | formal-event night-out holiday-celebration dinner-date | satin | colour fit material pattern
Knit Dress | Soft fitted knitted dress. | fitted, soft, winter | korean-casual quiet-luxury clean-girl | cafe-date office holiday-celebration | knit | colour pattern
Puff-Sleeve Dress | Romantic dress with voluminous sleeves. | puff sleeve, romantic | cottagecore-aesthetic coquette soft-girl | brunch cafe-date holiday-celebration | cotton chiffon | colour fit material pattern
Denim Dress | Casual structured denim dress. | structured, casual, denim | downtown-girl filipina-casual | everyday-casual shopping travel | denim | colour fit
Halter Dress | Elegant halter-neck summer dress. | halter, summer, elegant | tropical-chic coastal-girl | beach-vacation dinner-date formal-event | cotton | colour fit material pattern
`,
  ),
  ...pieces(
    "outerwear",
    `
Oversized Blazer | Relaxed structured oversized blazer. | oversized, structured, tailored | model-off-duty quiet-luxury scandi-girl | office street-photography dinner-date | cotton | colour fit material pattern
Cropped Blazer | Modern fitted cropped blazer. | cropped, fitted, tailored | office-siren modern-preppy | office brunch dinner-date | cotton | colour material pattern
Denim Jacket | Classic oversized denim jacket. | oversized, classic, denim | downtown-girl indie-sleaze blokecore | everyday-casual travel shopping | denim | colour fit
Leather Jacket | Contemporary faux leather jacket. | edgy, layering | baddie downtown-girl indie-sleaze | night-out street-photography | faux-leather | colour fit
Bomber Jacket | Relaxed streetwear bomber jacket. | relaxed, street | streetwear sporty-chic y2k | street-photography travel everyday-casual | satin cotton | colour fit material pattern
Varsity Jacket | Retro collegiate varsity jacket. | retro, collegiate, sporty | modern-preppy streetwear blokecore | street-photography everyday-casual shopping | cotton | colour fit
Oversized Hoodie | Cozy oversized pullover hoodie. | oversized, cozy, hood | streetwear athleisure grunge | at-home everyday-casual travel | cotton | colour fit pattern
Zip-Up Hoodie | Casual zip-front hoodie. | casual, zip, hood | athleisure y2k sporty-chic | gym everyday-casual travel | cotton | colour fit pattern
Trench Coat | Elegant long lightweight trench coat. | long, elegant, classic | old-money quiet-luxury korean-casual | office travel street-photography | cotton | colour fit material pattern
Cropped Cardigan | Short fitted knitted cardigan. | cropped, fitted, soft, layering | coquette balletcore soft-girl y2k | cafe-date shopping brunch | knit | colour pattern
Windbreaker | Lightweight sporty windbreaker. | light, sporty, athletic | athleisure sporty-chic blokecore | gym travel everyday-casual | athletic-stretch-fabric | colour fit pattern
Track Jacket | Vintage-inspired athletic track jacket. | vintage, sporty, athletic, zip | blokecore sporty-chic indie-sleaze | gym street-photography everyday-casual | athletic-stretch-fabric | colour fit pattern
`,
  ),
  ...pieces(
    "sets",
    `
Linen Co-ord | Coordinated linen blouse and shorts. | summer, light, shorts | coastal-girl old-money | beach-vacation brunch travel | linen | colour fit pattern
Knit Co-ord | Matching knitted top and skirt. | soft, skirt | korean-casual soft-girl quiet-luxury | cafe-date brunch shopping | knit | colour fit pattern
Casual Co-ord | Coordinated casual top and trousers. | casual, trousers | clean-girl scandi-girl | everyday-casual travel shopping | cotton | colour fit material pattern
Athletic Set | Matching athletic top and leggings. | athletic, sporty, fitted, leggings | athleisure sporty-chic | gym travel content-creation | athletic-stretch-fabric | colour pattern
Lounge Set | Comfortable matching oversized top and shorts. | oversized, cozy, shorts | athleisure clean-girl | at-home travel | cotton | colour fit material pattern
Tailored Set | Coordinated blazer and tailored trousers. | tailored, suit, structured | office-siren old-money quiet-luxury | office formal-event | cotton | colour fit material pattern
Beach Set | Matching lightweight tropical vacation outfit. | summer, light, tropical | tropical-chic coastal-girl | beach-vacation travel | cotton linen | colour fit material pattern
Denim Set | Coordinated denim jacket and denim bottoms. | denim, casual | y2k downtown-girl indie-sleaze | street-photography shopping everyday-casual | denim | colour fit
Pajama Set | Coordinated soft cotton sleepwear, long-sleeved top and long trousers, loose and comfortable. | loose, soft, sleepwear, long sleeve | soft-girl korean-casual | at-home holiday-celebration | cotton | colour material pattern
`,
  ),
  ...pieces(
    "footwear",
    `
White Sneakers | Clean minimalist white sneakers. | sneakers, minimalist, white | clean-girl korean-casual filipina-casual model-off-duty | everyday-casual travel shopping | faux-leather | material
Retro Sneakers | Vintage-inspired athletic sneakers. | sneakers, vintage, athletic | blokecore sporty-chic y2k scandi-girl | everyday-casual gym street-photography | faux-leather | colour material
Chunky Sneakers | Contemporary chunky platform sneakers. | sneakers, chunky, platform | streetwear y2k athleisure | street-photography everyday-casual shopping | faux-leather | colour material
Ballet Flats | Delicate feminine ballet flats. | flats, delicate | balletcore soft-girl coquette | cafe-date office brunch | satin faux-leather | colour material pattern
Mary Janes | Classic strap-detail Mary Jane shoes. | flats, strap, classic | coquette balletcore modern-preppy | cafe-date shopping holiday-celebration | faux-leather | colour material
Loafers | Polished minimalist leather loafers. | flats, polished, classic | old-money modern-preppy quiet-luxury | office brunch travel | faux-leather | colour material
Ankle Boots | Contemporary leather ankle boots. | boots, autumn | downtown-girl boho-chic model-off-duty | street-photography night-out travel | faux-leather | colour material
Combat Boots | Chunky lace-up combat boots. | boots, chunky, lace-up | grunge indie-sleaze downtown-girl | street-photography night-out | faux-leather | colour
Strappy Sandals | Minimalist delicate strap sandals. | sandals, strap, summer | clean-girl coastal-girl boho-chic | dinner-date brunch beach-vacation | faux-leather | colour material
Platform Sandals | Contemporary platform sandals. | sandals, platform, summer | tropical-chic y2k boho-chic | beach-vacation shopping night-out | faux-leather | colour material
Kitten Heels | Elegant low kitten-heel shoes. | heels, elegant | office-siren old-money coquette | office dinner-date formal-event | faux-leather satin | colour material pattern
High Heels | Sophisticated classic high heels. | heels, evening, classic | office-siren baddie | formal-event night-out dinner-date | faux-leather satin | colour material pattern
Slides | Relaxed casual slip-on sandals. | sandals, slip-on, casual | athleisure coastal-girl filipina-casual | at-home beach-vacation everyday-casual | faux-leather | colour
`,
  ),
  ...pieces(
    "accessories",
    `
Shoulder Bag | Compact fashionable shoulder bag. | bag, compact | y2k downtown-girl | shopping night-out cafe-date | faux-leather | colour material pattern | bag
Tote Bag | Relaxed oversized canvas tote bag. | bag, canvas, large | scandi-girl korean-casual clean-girl | shopping travel office | cotton | colour pattern | bag
Crossbody Bag | Minimalist crossbody handbag. | bag, minimalist, hands-free | filipina-casual streetwear | travel shopping everyday-casual | faux-leather | colour material pattern | bag
Mini Handbag | Small structured fashion handbag. | bag, small, structured | office-siren quiet-luxury coquette | dinner-date formal-event night-out | faux-leather | colour material pattern | bag
Woven Bag | Natural woven straw handbag. | bag, straw, summer | coastal-girl cottagecore-aesthetic tropical-chic boho-chic | beach-vacation brunch travel | | | bag
Gold Hoop Earrings | Minimalist gold hoop earrings. | jewelry, gold, earrings | clean-girl baddie filipina-casual | everyday-casual night-out brunch | | | ears
Layered Necklace | Delicate layered necklaces. | jewelry, necklace, layering | boho-chic soft-girl baddie | brunch dinner-date content-creation | | | neck
Pearl Necklace | Elegant understated pearl necklace. | jewelry, necklace, pearl, classic | old-money modern-preppy coquette | formal-event office holiday-celebration | | | neck
Hair Ribbon | Delicate decorative hair ribbon. | hair, ribbon, romantic | coquette balletcore soft-girl | cafe-date holiday-celebration content-creation | satin | colour material pattern | hair
Claw Clip | Minimalist hair claw clip. | hair, clip, minimalist | clean-girl korean-casual y2k | everyday-casual at-home office | | colour | hair
Baseball Cap | Casual athletic baseball cap. | hat, cap, sporty | streetwear y2k sporty-chic blokecore | everyday-casual gym travel | cotton | colour material pattern | hat
Bucket Hat | Relaxed contemporary bucket hat. | hat, relaxed, street | streetwear scandi-girl tropical-chic | beach-vacation street-photography travel | cotton | colour material pattern | hat
Sunglasses | Fashionable minimalist sunglasses. | glasses, sun, summer | model-off-duty y2k indie-sleaze coastal-girl | beach-vacation street-photography travel shopping | | colour | glasses
Reading Glasses | Slim rectangular fashion glasses. | glasses, slim | office-siren | office at-home cafe-date | | colour | glasses
Headband | Simple feminine fabric headband. | hair, fabric | modern-preppy soft-girl | cafe-date brunch everyday-casual | cotton | colour material pattern | hair
Wristwatch | Elegant minimalist wristwatch. | jewelry, watch, elegant | old-money quiet-luxury clean-girl | office formal-event everyday-casual | | colour | wrist
Bracelet | Delicate understated bracelet. | jewelry, delicate | clean-girl soft-girl boho-chic | brunch dinner-date everyday-casual | | | wrist
Belt | Classic minimalist leather belt. | leather, classic | y2k model-off-duty downtown-girl | everyday-casual office shopping | faux-leather | colour material pattern | waist
`,
  ),
].map((i) => ({ ...i, aesthetics: i.aesthetics.map((x) => (x === "cottagecore" ? "cottagecore-aesthetic" : x)) }));

// ---- Outfits -------------------------------------------------------------------------------

export interface SeedOutfit {
  id: string;
  kind: "aesthetic" | "outfit";
  name: string;
  /** The heading it is listed under. */
  group_name: string;
  prompt: string;
  tags: string[];
  occasions: string[];
  /** A sample image in web/public. */
  sample: string | null;
}

/** Columns: name | prompt | tags | occasions */
const AESTHETICS: SeedOutfit[] = `
Clean Girl | Minimalist fitted ribbed tank top, tailored wide-leg trousers, delicate gold jewelry, neutral cream and beige color palette, polished everyday styling. | minimalist, neutral, polished | everyday-casual cafe-date brunch
Coquette | Soft pink knit cardigan, lace-trimmed camisole, pleated mini skirt, delicate ribbon accessories, romantic pastel styling. | pink, romantic, ribbon, pastel | cafe-date brunch content-creation
Y2K | Fitted baby tee, relaxed low-rise baggy jeans, small shoulder bag, retro sunglasses, playful early-2000s styling. | retro, 2000s, playful | shopping everyday-casual street-photography
Korean Casual | Oversized cardigan, simple fitted inner top, high-waisted straight-leg jeans, minimalist sneakers, soft neutral Korean street fashion. | korean, neutral, soft | cafe-date everyday-casual shopping
Old Money | Tailored linen trousers, elegant button-down blouse, understated gold jewelry, leather loafers, refined cream and navy color palette. | elegant, classic, refined | brunch travel office
Streetwear | Oversized graphic t-shirt, loose cargo pants, chunky sneakers, urban streetwear accessories, relaxed contemporary silhouette. | street, oversized, urban | street-photography everyday-casual shopping
Soft Girl | Pastel knit cardigan, floral skirt, delicate jewelry, ballet flats, feminine and playful soft pastel styling. | pastel, feminine, floral | cafe-date brunch content-creation
Blokecore | Vintage football jersey, loose-fitting denim jeans, retro athletic sneakers, sporty street-fashion styling. | sporty, football, retro | street-photography everyday-casual
Modern Preppy | Argyle knit sweater, collared shirt, pleated skirt, ankle socks, classic loafers, contemporary collegiate styling. | collegiate, argyle, classic | cafe-date office shopping
Office Siren | Fitted button-down blouse, tailored pencil skirt, slim rectangular glasses, elegant heels, sophisticated office-inspired styling. | office, tailored, glasses | office dinner-date
Athleisure | Coordinated athletic top and high-waisted leggings, lightweight zip-up jacket, clean running sneakers, contemporary off-duty styling. | athletic, sporty, comfortable | gym travel everyday-casual
Cottagecore | Floral sundress, puff sleeves, lightweight natural fabrics, woven handbag, delicate countryside-inspired styling. | floral, countryside, romantic | brunch travel content-creation
Baddie | Fitted bodysuit, high-waisted wide-leg trousers, cropped faux leather jacket, statement jewelry, confident contemporary styling. | confident, statement, leather | night-out content-creation
Scandi Girl | Colorful striped knitwear, relaxed trousers, playful layered accessories, comfortable sneakers, contemporary Copenhagen street fashion. | colorful, striped, copenhagen | everyday-casual street-photography shopping
Coastal Girl | Lightweight white linen blouse, relaxed linen shorts, woven straw accessories, flat sandals, breezy coastal styling. | linen, beach, summer | beach-vacation brunch travel
Quiet Luxury | Premium-looking minimalist knitwear, tailored trousers, structured handbag, understated accessories, monochromatic neutral styling. | minimalist, neutral, refined | office dinner-date travel
Indie Sleaze | Vintage graphic tee, distressed denim, oversized leather jacket, statement sunglasses, nostalgic alternative street fashion. | vintage, alternative, leather | night-out street-photography
Balletcore | Wrap knit cardigan, soft flowing skirt, ballet flats, delicate ribbons, blush pink and ivory color palette. | ballet, ribbon, pink | cafe-date content-creation brunch
Downtown Girl | Vintage band-inspired tee, dark straight-leg jeans, oversized leather jacket, casual shoulder bag, effortless urban styling. | urban, vintage, leather | shopping street-photography everyday-casual
Boho Chic | Flowing embroidered blouse, layered maxi skirt, woven accessories, earthy tones, relaxed bohemian styling. | bohemian, embroidered, earthy | travel beach-vacation brunch
Model Off-Duty | Simple fitted white tank top, relaxed straight-leg jeans, oversized blazer, understated sunglasses, effortless fashion-model street style. | effortless, blazer, white | street-photography travel shopping
Sporty Chic | Fitted athletic top, relaxed track pants, retro sneakers, lightweight sports jacket, fashionable casual sportswear. | sporty, athletic, track | gym everyday-casual travel
Grunge | Oversized plaid flannel shirt, distressed denim, dark fitted inner top, chunky boots, alternative streetwear styling. | plaid, flannel, alternative | street-photography night-out
Tropical Chic | Colorful tropical-print blouse, high-waisted shorts, lightweight fabrics, woven accessories, contemporary tropical vacation styling. | tropical, colorful, summer | beach-vacation travel holiday-celebration
Filipina Casual | Lightweight fitted blouse, high-waisted denim shorts, comfortable sneakers, minimal accessories, modern Filipino urban casual styling. | filipino, light, denim | everyday-casual shopping cafe-date
`
  .trim()
  .split("\n")
  .map((line) => {
    const [name, prompt, tags, occasions] = line.split("|").map((c) => c.trim());
    // "cottagecore" was already an outfit's id, saved on drafts and posts, so the aesthetic takes another.
    const id = slug(name!) === "cottagecore" ? "cottagecore-aesthetic" : slug(name!);
    return { id, kind: "aesthetic", name: name!, group_name: "Aesthetics", prompt: prompt!, tags: list(tags!), occasions: words(occasions!), sample: null };
  });

/** The 40 outfits from before the catalog. Drafts and posts store these ids, so they never change. */
const o = (id: string, group_name: string, name: string, prompt: string, occasions: string, tags = ""): SeedOutfit => ({
  id,
  kind: "outfit",
  name,
  group_name,
  prompt,
  tags: list(tags),
  occasions: words(occasions),
  sample: `/presets/outfit/${id}.jpg`,
});
export const LEGACY_OUTFITS: SeedOutfit[] = [
  o("white-tee-jeans", "Casual", "White tee & jeans", "Fitted white cotton T-shirt, straight blue jeans, white sneakers.", "everyday-casual shopping cafe-date"),
  o("hoodie-leggings", "Casual", "Hoodie & leggings", "Oversized hoodie, black leggings, chunky trainers.", "everyday-casual travel at-home"),
  o("knit-sweater-jeans", "Casual", "Knit sweater & jeans", "Chunky knit sweater, light-wash jeans, ankle boots.", "everyday-casual cafe-date"),
  o("denim-on-denim", "Casual", "Denim on denim", "Denim jacket over a white tee, matching jeans, white sneakers.", "everyday-casual street-photography"),
  o("overalls-striped-tee", "Casual", "Overalls & tee", "Denim overalls over a striped long-sleeve tee, canvas shoes.", "everyday-casual travel"),
  o("bomber-cargos", "Street", "Bomber & cargos", "Bomber jacket, plain tee, wide cargo trousers, chunky sneakers.", "street-photography shopping"),
  o("leather-jacket", "Street", "Leather jacket", "Black leather jacket, graphic tee, black jeans, boots.", "street-photography night-out"),
  o("varsity-pleats", "Street", "Varsity & pleats", "Varsity jacket, white tee, pleated skirt, knee socks, loafers.", "street-photography shopping"),
  o("oversized-shirt", "Street", "Oversized shirt", "Open oversized checked shirt over a tee, baggy jeans, cap.", "street-photography everyday-casual"),
  o("tracksuit", "Street", "Tracksuit", "Matching zip-up tracksuit, white trainers, small crossbody bag.", "travel everyday-casual gym"),
  o("blazer-trousers", "Work", "Blazer & trousers", "Tailored blazer, plain top, straight trousers, loafers.", "office"),
  o("shirt-pencil-skirt", "Work", "Shirt & pencil skirt", "Crisp button-up shirt tucked into a knee-length pencil skirt, low heels.", "office"),
  o("trouser-suit", "Work", "Trouser suit", "Matching single-breasted trouser suit, simple shell top, pointed flats.", "office formal-event"),
  o("turtleneck-wide-legs", "Work", "Turtleneck & wide legs", "Fine-knit turtleneck tucked into wide-leg trousers, slim belt.", "office dinner-date"),
  o("knit-vest-shirt", "Work", "Knit vest & shirt", "Knit vest over a collared shirt, pleated trousers, loafers.", "office cafe-date"),
  o("little-black-dress", "Dressy", "Little black dress", "Knee-length black dress with short sleeves, heels, small earrings.", "dinner-date night-out formal-event"),
  o("satin-midi-dress", "Dressy", "Satin midi dress", "Satin midi dress, delicate necklace, strappy heels.", "dinner-date formal-event"),
  // Was "…gown, hair up, drop earrings.": an outfit must not change the person's hairstyle.
  o("evening-gown", "Dressy", "Evening gown", "Floor-length evening gown, drop earrings.", "formal-event holiday-celebration"),
  o("jumpsuit", "Dressy", "Jumpsuit", "Wide-leg belted jumpsuit, heels, clutch bag.", "dinner-date night-out"),
  o("sheer-blouse", "Dressy", "Sheer blouse", "Sheer organza blouse over an opaque matching top, high-waist trousers.", "dinner-date night-out"),
  o("floral-sundress", "Summer", "Floral sundress", "Floral cotton sundress to the knee, sandals, straw bag.", "beach-vacation brunch"),
  o("linen-set", "Summer", "Linen set", "Loose linen shirt and matching shorts, flat sandals.", "beach-vacation travel"),
  o("maxi-dress", "Summer", "Maxi dress", "Flowing tiered maxi dress, sandals, sun hat.", "beach-vacation brunch"),
  o("polo-tennis-skirt", "Summer", "Polo & tennis skirt", "Fitted polo shirt, pleated tennis skirt, white trainers.", "everyday-casual brunch"),
  o("beach-cover-up", "Summer", "Beach cover-up", "Long open kimono over a tank top and linen shorts, sun hat.", "beach-vacation"),
  o("trench-coat", "Cold weather", "Trench coat", "Belted trench coat, knit top, jeans, ankle boots.", "travel street-photography"),
  o("long-wool-coat", "Cold weather", "Long wool coat", "Long wool coat, turtleneck, trousers, wool scarf.", "travel office"),
  o("puffer-jacket", "Cold weather", "Puffer jacket", "Short puffer jacket, beanie, leggings, winter boots.", "travel everyday-casual"),
  o("sweater-dress", "Cold weather", "Sweater dress", "Knee-length knit sweater dress, tights, tall boots.", "cafe-date dinner-date"),
  o("shearling-jacket", "Cold weather", "Shearling jacket", "Suede shearling jacket, sweater, jeans, boots.", "travel street-photography"),
  o("matching-pyjamas", "Home & active", "Matching pyjamas", "Long-sleeve button-up pyjama set, slippers.", "at-home", "pajamas"),
  o("loungewear-set", "Home & active", "Loungewear set", "Ribbed knit top and matching wide trousers, socks.", "at-home travel"),
  o("robe-over-pyjamas", "Home & active", "Robe over pyjamas", "Soft robe tied over long pyjamas, fluffy slippers.", "at-home", "pajamas"),
  o("gym-set", "Home & active", "Gym set", "Sports top under a light zip jacket, high-waist leggings, trainers.", "gym"),
  o("yoga-layers", "Home & active", "Yoga layers", "Long-sleeve wrap top over a tank, flared yoga pants, barefoot.", "gym at-home"),
  o("modern-filipiniana", "Themed", "Modern Filipiniana", "Modern Filipiniana top with butterfly sleeves, long straight skirt.", "formal-event holiday-celebration"),
  o("vintage-seventies", "Themed", "Vintage 70s", "Printed blouse, suede waistcoat, flared trousers, platform shoes.", "street-photography content-creation"),
  o("cottagecore", "Themed", "Prairie dress", "Puff-sleeve prairie dress to mid-calf, cardigan, woven basket.", "brunch content-creation", "cottagecore"),
  o("preppy", "Themed", "Preppy", "Cable-knit jumper over the shoulders, oxford shirt, chinos, loafers.", "office brunch"),
  o("holiday-sweater", "Themed", "Holiday sweater", "Festive patterned sweater, corduroy trousers, cosy socks.", "holiday-celebration at-home"),
];

export const SEED_OUTFITS: SeedOutfit[] = [...AESTHETICS, ...LEGACY_OUTFITS];

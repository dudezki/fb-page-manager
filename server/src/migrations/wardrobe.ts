import { SEED_ATTRIBUTES, SEED_ITEMS, SEED_OUTFITS } from "../studio/wardrobeSeed.js";

/** Order in the list follows the seed; new entries go after. */
const json = (rows: object[]) => `$seed$${JSON.stringify(rows.map((r, i) => ({ ...r, sort: (i + 1) * 10 })))}$seed$::jsonb`;

/**
 * The wardrobe catalog: pieces, whole outfits (aesthetics, the earlier 40 and saved ones) and attributes, filled from
 * studio/wardrobeSeed.ts. Pieces and outfits are separate tables because their ids overlap ("trench-coat" is both).
 * Nothing is ever deleted, only archived: drafts and posts store the ids. Existing photo_posts.outfit values are untouched.
 */
export const wardrobeMigration = `
CREATE TABLE wardrobe_attributes (
  id          text PRIMARY KEY,
  kind        text NOT NULL CHECK (kind IN ('fit','material','pattern','occasion')),
  label       text NOT NULL,
  words       text NOT NULL,
  categories  text[] NOT NULL DEFAULT '{}',
  excludes    text[] NOT NULL DEFAULT '{}',
  sort        int NOT NULL,
  archived_at timestamptz
);

CREATE TABLE wardrobe_items (
  id          text PRIMARY KEY,
  name        text NOT NULL,
  category    text NOT NULL CHECK (category IN ('tops','bottoms','dresses','outerwear','sets','footwear','accessories')),
  prompt      text NOT NULL,
  tags        text[] NOT NULL DEFAULT '{}',
  aesthetics  text[] NOT NULL DEFAULT '{}',
  occasions   text[] NOT NULL DEFAULT '{}',
  materials   text[] NOT NULL DEFAULT '{}',
  can_change  text[] NOT NULL DEFAULT '{}',
  spot        text CHECK (spot IN ('bag','hat','glasses','hair','neck','ears','wrist','waist')),
  image       bytea,
  image_at    timestamptz,
  sort        int NOT NULL,
  archived_at timestamptz,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT wardrobe_items_spot CHECK ((category = 'accessories') = (spot IS NOT NULL))
);

CREATE TABLE wardrobe_outfits (
  id          text PRIMARY KEY,
  kind        text NOT NULL CHECK (kind IN ('aesthetic','outfit','saved')),
  name        text NOT NULL,
  group_name  text NOT NULL,
  prompt      text,
  -- A saved outfit's pieces: {"pieces": [{"id", "colour"?, "fit"?, "material"?, "pattern"?}], "layered": bool}
  custom      jsonb,
  occasion    text REFERENCES wardrobe_attributes(id),
  tags        text[] NOT NULL DEFAULT '{}',
  occasions   text[] NOT NULL DEFAULT '{}',
  sample      text,
  image       bytea,
  image_at    timestamptz,
  sort        int NOT NULL,
  archived_at timestamptz,
  created_by  uuid REFERENCES users(id) ON DELETE SET NULL,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT wardrobe_outfits_content CHECK ((kind = 'saved') = (custom IS NOT NULL) AND (kind = 'saved') = (prompt IS NULL))
);
CREATE UNIQUE INDEX wardrobe_saved_name ON wardrobe_outfits (lower(name)) WHERE kind = 'saved' AND archived_at IS NULL;

INSERT INTO wardrobe_attributes (id, kind, label, words, categories, excludes, sort)
SELECT id, kind, label, words, categories, excludes, sort
FROM jsonb_to_recordset(${json(SEED_ATTRIBUTES)}) AS s(id text, kind text, label text, words text, categories text[], excludes text[], sort int);

INSERT INTO wardrobe_items (id, name, category, prompt, tags, aesthetics, occasions, materials, can_change, spot, sort)
SELECT id, name, category, prompt, tags, aesthetics, occasions, materials, can_change, spot, sort
FROM jsonb_to_recordset(${json(SEED_ITEMS)})
  AS s(id text, name text, category text, prompt text, tags text[], aesthetics text[], occasions text[], materials text[], can_change text[], spot text, sort int);

INSERT INTO wardrobe_outfits (id, kind, name, group_name, prompt, tags, occasions, sample, sort)
SELECT id, kind, name, group_name, prompt, tags, occasions, sample, sort
FROM jsonb_to_recordset(${json(SEED_OUTFITS)}) AS s(id text, kind text, name text, group_name text, prompt text, tags text[], occasions text[], sample text, sort int);

-- What a photo post wears: a whole outfit (the outfit column, as before) or a custom one, for an occasion.
ALTER TABLE photo_posts
  ADD COLUMN outfit_custom jsonb,
  ADD COLUMN outfit_occasion text;
`;

import { SEED_HAIR } from "../studio/hairSeed.js";

/**
 * Hairstyles for photos, filled from studio/hairSeed.ts, and the one a photo post uses. Like the rest of the wardrobe,
 * a style is archived and never deleted, because drafts and posts store its id. Existing posts keep no hairstyle.
 */
export const hairMigration = `
CREATE TABLE wardrobe_hair (
  id          text PRIMARY KEY,
  name        text NOT NULL,
  group_name  text NOT NULL,
  prompt      text NOT NULL,
  tags        text[] NOT NULL DEFAULT '{}',
  can_change  text[] NOT NULL DEFAULT '{}',
  sample      text,
  image       bytea,
  image_at    timestamptz,
  sort        int NOT NULL,
  archived_at timestamptz,
  updated_at  timestamptz NOT NULL DEFAULT now()
);

INSERT INTO wardrobe_hair (id, name, group_name, prompt, tags, can_change, sample, sort)
SELECT id, name, group_name, prompt, tags, can_change, sample, sort
FROM jsonb_to_recordset($seed$${JSON.stringify(SEED_HAIR.map((h, i) => ({ ...h, sort: (i + 1) * 10 })))}$seed$::jsonb)
  AS s(id text, name text, group_name text, prompt text, tags text[], can_change text[], sample text, sort int);

ALTER TABLE photo_posts
  ADD COLUMN hair text,
  ADD COLUMN hair_colour text,
  ADD COLUMN hair_bangs text;
`;

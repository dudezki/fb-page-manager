/**
 * Photo setups (Figma 80, 81). `ai_images.setup` is what was picked for a photo, so it can be used again; photos made
 * before this have none and are read back from their prompt (studio/setup.ts). `photo_presets` holds the shots, moods
 * and places a workspace adds from its own photos; its outfits and hairstyles are rows of the wardrobe tables.
 * Entries are archived, never deleted: drafts, posts and setups store their ids. Safe to run again.
 */
export const photoSetupMigration = `
ALTER TABLE ai_images ADD COLUMN IF NOT EXISTS setup jsonb;

CREATE TABLE IF NOT EXISTS photo_presets (
  id           text PRIMARY KEY,
  workspace_id uuid NOT NULL REFERENCES workspaces(id),
  kind         text NOT NULL CHECK (kind IN ('shot','mood','place')),
  name         text NOT NULL,
  prompt       text NOT NULL,
  image        bytea NOT NULL,
  created_by   uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  archived_at  timestamptz
);
CREATE INDEX IF NOT EXISTS photo_presets_workspace ON photo_presets (workspace_id, kind);
`;

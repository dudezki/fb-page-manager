/**
 * Text posts (concept 77): a post can be a status update with no photo. Every existing post is a photo post.
 * "Add a photo" in the editor turns a text draft into a photo draft by changing its kind.
 * Listed twice in db.ts, so it must be safe to run again.
 */
export const textPostsMigration = `
ALTER TABLE photo_posts ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'photo' CHECK (kind IN ('photo', 'text'));
`;

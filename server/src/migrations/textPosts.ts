/**
 * Text posts (concept 77): a post can be a status update with no photo. Every existing post is a photo post.
 * "Add a photo" in the editor turns a text draft into a photo draft by changing its kind.
 */
export const textPostsMigration = `
ALTER TABLE photo_posts ADD COLUMN kind text NOT NULL DEFAULT 'photo' CHECK (kind IN ('photo', 'text'));
`;

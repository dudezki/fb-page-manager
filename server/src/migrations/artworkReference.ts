/** Thumbnail artwork made with a reference photo or a character: how many images went with the prompt. The photo itself isn't kept. */
export const artworkReferenceMigration = `
ALTER TABLE video_artwork ADD COLUMN IF NOT EXISTS refs_used integer NOT NULL DEFAULT 0;
`;

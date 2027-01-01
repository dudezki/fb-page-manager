/**
 * A video an AI app sends can bring its thumbnail along: the picture gets a link of its own and is put on the movie when
 * the upload is finished. Only adds columns, so the version still running is not affected.
 */
export const aiUploadThumbnailMigration = `
ALTER TABLE ai_uploads ADD COLUMN IF NOT EXISTS thumb_path text;
ALTER TABLE ai_uploads ADD COLUMN IF NOT EXISTS thumb_name text;
ALTER TABLE ai_uploads ADD COLUMN IF NOT EXISTS thumb_bytes bigint;
`;

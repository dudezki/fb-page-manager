/**
 * Sending a movie to YouTube without posting it on Facebook: `alone` marks such an upload, and `file_path` holds the file
 * that was approved. Only adds a column, so the version still running leaves these uploads waiting.
 */
export const youtubeAloneMigration = `
ALTER TABLE youtube_uploads ADD COLUMN IF NOT EXISTS alone boolean NOT NULL DEFAULT false;
`;

/**
 * Large files an AI app sends straight to private storage with a signed link. One becomes a movie in Uploads once it has
 * arrived. No links to other tables: a row outlives them until its file is deleted. Only adds a table.
 */
export const aiUploadsMigration = `
CREATE TABLE IF NOT EXISTS ai_uploads (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  connection_id uuid NOT NULL,
  workspace_id  uuid NOT NULL,
  page_id       text NOT NULL,
  path          text NOT NULL,
  title         text NOT NULL,
  file_name     text NOT NULL,
  format        text NOT NULL CHECK (format IN ('reel','video')),
  bytes         bigint NOT NULL,
  batch_id      text, -- the movie it became
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ai_uploads_age ON ai_uploads (created_at);
`;

/** Images can be sent the same way. Only allows one more value; no row changes. */
export const aiImageUploadsMigration = `
ALTER TABLE ai_uploads DROP CONSTRAINT IF EXISTS ai_uploads_format_check;
ALTER TABLE ai_uploads ADD CONSTRAINT ai_uploads_format_check CHECK (format IN ('reel','video','image'));
`;

/**
 * Sending a video to YouTube after it was posted. An upload can now belong to a video on Facebook that has no movie
 * here, and take Facebook's copy or a file uploaded for it alone. The version still running only touches uploads that
 * have a movie, so it leaves the new ones waiting.
 */
export const youtubeLaterMigration = `
ALTER TABLE youtube_uploads
  ALTER COLUMN batch_id DROP NOT NULL,
  ADD COLUMN page_id     text REFERENCES pages(id) ON DELETE CASCADE, -- these two: only for one sent after posting
  ADD COLUMN fb_video_id text,
  ADD COLUMN source      text NOT NULL DEFAULT 'stored' CHECK (source IN ('stored','facebook','upload')),
  ADD COLUMN file_path   text, -- for 'upload'
  ADD COLUMN fingerprint text, -- for 'facebook': tells whether Facebook still gives the same file
  ADD COLUMN notify      boolean NOT NULL DEFAULT true, -- tell the channel's subscribers
  ADD CONSTRAINT youtube_uploads_of_a_video CHECK (batch_id IS NOT NULL OR (page_id IS NOT NULL AND fb_video_id IS NOT NULL));
CREATE UNIQUE INDEX youtube_uploads_video ON youtube_uploads (page_id, fb_video_id) WHERE fb_video_id IS NOT NULL;

-- Originals uploaded again for YouTube alone. No links to other tables: a row outlives them until its file is deleted.
CREATE TABLE youtube_files (
  path         text PRIMARY KEY,
  workspace_id uuid NOT NULL,
  page_id      text NOT NULL,
  fb_video_id  text NOT NULL,
  multipart_id text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  used_at      timestamptz
);
`;

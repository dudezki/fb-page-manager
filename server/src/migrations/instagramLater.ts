/**
 * Sending a video to Instagram after it was posted, and automatic sync. A copy can now belong to a video on Facebook that
 * has no movie here, and take Facebook's copy or a file uploaded for it alone. The version still running joins each copy
 * to its movie, so it leaves the new ones waiting.
 */
export const instagramLaterMigration = `
ALTER TABLE instagram_posts
  ALTER COLUMN batch_id DROP NOT NULL,
  ADD COLUMN page_id     text REFERENCES pages(id) ON DELETE CASCADE, -- these two: only for one sent after posting
  ADD COLUMN fb_video_id text,
  ADD COLUMN source      text NOT NULL DEFAULT 'stored' CHECK (source IN ('stored','facebook','upload')),
  ADD COLUMN file_path   text, -- for 'upload'
  ADD CONSTRAINT instagram_posts_of_a_video CHECK (batch_id IS NOT NULL OR (page_id IS NOT NULL AND fb_video_id IS NOT NULL));
CREATE UNIQUE INDEX instagram_posts_video ON instagram_posts (page_id, fb_video_id) WHERE fb_video_id IS NOT NULL;

-- Originals uploaded again for Instagram alone. No links to other tables: a row outlives them until its file is deleted.
CREATE TABLE instagram_files (
  path         text PRIMARY KEY,
  workspace_id uuid NOT NULL,
  page_id      text NOT NULL,
  fb_video_id  text NOT NULL,
  multipart_id text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  used_at      timestamptz
);

ALTER TABLE instagram_accounts
  ADD COLUMN ai_generated boolean, -- "Are your movies made or changed with AI?"; NULL until answered
  ADD COLUMN auto_sync    boolean NOT NULL DEFAULT false,
  ADD COLUMN auto_consent jsonb, -- what they agreed to, with who and when
  ADD CONSTRAINT instagram_accounts_auto_agreed CHECK (NOT auto_sync OR (auto_consent IS NOT NULL AND ai_generated IS NOT NULL));
`;

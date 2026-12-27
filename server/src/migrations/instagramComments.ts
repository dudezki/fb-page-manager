/**
 * Instagram comments in the Inbox. A thread's source can now be 'instagram' (kind 'comment', fb_id = the top-level
 * comment's id there, post_* = the Reel or photo). Each account keeps when its comments were last read, since they are
 * fetched on a timer, and what each post's comment count was then, so only posts with news are read again.
 * The version still running writes neither, so it is unaffected.
 */
export const instagramCommentsMigration = `
ALTER TABLE inbox_threads DROP CONSTRAINT IF EXISTS inbox_threads_source_check;
ALTER TABLE inbox_threads ADD CONSTRAINT inbox_threads_source_check CHECK (source IN ('facebook','youtube','instagram'));
ALTER TABLE instagram_accounts
  ADD COLUMN comments_started_at timestamptz NOT NULL DEFAULT 'epoch',
  ADD COLUMN comments_synced_at  timestamptz,
  ADD COLUMN comments_error      text,
  ADD COLUMN comments_allowed    boolean, -- the token has instagram_manage_comments; NULL until asked
  ADD COLUMN comments_seen       jsonb NOT NULL DEFAULT '{}'; -- by post: its comment count and when it was read
`;

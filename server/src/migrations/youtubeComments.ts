/**
 * YouTube comments in the Inbox. A thread says where it came from, so a Page's channel comments sit beside its
 * Facebook ones (kind 'comment', fb_id = the top-level comment's id at YouTube, post_* = the video). Each channel
 * keeps when its comments were last read, since YouTube sends no notice and they are fetched on a timer.
 * Add-only with defaults: the version still running is unaffected.
 */
export const youtubeCommentsMigration = `
ALTER TABLE inbox_threads ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'facebook' CHECK (source IN ('facebook','youtube'));
ALTER TABLE youtube_channels
  ADD COLUMN IF NOT EXISTS comments_started_at timestamptz NOT NULL DEFAULT 'epoch',
  ADD COLUMN IF NOT EXISTS comments_synced_at timestamptz,
  ADD COLUMN IF NOT EXISTS comments_error text;
`;

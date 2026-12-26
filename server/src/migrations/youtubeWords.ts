/**
 * Title, description, hashtags and tags that AI wrote for a video on its way to YouTube, so each video is paid for once.
 * `next` is a changed version the person hasn't kept yet. Tags go up with the video.
 */
export const youtubeWordsMigration = `
CREATE TABLE youtube_words (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  page_id      text NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  batch_id     text REFERENCES batches(id) ON DELETE CASCADE,
  fb_video_id  text,
  words        jsonb,
  next         jsonb,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT youtube_words_of_one CHECK ((batch_id IS NULL) <> (fb_video_id IS NULL))
);
CREATE UNIQUE INDEX youtube_words_movie ON youtube_words (page_id, batch_id) WHERE batch_id IS NOT NULL;
CREATE UNIQUE INDEX youtube_words_video ON youtube_words (page_id, fb_video_id) WHERE fb_video_id IS NOT NULL;
ALTER TABLE youtube_uploads ADD COLUMN tags text[] NOT NULL DEFAULT '{}';
`;

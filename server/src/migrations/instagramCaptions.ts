/**
 * The Instagram caption AI wrote for a video, so opening it again costs nothing. `next` is a version the person hasn't
 * kept yet. Only adds a table, so the version still running is unaffected. Nothing in it comes from Instagram.
 */
export const instagramCaptionsMigration = `
CREATE TABLE instagram_captions (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  page_id      text NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  batch_id     text REFERENCES batches(id) ON DELETE CASCADE,
  fb_video_id  text,
  words        jsonb,
  next         jsonb,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT instagram_captions_of_one CHECK ((batch_id IS NULL) <> (fb_video_id IS NULL))
);
CREATE UNIQUE INDEX instagram_captions_movie ON instagram_captions (page_id, batch_id) WHERE batch_id IS NOT NULL;
CREATE UNIQUE INDEX instagram_captions_video ON instagram_captions (page_id, fb_video_id) WHERE fb_video_id IS NOT NULL;
`;

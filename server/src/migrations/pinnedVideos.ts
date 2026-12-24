/**
 * Videos pinned to the top of Content › Published (Figma 78). They belong to the Page and exist in this app only.
 * `kind` is the list a video is pinned in: Facebook's Videos list has the Reels in it too, and each list keeps its own.
 */
export const pinnedVideosMigration = `
CREATE TABLE IF NOT EXISTS pinned_videos (
  page_id   text NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  kind      text NOT NULL CHECK (kind IN ('video','reel')),
  video_id  text NOT NULL,
  pinned_by uuid REFERENCES users(id) ON DELETE SET NULL,
  pinned_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (page_id, kind, video_id)
);
`;

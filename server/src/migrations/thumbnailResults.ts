/**
 * Thumbnail results (Figma 73). Facebook gives only a video's running total of views, so each sync saves it; the
 * difference between two totals is what was watched in between. Every thumbnail changed in this app is noted with a
 * private copy of the one it replaced. Only adds tables, so the version still running is unaffected.
 */
export const thumbnailResultsMigration = `
CREATE TABLE video_views (
  video_id text NOT NULL,
  page_id  text NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  -- Reels and videos are counted by different Facebook metrics: totals of one are never compared with the other's.
  format   text NOT NULL CHECK (format IN ('reel','video')),
  at       timestamptz NOT NULL,
  views    double precision NOT NULL,
  PRIMARY KEY (video_id, at)
);
CREATE INDEX video_views_page_at ON video_views(page_id, at);

CREATE TABLE thumbnail_changes (
  id           uuid PRIMARY KEY,
  page_id      text NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  video_id     text NOT NULL,
  -- 'earlier': a replaced thumbnail was put back
  kind         text NOT NULL CHECK (kind IN ('artwork','frame_text','frame','upload','earlier')),
  artwork_id   uuid REFERENCES video_artwork(id) ON DELETE SET NULL,
  before_path  text,
  after_path   text,
  changed_by   uuid REFERENCES users(id) ON DELETE SET NULL,
  changed_at   timestamptz NOT NULL DEFAULT now(),
  -- The result, written once when it is known. The averages are views a day.
  outcome      text CHECK (outcome IN ('better','worse','same','few_views','no_before','no_peers','too_short','no_views')),
  before_avg   double precision,
  after_avg    double precision,
  expected_avg double precision,
  after_days   real
);
CREATE INDEX thumbnail_changes_page ON thumbnail_changes(page_id, changed_at DESC);
CREATE INDEX thumbnail_changes_video ON thumbnail_changes(video_id, changed_at);

-- AI artwork already in use: listed with its date. No views were saved from before it, so it can't have a result.
INSERT INTO thumbnail_changes (id, page_id, video_id, kind, artwork_id, changed_by, changed_at, outcome)
  SELECT gen_random_uuid(), page_id, video_id, 'artwork', id, created_by, applied_at, 'no_before'
  FROM video_artwork WHERE applied_at IS NOT NULL AND video_id IS NOT NULL;
`;

/**
 * One list for Facebook, YouTube and Instagram, stage 1: each piece of content once, with a row for every copy of it on
 * a platform. See content/items.ts and docs/content-items.md. Only adds tables, so the version still running is
 * unaffected; each statement is safe to run again.
 *
 * A YouTube or Instagram copy hangs off the channel or account it was read from, so disconnecting either removes what
 * was stored about its videos and posts with it. Nothing secret is stored.
 */
export const contentItemsMigration = `
CREATE TABLE IF NOT EXISTS content_items (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id  uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  page_id       text NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  kind          text NOT NULL CHECK (kind IN ('video','photo')),
  -- The two things that tie copies together for certain: the movie in this app, and the video on the Page.
  batch_id      text REFERENCES batches(id) ON DELETE SET NULL,
  fb_video_id   text,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS content_items_batch ON content_items (batch_id) WHERE batch_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS content_items_video ON content_items (page_id, fb_video_id) WHERE fb_video_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS content_items_page ON content_items (page_id);

CREATE TABLE IF NOT EXISTS content_copies (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id  uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  item_id       uuid NOT NULL REFERENCES content_items(id) ON DELETE CASCADE,
  page_id       text NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  platform      text NOT NULL CHECK (platform IN ('facebook','youtube','instagram')),
  external_id   text NOT NULL, -- the platform's own id
  channel_ref   uuid REFERENCES youtube_channels(id) ON DELETE CASCADE,
  account_ref   uuid REFERENCES instagram_accounts(id) ON DELETE CASCADE,
  kind          text NOT NULL CHECK (kind IN ('reel','video','short','photo')),
  title         text,
  permalink     text,
  thumbnail_url text, -- Facebook's and Instagram's links expire; good until the next read at most
  duration_sec  real,
  published_at  timestamptz,
  views         bigint, -- NULL where the platform gave no number
  likes         bigint,
  comments      bigint,
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at  timestamptz NOT NULL DEFAULT now(),
  gone_at       timestamptz, -- a whole list was read and this was no longer in it
  UNIQUE (page_id, platform, external_id),
  CHECK ((platform = 'youtube') = (channel_ref IS NOT NULL)),
  CHECK ((platform = 'instagram') = (account_ref IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS content_copies_item ON content_copies (item_id);

-- When each Page's lists were last read, and what came of it. The Page that waited longest goes first.
CREATE TABLE IF NOT EXISTS content_sync (
  page_id       text PRIMARY KEY REFERENCES pages(id) ON DELETE CASCADE,
  workspace_id  uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  tried_at      timestamptz NOT NULL DEFAULT now(),
  synced_at     timestamptz,
  result        jsonb
);
`;

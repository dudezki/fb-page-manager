/**
 * A Page's YouTube twin: the channel new videos also go to, the sign-ins at Google that are under way, and the uploads.
 * See youtube/. Only adds tables, so the version still running is unaffected.
 *
 * Google's tokens and upload addresses are stored encrypted, the sign-in's `state` as a hash. Removing a channel removes
 * everything stored about it: Google wants that done within 7 days of disconnecting.
 */
export const youtubeMigration = `
CREATE TABLE IF NOT EXISTS youtube_channels (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id      uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  page_id           text NOT NULL UNIQUE REFERENCES pages(id) ON DELETE CASCADE,
  channel_id        text NOT NULL UNIQUE,
  title             text NOT NULL,
  handle            text,
  picture_url       text,
  refresh_token_enc text, -- NULL once Google refuses it
  visibility        text NOT NULL DEFAULT 'private' CHECK (visibility IN ('private','unlisted','public')),
  made_for_kids     boolean, -- NULL until the person answers; never assumed
  synthetic_media   boolean,
  auto_sync         boolean NOT NULL DEFAULT false,
  auto_consent      jsonb, -- who agreed to automatic sync, when, and to exactly what
  connected_by      uuid REFERENCES users(id) ON DELETE SET NULL,
  connected_at      timestamptz NOT NULL DEFAULT now(),
  checked_at        timestamptz NOT NULL DEFAULT now(),
  tried_at          timestamptz NOT NULL DEFAULT now(),
  lost_at           timestamptz, -- when Google refused the token
  CHECK (NOT auto_sync OR (auto_consent IS NOT NULL AND made_for_kids IS NOT NULL AND synthetic_media IS NOT NULL))
);

CREATE TABLE IF NOT EXISTS youtube_connect_attempts (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  state_hash        text NOT NULL UNIQUE,
  verifier_enc      text NOT NULL,
  user_id           uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  workspace_id      uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  page_id           text NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  expires_at        timestamptz NOT NULL,
  used_at           timestamptz,
  channel           jsonb, -- set when Google came back; waits for the person to confirm it
  refresh_token_enc text
);

CREATE TABLE IF NOT EXISTS youtube_uploads (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id    uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  channel_ref     uuid NOT NULL REFERENCES youtube_channels(id) ON DELETE CASCADE,
  batch_id        text NOT NULL UNIQUE REFERENCES batches(id) ON DELETE CASCADE, -- one movie goes up once
  title           text NOT NULL,
  description     text NOT NULL,
  visibility      text NOT NULL CHECK (visibility IN ('private','unlisted','public')),
  made_for_kids   boolean NOT NULL,
  synthetic_media boolean NOT NULL,
  publish_at      timestamptz,
  automatic       boolean NOT NULL DEFAULT false,
  approved_by     uuid REFERENCES users(id) ON DELETE SET NULL,
  approved_at     timestamptz NOT NULL DEFAULT now(),
  status          text NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting','queued','uploading','processing','done','failed','refused','cancelled')),
  upload_url_enc  text,
  bytes_total     bigint,
  bytes_sent      bigint NOT NULL DEFAULT 0,
  last_part_sent  boolean NOT NULL DEFAULT false,
  youtube_id      text,
  attempts        integer NOT NULL DEFAULT 0,
  next_try_at     timestamptz NOT NULL DEFAULT now(),
  lease_id        uuid,
  lease_until     timestamptz,
  keep_until      timestamptz NOT NULL, -- the stored file is deleted after this, sent or not
  note            text, -- why it waits, or what didn't work although the video is up
  error           text,
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS youtube_uploads_due ON youtube_uploads (next_try_at) WHERE status IN ('waiting','queued','uploading','processing');
CREATE INDEX IF NOT EXISTS youtube_uploads_channel ON youtube_uploads (channel_ref);

-- Uploads started per day (Pacific time, as Google counts). Kept apart from the uploads, so disconnecting doesn't give any back.
CREATE TABLE IF NOT EXISTS youtube_daily_use (
  day          date NOT NULL,
  workspace_id uuid NOT NULL,
  uploads      integer NOT NULL,
  PRIMARY KEY (day, workspace_id)
);
`;

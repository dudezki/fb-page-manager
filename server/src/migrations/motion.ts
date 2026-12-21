/**
 * Motion videos: a saved character moved like a clip of a real person (Kling motion control through Vercel AI
 * Gateway). Appended to the migration list in db.ts; keep this file free of imports so db.ts can load it.
 *
 * One row per attempt. `draft` while the clip uploads; `running` once Kling has the job; then `done`, `failed` or
 * `stopped`. `saved` when the result became an upload (batch_id), `deleted` when it was thrown away.
 * The clip is footage of a real person, so it is deleted from storage 7 days after the attempt ends (clip_path null).
 */
export const motionMigration = `
CREATE TABLE motion_videos (
  id              uuid PRIMARY KEY,
  page_id         text NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  character_id    uuid REFERENCES characters(id) ON DELETE SET NULL,
  image_id        uuid REFERENCES ai_images(id) ON DELETE SET NULL,
  title           text NOT NULL DEFAULT '',
  format          text NOT NULL DEFAULT 'reel' CHECK (format IN ('reel','video')),
  prompt          text NOT NULL DEFAULT '',
  orientation     text NOT NULL DEFAULT 'video' CHECK (orientation IN ('video','image')),
  keep_sound      boolean NOT NULL DEFAULT true,
  mode            text NOT NULL DEFAULT 'std' CHECK (mode IN ('std','pro')),
  clip_path       text,
  clip_name       text NOT NULL DEFAULT '',
  clip_bytes      bigint,
  clip_sec        real,
  clip_width      int,
  clip_height     int,
  status          text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','running','done','failed','stopped','saved','deleted')),
  model           text NOT NULL DEFAULT 'klingai/kling-v3.0-motion-control',
  operation       jsonb,
  job_id          text,
  webhook_secret  text,
  checked_at      timestamptz,
  error           text,
  result_path     text,
  result_bytes    bigint,
  est_cost_usd    numeric(10,4),
  cost_usd        numeric(10,4),
  batch_id        text REFERENCES batches(id) ON DELETE SET NULL,
  created_by      uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  started_at      timestamptz,
  finished_at     timestamptz
);
CREATE INDEX motion_videos_page ON motion_videos (page_id, created_at DESC);
CREATE INDEX motion_videos_running ON motion_videos (status) WHERE status = 'running';
`;

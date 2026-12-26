/**
 * A movie's copy on the Page's Instagram account, as the person approved it with its Facebook post. See instagram/plan.ts
 * and instagram/post.ts. Only adds a table, so the version still running is unaffected.
 *
 * Nothing secret is stored: the Page's own token posts it. Disconnecting the account deletes its rows.
 */
export const instagramPostsMigration = `
CREATE TABLE IF NOT EXISTS instagram_posts (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id  uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  account_ref   uuid NOT NULL REFERENCES instagram_accounts(id) ON DELETE CASCADE,
  batch_id      text NOT NULL UNIQUE REFERENCES batches(id) ON DELETE CASCADE, -- one movie goes up once
  caption       text NOT NULL,
  ai_generated  boolean NOT NULL,
  publish_at    timestamptz, -- Instagram has no "post later": the app posts it at this time
  approved_by   uuid REFERENCES users(id) ON DELETE SET NULL,
  approved_at   timestamptz NOT NULL DEFAULT now(),
  status        text NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting','uploading','processing','done','failed','refused','cancelled')),
  container_id  text, -- Instagram's container for the upload; it expires after 24 hours
  publishing    boolean NOT NULL DEFAULT false, -- Instagram was asked to publish, so it may be up even if no answer came
  media_id      text,
  permalink     text,
  attempts      integer NOT NULL DEFAULT 0,
  next_try_at   timestamptz NOT NULL DEFAULT now(),
  lease_id      uuid,
  lease_until   timestamptz,
  keep_until    timestamptz NOT NULL, -- the stored file is deleted after this, sent or not
  note          text, -- why it waits, or what didn't work although the Reel is up
  error         text,
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS instagram_posts_due ON instagram_posts (next_try_at) WHERE status IN ('waiting','uploading','processing');
CREATE INDEX IF NOT EXISTS instagram_posts_account ON instagram_posts (account_ref);
`;

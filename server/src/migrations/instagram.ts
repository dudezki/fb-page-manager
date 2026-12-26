/**
 * A Page's Instagram twin: the Instagram professional account linked to the Page on Facebook. See instagram/.
 * Only adds a table, so the version still running is unaffected.
 *
 * Nothing secret is stored: the account is reached with the Page's own token. Removing the row removes everything the
 * app keeps about the account.
 */
export const instagramMigration = `
CREATE TABLE IF NOT EXISTS instagram_accounts (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id  uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  page_id       text NOT NULL UNIQUE REFERENCES pages(id) ON DELETE CASCADE,
  ig_id         text NOT NULL UNIQUE, -- one account, one Page
  username      text NOT NULL,
  name          text,
  picture_url   text, -- Instagram's link; it expires, so each check fetches it again
  followers     integer,
  posts_used    integer, -- API posts in the last 24 hours, as Instagram counts them; NULL when the token can't post
  posts_limit   integer,
  connected_by  uuid REFERENCES users(id) ON DELETE SET NULL,
  connected_at  timestamptz NOT NULL DEFAULT now(),
  checked_at    timestamptz NOT NULL DEFAULT now(),
  tried_at      timestamptz NOT NULL DEFAULT now(),
  lost_at       timestamptz, -- when Instagram stopped answering for this account
  lost_reason   text
);
`;

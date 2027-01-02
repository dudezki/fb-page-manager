/**
 * "It's the same video" (Figma 110): a person said that a post on a platform is this movie, though the app didn't send
 * it there. The movie then counts as posted on that platform. Only adds a table; safe to run again.
 */
export const contentLinksMigration = `
CREATE TABLE IF NOT EXISTS content_links (
  workspace_id  uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  batch_id      text NOT NULL REFERENCES batches(id) ON DELETE CASCADE,
  platform      text NOT NULL CHECK (platform IN ('facebook','youtube','instagram')),
  external_id   text NOT NULL, -- the platform's own id of the post
  title         text,
  permalink     text,
  linked_by     text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (batch_id, platform)
);
`;

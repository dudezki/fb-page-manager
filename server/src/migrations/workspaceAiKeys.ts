/**
 * Workspaces, stage 3: each workspace's own AI provider keys. Only adds a table, so the version still running is unaffected.
 * `key_enc` is encrypted like Page tokens; `last4` is all the app ever shows again.
 */
export const workspaceAiKeysMigration = `
CREATE TABLE workspace_ai_keys (
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  provider     text NOT NULL CHECK (provider IN ('gateway','anthropic','ollama')),
  key_enc      text NOT NULL,
  last4        text NOT NULL CHECK (length(last4) = 4),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, provider)
);
`;

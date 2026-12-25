/**
 * AI apps (ChatGPT, Claude) that a person let into the app through the MCP endpoint, what each may do, what it did, and
 * the files it handed over. See aiApps/. Only adds tables, so the version still running is unaffected.
 *
 * Codes and tokens are stored as hashes only. `client_id` is the app's own https address (its Client ID Metadata Document).
 */
export const aiConnectionsMigration = `
CREATE TABLE IF NOT EXISTS ai_connections (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id      uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  client_id    text NOT NULL,
  client_name  text NOT NULL,
  page_ids     text[] NOT NULL,
  scopes       text[] NOT NULL,
  tools_off    text[] NOT NULL DEFAULT '{}',
  approve_in   text NOT NULL DEFAULT 'chat' CHECK (approve_in IN ('chat','app')),
  created_at   timestamptz NOT NULL DEFAULT now(),
  connected_at timestamptz,
  last_used_at timestamptz,
  revoked_at   timestamptz
);
CREATE INDEX IF NOT EXISTS ai_connections_workspace ON ai_connections (workspace_id, created_at DESC);

CREATE TABLE IF NOT EXISTS ai_auth_codes (
  code_hash      text PRIMARY KEY,
  connection_id  uuid NOT NULL REFERENCES ai_connections(id) ON DELETE CASCADE,
  redirect_uri   text NOT NULL,
  code_challenge text NOT NULL,
  expires_at     timestamptz NOT NULL,
  used_at        timestamptz
);

CREATE TABLE IF NOT EXISTS ai_tokens (
  token_hash    text PRIMARY KEY,
  connection_id uuid NOT NULL REFERENCES ai_connections(id) ON DELETE CASCADE,
  kind          text NOT NULL CHECK (kind IN ('access','refresh')),
  expires_at    timestamptz NOT NULL,
  used_at       timestamptz
);
CREATE INDEX IF NOT EXISTS ai_tokens_connection ON ai_tokens (connection_id);

CREATE TABLE IF NOT EXISTS ai_actions (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id  uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  connection_id uuid NOT NULL REFERENCES ai_connections(id) ON DELETE CASCADE,
  user_id       uuid REFERENCES users(id) ON DELETE SET NULL,
  page_id       text,
  tool          text NOT NULL,
  status        text NOT NULL CHECK (status IN ('waiting','running','done','failed','unknown','refused','declined')),
  summary       text NOT NULL DEFAULT '',
  input         jsonb NOT NULL DEFAULT '{}',
  input_hash    text,
  again         boolean NOT NULL DEFAULT false, -- the person wants the same post a second time
  result        jsonb,
  error         text,
  approved_by   uuid REFERENCES users(id) ON DELETE SET NULL,
  duration_ms   integer,
  created_at    timestamptz NOT NULL DEFAULT now(),
  expires_at    timestamptz,
  started_at    timestamptz,
  finished_at   timestamptz
);
CREATE INDEX IF NOT EXISTS ai_actions_log ON ai_actions (workspace_id, created_at DESC);
-- The same request waits once, however often an app repeats it.
CREATE UNIQUE INDEX IF NOT EXISTS ai_actions_one_waiting ON ai_actions (connection_id, input_hash) WHERE status = 'waiting';

CREATE TABLE IF NOT EXISTS ai_media (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  connection_id uuid NOT NULL REFERENCES ai_connections(id) ON DELETE CASCADE,
  workspace_id  uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  path          text NOT NULL,
  mime          text NOT NULL,
  bytes         bigint NOT NULL,
  sha256        text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  expires_at    timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS ai_media_expiry ON ai_media (expires_at);
`;

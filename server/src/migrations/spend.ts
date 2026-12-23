/**
 * AI spend ledger: one row per paid AI request, kept when the draft, character or Page it was for is deleted.
 * Motion videos are not copied here; their cost changes while they run, so the view reads motion_videos directly.
 */
export const spendMigration = `
CREATE TABLE ai_spend (
  id            uuid PRIMARY KEY,
  feature       text NOT NULL CHECK (feature IN ('photo','artwork','text')),
  what          text NOT NULL,
  model         text NOT NULL,
  page_id       text REFERENCES pages(id) ON DELETE SET NULL,
  user_id       uuid REFERENCES users(id) ON DELETE SET NULL,
  tokens_in     integer,
  tokens_out    integer,
  cost_usd      numeric(12,6),
  -- AI Gateway's id for a text request whose reply carried no cost, so the cost can be looked up later.
  generation_id text,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ai_spend_created ON ai_spend (created_at);
CREATE INDEX ai_spend_unpriced ON ai_spend (created_at) WHERE cost_usd IS NULL AND generation_id IS NOT NULL;

-- Copies of a library image carry no tokens and no cost: they were never a request.
INSERT INTO ai_spend (id, feature, what, model, page_id, user_id, tokens_in, tokens_out, cost_usd, created_at)
SELECT id, 'photo', CASE WHEN purpose = 'character' THEN 'Character photo' ELSE 'Photo' END, coalesce(model, 'unknown'), page_id, created_by, tokens_in, tokens_out, cost_usd, created_at
FROM ai_images WHERE source = 'ai' AND copied_from IS NULL AND (cost_usd IS NOT NULL OR tokens_in IS NOT NULL);
INSERT INTO ai_spend (id, feature, what, model, page_id, user_id, tokens_in, tokens_out, cost_usd, created_at)
SELECT id, 'artwork', 'Movie artwork', model, page_id, created_by, tokens_in, tokens_out, cost_usd, created_at FROM video_artwork;

CREATE VIEW ai_spend_all AS
  SELECT id, feature, what, model, page_id, user_id, cost_usd::float8 AS cost, created_at AS at FROM ai_spend
  UNION ALL
  SELECT id, 'motion', CASE WHEN title = '' THEN 'Motion video' ELSE title END, model, page_id, created_by, coalesce(cost_usd, est_cost_usd)::float8, started_at
  FROM motion_videos WHERE started_at IS NOT NULL AND status IN ('running','done','stopped','saved','deleted');
`;

/** The same view with the token counts at the end, so AI spend can total them. Motion is billed by the second and has none. */
export const spendTokensMigration = `
CREATE OR REPLACE VIEW ai_spend_all AS
  SELECT id, feature, what, model, page_id, user_id, cost_usd::float8 AS cost, created_at AS at, tokens_in, tokens_out FROM ai_spend
  UNION ALL
  SELECT id, 'motion', CASE WHEN title = '' THEN 'Motion video' ELSE title END, model, page_id, created_by, coalesce(cost_usd, est_cost_usd)::float8, started_at, NULL::integer, NULL::integer
  FROM motion_videos WHERE started_at IS NOT NULL AND status IN ('running','done','stopped','saved','deleted');
`;

/** A person's 1-5 stars for a caption the AI wrote, kept on its request so they average per model. */
export const textRatingMigration = `
ALTER TABLE ai_spend ADD COLUMN rating smallint CHECK (rating BETWEEN 1 AND 5);
CREATE INDEX ai_spend_model_rating ON ai_spend (model) WHERE rating IS NOT NULL;
`;

/** How long each AI request took, so the model picker can show real times. 0 means AI Gateway no longer knows. */
export const spendDurationMigration = `
ALTER TABLE ai_spend ADD COLUMN duration_ms integer CHECK (duration_ms >= 0);
`;

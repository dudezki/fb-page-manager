import pg from "pg";
import { attachDatabasePool } from "@vercel/functions";
import { config } from "./config.js";
import { accessRequestsMigration } from "./migrations/accessRequests.js";
import { automationMigration, automationWatchMigration } from "./migrations/automation.js";
import { hairMigration } from "./migrations/hair.js";
import { chatStyleMigration, inboxAttachmentsMigration, inboxLiveMigration, inboxMigration, savedRepliesMigration } from "./migrations/inbox.js";
import { motionMigration } from "./migrations/motion.js";
import { pageDataMigration } from "./migrations/pageData.js";
import { spendDurationMigration, spendMigration, spendTokensMigration, textRatingMigration } from "./migrations/spend.js";
import { artworkFrameMigration } from "./migrations/artworkFrame.js";
import { artworkReferenceMigration } from "./migrations/artworkReference.js";
import { aiCardsMigration } from "./migrations/aiCards.js";
import { aiLabelOffMigration } from "./migrations/aiLabelOff.js";
import { aiConnectionsMigration } from "./migrations/aiConnections.js";
import { photoSetupMigration } from "./migrations/photoSetup.js";
import { pinnedVideosMigration } from "./migrations/pinnedVideos.js";
import { thumbnailResultsMigration } from "./migrations/thumbnailResults.js";
import { wardrobeMigration } from "./migrations/wardrobe.js";
import { postAutomationMigration } from "./migrations/postAutomation.js";
import { thumbnailDefaultsMigration } from "./migrations/thumbnailDefaults.js";
import { weekPlanMigration } from "./migrations/weekPlan.js";
import { workspaceAiKeysMigration } from "./migrations/workspaceAiKeys.js";
import { workspaceIsolationMigration } from "./migrations/workspaceIsolation.js";
import { textPostsMigration } from "./migrations/textPosts.js";
import { workspacesMigration } from "./migrations/workspaces.js";
import { youtubeMigration } from "./migrations/youtube.js";
import { youtubeLaterMigration } from "./migrations/youtubeLater.js";
import { youtubeArtworkMigration } from "./migrations/youtubeArtwork.js";
import { youtubeScopesMigration } from "./migrations/youtubeScopes.js";
import { aiImageUploadsMigration, aiUploadsMigration, youtubeAloneMigration } from "./migrations/youtubeAlone.js";
import { movieWordsMigration } from "./migrations/movieWords.js";
import { youtubeWordsMigration } from "./migrations/youtubeWords.js";
import { youtubeCommentsMigration } from "./migrations/youtubeComments.js";
import { youtubeNumbersMigration } from "./migrations/youtubeNumbers.js";
import { youtubeSubscribersMigration } from "./migrations/youtubeSubscribers.js";
import { earningsMigration } from "./migrations/earnings.js";
import { earningsUnitMigration } from "./migrations/earningsUnit.js";
import { instagramMigration } from "./migrations/instagram.js";
import { instagramPostsMigration } from "./migrations/instagramPosts.js";
import { instagramLaterMigration } from "./migrations/instagramLater.js";
import { instagramCaptionsMigration } from "./migrations/instagramCaptions.js";
import { instagramCommentsMigration } from "./migrations/instagramComments.js";
import { youtubeNotesMigration } from "./migrations/youtubeNotes.js";
import { contentItemsMigration } from "./migrations/contentItems.js";
import { instagramCoverMigration } from "./migrations/instagramCover.js";
import { instagramAloneMigration } from "./migrations/instagramAlone.js";
import { youtubeThumbnailMigration } from "./migrations/youtubeThumbnail.js";
import { aiUploadThumbnailMigration } from "./migrations/aiUploadThumbnail.js";
import { aiDeletesInMigration } from "./migrations/aiDeletesIn.js";
import { aiGroupsMigration } from "./migrations/aiGroups.js";
import { instagramProgressMigration } from "./migrations/instagramProgress.js";
import { aiNoDailyCapMigration } from "./migrations/aiNoDailyCap.js";
import { contentLinksMigration } from "./migrations/contentLinks.js";

export const pool = new pg.Pool({ connectionString: config.databaseUrl, max: 5, idleTimeoutMillis: 10_000, connectionTimeoutMillis: 10_000 });
if (config.isVercel) attachDatabasePool(pool);

export type Row = Record<string, unknown>;

export async function q<T = Row>(text: string, params: unknown[] = []): Promise<T[]> {
  await ready();
  const r = await pool.query(text, params);
  return r.rows as T[];
}

export async function one<T = Row>(text: string, params: unknown[] = []): Promise<T | null> {
  return (await q<T>(text, params))[0] ?? null;
}

export async function tx<T>(fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  await ready();
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    const r = await fn(c);
    await c.query("COMMIT");
    return r;
  } catch (e) {
    await c.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}

export const nowIso = () => new Date().toISOString();

/** In order; the database remembers how many it has run. Exported for the tests that start from an older database. */
export const migrations: string[] = [
  `
  CREATE TABLE users (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    email           text NOT NULL UNIQUE CHECK (email = lower(email)),
    name            text NOT NULL DEFAULT '',
    role            text NOT NULL CHECK (role IN ('owner','contributor')),
    status          text NOT NULL DEFAULT 'invited' CHECK (status IN ('invited','active','disabled')),
    password_hash   text,
    uploads_per_day int  NOT NULL DEFAULT 10 CHECK (uploads_per_day BETWEEN 0 AND 500),
    ai_per_day      int  NOT NULL DEFAULT 40 CHECK (ai_per_day BETWEEN 0 AND 2000),
    invited_by      uuid REFERENCES users(id) ON DELETE SET NULL,
    created_at      timestamptz NOT NULL DEFAULT now(),
    last_login_at   timestamptz
  );
  -- Only one owner (super admin).
  CREATE UNIQUE INDEX one_owner ON users ((role)) WHERE role = 'owner';

  CREATE TABLE invites (
    token_hash text PRIMARY KEY,
    user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    purpose    text NOT NULL CHECK (purpose IN ('invite','reset')),
    expires_at timestamptz NOT NULL,
    used_at    timestamptz,
    created_at timestamptz NOT NULL DEFAULT now()
  );

  CREATE TABLE sessions (
    id_hash    text PRIMARY KEY,
    user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at timestamptz NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
  );
  CREATE INDEX sessions_user ON sessions(user_id);

  CREATE TABLE usage_events (
    id      bigserial PRIMARY KEY,
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind    text NOT NULL CHECK (kind IN ('upload','ai')),
    at      timestamptz NOT NULL DEFAULT now()
  );
  CREATE INDEX usage_user_kind_at ON usage_events(user_id, kind, at);

  CREATE TABLE login_attempts (
    key text NOT NULL,
    at  timestamptz NOT NULL DEFAULT now()
  );
  CREATE INDEX login_attempts_key_at ON login_attempts(key, at);

  CREATE TABLE pages (
    id             text PRIMARY KEY,
    name           text NOT NULL,
    picture_url    text,
    caption_rules  jsonb NOT NULL DEFAULT '[]',
    token_enc      text,
    token_added_at timestamptz,
    last_synced_at timestamptz,
    sync_error     text
  );

  CREATE TABLE batches (
    id                   text PRIMARY KEY,
    title                text NOT NULL,
    video_path           text,
    video_name           text,
    thumb_path           text,
    thumb_name           text,
    video_bytes          bigint,
    duration_sec         real,
    width                int,
    height               int,
    page_id              text REFERENCES pages(id) ON DELETE SET NULL,
    format               text NOT NULL DEFAULT 'reel' CHECK (format IN ('reel','video')),
    description          text NOT NULL DEFAULT '',
    caption              text NOT NULL DEFAULT '',
    hashtags             jsonb NOT NULL DEFAULT '[]',
    checks               jsonb NOT NULL DEFAULT '[]',
    caption_generated_at timestamptz,
    caption_provider     text,
    caption_draft        int NOT NULL DEFAULT 0,
    scheduled_for        timestamptz,
    status               text NOT NULL DEFAULT 'new'
                         CHECK (status IN ('new','in_progress','uploading','scheduled','published','failed')),
    fb_video_id          text,
    fb_permalink         text,
    error                text,
    warnings             jsonb NOT NULL DEFAULT '[]',
    submitted_at         timestamptz,
    uploaded_by          uuid REFERENCES users(id) ON DELETE SET NULL,
    created_at           timestamptz NOT NULL DEFAULT now(),
    updated_at           timestamptz NOT NULL DEFAULT now()
  );

  CREATE TABLE posts (
    id            text PRIMARY KEY,
    page_id       text NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
    format        text NOT NULL CHECK (format IN ('reel','video')),
    title         text,
    caption       text,
    published_at  timestamptz NOT NULL,
    duration_sec  real,
    permalink     text,
    thumbnail_url text,
    views         double precision,
    engagements   double precision,
    avg_watch_sec double precision,
    synced_at     timestamptz NOT NULL
  );
  CREATE INDEX posts_page_published ON posts(page_id, published_at);

  CREATE TABLE page_daily (
    page_id text NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
    day     date NOT NULL,
    metric  text NOT NULL,
    value   double precision NOT NULL,
    PRIMARY KEY (page_id, day, metric)
  );

  CREATE TABLE strategies (
    page_id      text PRIMARY KEY REFERENCES pages(id) ON DELETE CASCADE,
    generated_at timestamptz NOT NULL,
    provider     text NOT NULL,
    post_count   int NOT NULL,
    period_from  timestamptz,
    period_to    timestamptz,
    items        jsonb NOT NULL
  );

  CREATE TABLE settings (
    key   text PRIMARY KEY,
    value jsonb NOT NULL
  );
  `,
  `
  CREATE TABLE user_pages (
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    page_id text NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
    PRIMARY KEY (user_id, page_id)
  );
  `,
  // Resumable video publishing: Facebook's upload session and the next byte range, saved after every chunk.
  `
  ALTER TABLE batches
    ADD COLUMN upload_session_id text,
    ADD COLUMN upload_from bigint,
    ADD COLUMN upload_to bigint,
    ADD COLUMN upload_lease_until timestamptz;
  `,
  // Auto-delete: once Facebook has the video, the stored file is removed. The record (Facebook id, link, name, size) stays.
  `
  ALTER TABLE batches ADD COLUMN video_removed_at timestamptz;
  `,
  // AI thumbnail artwork drafts for videos already on Facebook (image kept privately until approved).
  `
  CREATE TABLE video_artwork (
    id         uuid PRIMARY KEY,
    page_id    text NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
    video_id   text NOT NULL,
    path       text NOT NULL,
    prompt     text NOT NULL,
    model      text NOT NULL,
    created_by uuid REFERENCES users(id) ON DELETE SET NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    applied_at timestamptz
  );
  CREATE INDEX video_artwork_page_created ON video_artwork(page_id, created_at);
  `,
  // Artwork drafts move from Blob to the database (Blob may be unavailable or full).
  `
  ALTER TABLE video_artwork ADD COLUMN image bytea;
  ALTER TABLE video_artwork ALTER COLUMN path DROP NOT NULL;
  `,
  // Short poster title the AI writes with each artwork (shown as the default text on the image).
  `
  ALTER TABLE video_artwork ADD COLUMN title text;
  `,
  // Which image model drew the draft, whether it lettered the title itself, and what it used.
  // model held a gateway id before; map it to the picker id.
  `
  ALTER TABLE video_artwork ADD COLUMN lettered boolean NOT NULL DEFAULT false;
  ALTER TABLE video_artwork ADD COLUMN tokens_in integer;
  ALTER TABLE video_artwork ADD COLUMN tokens_out integer;
  ALTER TABLE video_artwork ADD COLUMN cost_usd numeric(10,5);
  UPDATE video_artwork SET model = 'flux-3.1', cost_usd = 0.015 WHERE model = 'bfl/flux-3.1-image';
  `,
  // Owner's 1-5 star rating of a draft; averaged per model in the picker.
  `
  ALTER TABLE video_artwork ADD COLUMN rating smallint CHECK (rating BETWEEN 1 AND 5);
  CREATE INDEX video_artwork_model_rating ON video_artwork (model) WHERE rating IS NOT NULL;
  `,
  // Shape the draft was made for. NULL on older drafts: the app falls back to Reels tall, videos wide.
  `
  ALTER TABLE video_artwork ADD COLUMN aspect text CHECK (aspect IN ('16:9', '9:16', '1:1', '4:5'));
  `,
  // Drafts can also belong to a movie that isn't on Facebook yet (video_id is then NULL).
  `
  ALTER TABLE video_artwork ALTER COLUMN video_id DROP NOT NULL;
  ALTER TABLE video_artwork ADD COLUMN batch_id text REFERENCES batches(id) ON DELETE CASCADE;
  CREATE INDEX video_artwork_batch ON video_artwork (batch_id, created_at) WHERE batch_id IS NOT NULL;
  `,
  // Per-Page settings: persona, AI role, own caption instruction, and optional model and time zone overrides.
  // Validated by PageSettingsSchema; an empty object means the Page follows the workspace defaults.
  `
  ALTER TABLE pages ADD COLUMN settings jsonb NOT NULL DEFAULT '{}';
  `,
  // "removed": the movie was posted, and Facebook later stopped having its video (deleted or taken down).
  `
  ALTER TABLE batches DROP CONSTRAINT batches_status_check;
  ALTER TABLE batches ADD CONSTRAINT batches_status_check
    CHECK (status IN ('new','in_progress','uploading','scheduled','published','failed','removed'));
  `,
  // AI personas (characters) per Page, the images made for them and for photo posts, and the photo posts sent.
  // A character's reference set is its images with in_set; they go with each prompt so the person stays the same.
  `
  CREATE TABLE characters (
    id         uuid PRIMARY KEY,
    page_id    text NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
    name       text NOT NULL,
    look       text NOT NULL DEFAULT '',
    voice      text NOT NULL DEFAULT '',
    created_by uuid REFERENCES users(id) ON DELETE SET NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
  );
  CREATE INDEX characters_page ON characters (page_id, created_at);

  CREATE TABLE ai_images (
    id           uuid PRIMARY KEY,
    page_id      text NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
    character_id uuid REFERENCES characters(id) ON DELETE SET NULL,
    purpose      text NOT NULL CHECK (purpose IN ('character','post')),
    source       text NOT NULL DEFAULT 'ai' CHECK (source IN ('ai','upload')),
    image        bytea,
    prompt       text NOT NULL DEFAULT '',
    model        text,
    aspect       text CHECK (aspect IN ('16:9', '9:16', '1:1', '4:5')),
    refs_used    smallint NOT NULL DEFAULT 0,
    tokens_in    integer,
    tokens_out   integer,
    cost_usd     numeric(10,5),
    rating       smallint CHECK (rating BETWEEN 1 AND 5),
    in_set       boolean NOT NULL DEFAULT false,
    created_by   uuid REFERENCES users(id) ON DELETE SET NULL,
    created_at   timestamptz NOT NULL DEFAULT now()
  );
  CREATE INDEX ai_images_page_created ON ai_images (page_id, created_at);
  CREATE INDEX ai_images_character ON ai_images (character_id, created_at) WHERE character_id IS NOT NULL;
  CREATE INDEX ai_images_model_rating ON ai_images (model) WHERE rating IS NOT NULL;

  CREATE TABLE photo_posts (
    id           uuid PRIMARY KEY,
    page_id      text NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
    character_id uuid REFERENCES characters(id) ON DELETE SET NULL,
    image_id     uuid REFERENCES ai_images(id) ON DELETE SET NULL,
    message      text NOT NULL,
    fb_post_id   text NOT NULL,
    permalink    text,
    created_by   uuid REFERENCES users(id) ON DELETE SET NULL,
    created_at   timestamptz NOT NULL DEFAULT now()
  );
  CREATE INDEX photo_posts_page ON photo_posts (page_id, created_at);
  `,
  // Photo posts start as drafts that save as you work; each draft keeps the images made for it.
  `
  ALTER TABLE photo_posts
    ADD COLUMN status     text NOT NULL DEFAULT 'posted' CHECK (status IN ('draft','posted')),
    ADD COLUMN prompt     text NOT NULL DEFAULT '',
    ADD COLUMN style      text NOT NULL DEFAULT 'phone',
    ADD COLUMN model      text,
    ADD COLUMN aspect     text NOT NULL DEFAULT '4:5' CHECK (aspect IN ('16:9', '9:16', '1:1', '4:5')),
    ADD COLUMN notes      text NOT NULL DEFAULT '',
    ADD COLUMN caption    text NOT NULL DEFAULT '',
    ADD COLUMN tags_text  text NOT NULL DEFAULT '',
    ADD COLUMN ai_label   boolean NOT NULL DEFAULT true,
    ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now(),
    ADD COLUMN posted_at  timestamptz;
  UPDATE photo_posts SET posted_at = created_at, updated_at = created_at, caption = message;
  ALTER TABLE photo_posts ALTER COLUMN message DROP NOT NULL, ALTER COLUMN fb_post_id DROP NOT NULL;
  ALTER TABLE photo_posts ADD CONSTRAINT photo_posts_posted_has_post
    CHECK (status = 'draft' OR (fb_post_id IS NOT NULL AND message IS NOT NULL));
  CREATE INDEX photo_posts_page_status ON photo_posts (page_id, status, updated_at);

  ALTER TABLE ai_images ADD COLUMN post_id uuid REFERENCES photo_posts(id) ON DELETE SET NULL;
  UPDATE ai_images i SET post_id = p.id FROM photo_posts p WHERE p.image_id = i.id;
  CREATE INDEX ai_images_post ON ai_images (post_id, created_at) WHERE post_id IS NOT NULL;
  `,
  pageDataMigration,
  inboxMigration,
  inboxAttachmentsMigration,
  // Clothes and background photos for a photo post ("reference" images), and, on each generated image,
  // exactly which images went with its prompt.
  `
  ALTER TABLE ai_images DROP CONSTRAINT ai_images_purpose_check;
  ALTER TABLE ai_images ADD CONSTRAINT ai_images_purpose_check CHECK (purpose IN ('character','post','reference'));
  ALTER TABLE ai_images ADD COLUMN ref_ids uuid[] NOT NULL DEFAULT '{}';
  ALTER TABLE photo_posts
    ADD COLUMN clothes_id    uuid REFERENCES ai_images(id) ON DELETE SET NULL,
    ADD COLUMN background_id uuid REFERENCES ai_images(id) ON DELETE SET NULL;
  `,
  // The person's Facebook profile picture for the Inbox. Facebook's links expire, so the sync looks it up again
  // every couple of days; picture_at is when it last tried, so a refusal isn't asked again on every sync.
  `
  ALTER TABLE inbox_threads
    ADD COLUMN person_picture    text,
    ADD COLUMN person_picture_at timestamptz;
  `,
  // Motion videos (Upload → Motion): Kling motion control jobs. See migrations/motion.ts.
  motionMigration,
  // A Page's own AI Gateway key (encrypted like Page tokens). Empty means the app's own sign-in, as before.
  `ALTER TABLE pages ADD COLUMN ai_gateway_key_enc text;`,
  // The character picture sent to Kling as a signed link (inline pictures pass AI Gateway's 300 KB job limit). Deleted with the clip.
  `ALTER TABLE motion_videos ADD COLUMN picture_path text;`,
  // Shot and mood presets picked for a post photo (studio/presets.ts ids).
  `ALTER TABLE photo_posts ADD COLUMN shot text, ADD COLUMN mood text;`,
  // A post can carry up to 10 photos, in order; image_id stays the first (the cover) for lists and stats.
  `ALTER TABLE photo_posts ADD COLUMN image_ids uuid[] NOT NULL DEFAULT '{}';
   UPDATE photo_posts SET image_ids = ARRAY[image_id] WHERE image_id IS NOT NULL;`,
  // Outfit preset and its main colour (studio/presets.ts ids).
  `ALTER TABLE photo_posts ADD COLUMN outfit text, ADD COLUMN outfit_colour text;`,
  // Place preset and its time or weather (studio/presets.ts ids).
  `ALTER TABLE photo_posts ADD COLUMN place text, ADD COLUMN environment text;`,
  // A post keeps its own copy of a library image; copied_from lets Assets list the image once. Copies made before this
  // are found by identical bytes and linked to the oldest one.
  `
  ALTER TABLE ai_images ADD COLUMN copied_from uuid REFERENCES ai_images(id) ON DELETE SET NULL;
  CREATE INDEX ai_images_copied_from ON ai_images (copied_from) WHERE copied_from IS NOT NULL;
  WITH h AS (
    SELECT id, page_id, purpose, post_id, cost_usd, created_at, md5(image) AS hash
    FROM ai_images WHERE image IS NOT NULL AND purpose <> 'reference'
  ), linked AS (
    SELECT c.id, (SELECT o.id FROM h o WHERE o.page_id = c.page_id AND o.hash = c.hash AND o.created_at < c.created_at
                  ORDER BY o.created_at, o.id LIMIT 1) AS original
    FROM h c WHERE c.purpose = 'post' AND c.post_id IS NOT NULL AND c.cost_usd IS NULL
  )
  UPDATE ai_images i SET copied_from = l.original FROM linked l WHERE l.id = i.id AND l.original IS NOT NULL;
  `,
  // Drafts started from a library image got its full built prompt as their description, often too long to save again.
  // Keep only the person's own words (its Scene line), as sceneOf in studio.ts does.
  `
  UPDATE photo_posts SET prompt = CASE WHEN prompt ~ '(^|\n)Scene: ' THEN
      left(btrim(split_part(split_part(split_part(
        substr(E'\n' || prompt, strpos(E'\n' || prompt, E'\nScene: ') + 8),
        E'\nCandid smartphone photo, like an influencer', 1), E'\nPolished editorial photo: professional lighting', 1), E'\nPhotorealistic, natural skin texture', 1), E' \n'), 1500)
    ELSE '' END
  WHERE status = 'draft'
    AND strpos(prompt, 'Photorealistic, natural skin texture and realistic proportions, sharp focus. No text, captions, logos or watermarks.') > 0;
  `,
  // Photo posts can be scheduled: Facebook holds them until scheduled_for, then they become posted.
  `
  ALTER TABLE photo_posts DROP CONSTRAINT photo_posts_status_check;
  ALTER TABLE photo_posts
    ADD COLUMN scheduled_for timestamptz,
    ADD CONSTRAINT photo_posts_status_check CHECK (status IN ('draft','scheduled','posted')),
    ADD CONSTRAINT photo_posts_scheduled_has_time CHECK ((status = 'scheduled') = (scheduled_for IS NOT NULL));
  `,
  // AI spend ledger, filled from the images and artwork made so far. See migrations/spend.ts.
  spendMigration,
  // Wardrobe catalog and custom outfits on photo posts. See migrations/wardrobe.ts.
  wardrobeMigration,
  // Hairstyles, and the one a photo post uses. See migrations/hair.ts.
  hairMigration,
  // Plan a week: plans, and the drafts that belong to one. See migrations/weekPlan.ts.
  weekPlanMigration,
  // Inbox: saved replies per Page, and how far the AI has read for the notes. See migrations/inbox.ts.
  savedRepliesMigration,
  // AI spend: token counts in the view the page reads. See migrations/spend.ts.
  spendTokensMigration,
  // Star ratings of AI captions. See migrations/spend.ts.
  textRatingMigration,
  // Inbox: a number per Page that moves when its Inbox changes, for the live counts. See migrations/inbox.ts.
  inboxLiveMigration,
  // How long each AI request took. See migrations/spend.ts.
  spendDurationMigration,
  // Inbox automation: workflows, their runs, and who is answering each chat. See migrations/automation.ts.
  automationMigration,
  // Watch live: the step a run is on, and a copy of the workflow it used
  automationWatchMigration,
  // Chat psychology: how a person chats, beside the notes about them. See migrations/inbox.ts.
  chatStyleMigration,
  // Post automation: Plan a week on a schedule. See migrations/postAutomation.ts.
  postAutomationMigration,
  // Requests for access from the sign-in page. See migrations/accessRequests.ts.
  accessRequestsMigration,
  // Workspaces, stage 1: the structure, with everything in the first workspace. See migrations/workspaces.ts.
  workspacesMigration,
  workspaceIsolationMigration,
  workspaceAiKeysMigration,
  // Each person's starting text setup for a Page's thumbnails. See migrations/thumbnailDefaults.ts.
  thumbnailDefaultsMigration,
  // Thumbnail results: daily views and thumbnail changes. See migrations/thumbnailResults.ts.
  thumbnailResultsMigration,
  // Text posts, then pinned videos. Two versions went out with a different number 50: one had the text posts, the other
  // the pins. Each is safe to run again, so either database gets the one it lacks. See migrations/textPosts.ts.
  textPostsMigration,
  // Videos pinned to the top of Content › Published. See migrations/pinnedVideos.ts.
  pinnedVideosMigration,
  textPostsMigration,
  // What was picked for each photo, and presets made from your own photos. See migrations/photoSetup.ts.
  photoSetupMigration,
  // AI apps connected over MCP: their permissions, sign-in, activity and files. See migrations/aiConnections.ts.
  aiConnectionsMigration,
  // Approving on a card in the AI app's chat. See migrations/aiCards.ts.
  aiCardsMigration,
  // New posts start without #AIGenerated. See migrations/aiLabelOff.ts.
  aiLabelOffMigration,
  youtubeMigration,
  youtubeLaterMigration,
  // Thumbnail artwork made with a reference photo. See migrations/artworkReference.ts.
  artworkReferenceMigration,
  // Thumbnail artwork repainted from a video frame. See migrations/artworkFrame.ts.
  artworkFrameMigration,
  // What each YouTube channel allowed at Google. See migrations/youtubeScopes.ts.
  youtubeScopesMigration,
  // Thumbnail artwork for a video on a Page's YouTube channel. See migrations/youtubeArtwork.ts.
  youtubeArtworkMigration,
  // Each channel's subscriber count, for the Page switcher. See migrations/youtubeSubscribers.ts.
  youtubeSubscribersMigration,
  // Titles, descriptions and tags AI wrote for YouTube. See migrations/youtubeWords.ts.
  youtubeWordsMigration,
  // What a Page earned from Facebook, day by day. See migrations/earnings.ts.
  earningsMigration,
  // Where an Inbox thread came from, and when each channel's comments were last read. See migrations/youtubeComments.ts.
  youtubeCommentsMigration,
  // What YouTube last said about a channel's numbers, kept for an hour. See migrations/youtubeNumbers.ts.
  youtubeNumbersMigration,
  // The Instagram account linked to a Page. See migrations/instagram.ts.
  instagramMigration,
  // A movie's copy on the Page's Instagram account. See migrations/instagramPosts.ts.
  instagramPostsMigration,
  // Clears notes left behind by YouTube comments that are gone. See migrations/youtubeNotes.ts.
  youtubeNotesMigration,
  // Earnings were stored 100 times too high. See migrations/earningsUnit.ts.
  earningsUnitMigration,
  // Sending a video to Instagram after it was posted, and automatic sync. See migrations/instagramLater.ts.
  instagramLaterMigration,
  // Captions AI wrote for Instagram. See migrations/instagramCaptions.ts.
  instagramCaptionsMigration,
  // Instagram comments in the Inbox. See migrations/instagramComments.ts.
  instagramCommentsMigration,
  // One list, stage 1: each piece of content once, and its copies on each platform. See migrations/contentItems.ts.
  contentItemsMigration,
  // How far a file is on its way to Instagram. See migrations/instagramProgress.ts.
  instagramProgressMigration,
  // What AI wrote of a movie's words in one go, and a rewrite waiting to be kept. See migrations/movieWords.ts.
  movieWordsMigration,
  // A movie sent to YouTube alone, and large files from AI apps. See migrations/youtubeAlone.ts.
  youtubeAloneMigration,
  aiUploadsMigration,
  aiImageUploadsMigration,
  // A cover of its own for a Reel on Instagram. See migrations/instagramCover.ts.
  instagramCoverMigration,
  // Reels and photos on Instagram without a post on Facebook. See migrations/instagramAlone.ts.
  instagramAloneMigration,
  // A thumbnail approved together with a video for YouTube. See migrations/youtubeThumbnail.ts.
  youtubeThumbnailMigration,
  // An AI app without the daily cap on YouTube uploads. See migrations/aiNoDailyCap.ts.
  aiNoDailyCapMigration,
  // A video from an AI app can bring its thumbnail. See migrations/aiUploadThumbnail.ts.
  aiUploadThumbnailMigration,
  aiGroupsMigration,
  // Scheduled posts deleted from a card in the chat, per AI app. See migrations/aiDeletesIn.ts.
  aiDeletesInMigration,
  // A post a person said is this movie. See migrations/contentLinks.ts.
  contentLinksMigration,
];

let readyPromise: Promise<void> | null = null;

/**
 * Runs pending migrations once per process.
 * DATABASE_URL goes through Neon's transaction pooler, where session-level advisory locks are unsafe
 * (lock and unlock can land on different server connections, leaving the lock held forever and every
 * new instance waiting on it). So: an up-to-date database needs no lock at all, and updates run in one
 * transaction under a transaction-scoped lock that is released at COMMIT/ROLLBACK, with a lock timeout
 * so a request can never wait indefinitely.
 */
export function ready(): Promise<void> {
  readyPromise ??= (async () => {
    const current = await pool
      .query<{ version: number }>("SELECT version FROM schema_version")
      .then((r) => r.rows[0]?.version ?? 0)
      .catch(() => -1); // table missing on a brand-new database
    if (current === migrations.length) return;

    const c = await pool.connect();
    try {
      await c.query("BEGIN");
      await c.query("SET LOCAL lock_timeout = '20s'");
      await c.query("SELECT pg_advisory_xact_lock(727002)");
      await c.query("CREATE TABLE IF NOT EXISTS schema_version (version int NOT NULL)");
      const r = await c.query<{ version: number }>("SELECT version FROM schema_version");
      let v = r.rows[0]?.version ?? 0;
      if (!r.rows.length) await c.query("INSERT INTO schema_version VALUES (0)");
      for (; v < migrations.length; v++) {
        await c.query(migrations[v]!);
        await c.query("UPDATE schema_version SET version = $1", [v + 1]);
      }
      await c.query("COMMIT");
    } catch (e) {
      await c.query("ROLLBACK").catch(() => {});
      readyPromise = null;
      throw e;
    } finally {
      c.release();
    }
  })();
  return readyPromise;
}

/**
 * Inbox (Messenger conversations and Page comments). Appended to the migration list in db.ts; keep this file free of
 * imports so db.ts can load it.
 *
 * A thread is one Messenger conversation with one person (fb_id = their Page-scoped id, PSID), or one top-level
 * comment on a Page post with its replies (fb_id = the top-level comment id). Items are the messages or comments in it.
 */
export const inboxMigration = `
-- Each Page can come from its own Meta app: the app secret (encrypted like Page tokens) signs that Page's webhook
-- calls, and the verify token answers Meta's one-time check of that Page's webhook URL.
ALTER TABLE pages ADD COLUMN meta_app_secret_enc text, ADD COLUMN webhook_verify_token text;

CREATE TABLE inbox_threads (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  page_id          text NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  kind             text NOT NULL CHECK (kind IN ('message','comment')),
  fb_id            text NOT NULL,
  conversation_id  text,
  person_id        text NOT NULL DEFAULT '',
  person_name      text NOT NULL DEFAULT '',
  post_id          text,
  post_message     text,
  post_permalink   text,
  post_picture     text,
  post_created_at  timestamptz,
  permalink        text,
  snippet          text NOT NULL DEFAULT '',
  last_fan_at      timestamptz,
  last_activity_at timestamptz NOT NULL DEFAULT now(),
  unread           boolean NOT NULL DEFAULT false,
  needs_reply      boolean NOT NULL DEFAULT false,
  hidden           boolean NOT NULL DEFAULT false,
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (page_id, kind, fb_id)
);
CREATE INDEX inbox_threads_list ON inbox_threads (page_id, kind, last_activity_at DESC);
CREATE INDEX inbox_threads_person ON inbox_threads (page_id, person_id);

CREATE TABLE inbox_items (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  thread_id   uuid NOT NULL REFERENCES inbox_threads(id) ON DELETE CASCADE,
  fb_id       text NOT NULL,
  from_page   boolean NOT NULL,
  sender_id   text NOT NULL DEFAULT '',
  sender_name text NOT NULL DEFAULT '',
  text        text NOT NULL DEFAULT '',
  hidden      boolean NOT NULL DEFAULT false,
  liked       boolean NOT NULL DEFAULT false,
  sent_by     uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL,
  UNIQUE (thread_id, fb_id)
);
CREATE INDEX inbox_items_thread ON inbox_items (thread_id, created_at);
CREATE INDEX inbox_items_fb ON inbox_items (fb_id);

CREATE TABLE inbox_person_notes (
  page_id    text NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  person_id  text NOT NULL,
  notes      text NOT NULL DEFAULT '',
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES users(id) ON DELETE SET NULL,
  PRIMARY KEY (page_id, person_id)
);

CREATE TABLE inbox_drafts (
  thread_id  uuid PRIMARY KEY REFERENCES inbox_threads(id) ON DELETE CASCADE,
  text       text NOT NULL,
  provider   text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES users(id) ON DELETE SET NULL
);

CREATE TABLE inbox_sync (
  page_id            text NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  kind               text NOT NULL CHECK (kind IN ('message','comment')),
  started_at         timestamptz NOT NULL DEFAULT 'epoch',
  synced_at          timestamptz,
  error              text,
  permission_missing boolean NOT NULL DEFAULT false,
  PRIMARY KEY (page_id, kind)
);
`;

/** Photos, videos, stickers and files on Inbox messages and comments (see inbox/attachments.ts). */
export const inboxAttachmentsMigration = `
ALTER TABLE inbox_items ADD COLUMN attachments jsonb NOT NULL DEFAULT '[]';
`;

/**
 * Saved replies per Page (answers to everyday questions, with the person's name filled in), and how far into a chat
 * the AI has read for the notes on a person, so an update only reads what is new.
 */
export const savedRepliesMigration = `
CREATE TABLE saved_replies (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  page_id    text NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  name       text NOT NULL,
  text       text NOT NULL,
  sort       int NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX saved_replies_page ON saved_replies (page_id, sort);

ALTER TABLE inbox_person_notes ADD COLUMN insight_at timestamptz;
`;

/**
 * Live counts: a number per Page that goes up whenever something people see in its Inbox list changes (a new chat or
 * comment, a reply, read, hidden, removed). Browsers are told about a Page only when this moved. A trigger does it so
 * no path (webhook, sync, reading, replying) can forget; a sync that finds nothing new changes nothing here.
 */
export const inboxLiveMigration = `
ALTER TABLE pages ADD COLUMN IF NOT EXISTS inbox_rev bigint NOT NULL DEFAULT 0;

CREATE OR REPLACE FUNCTION bump_inbox_rev() RETURNS trigger LANGUAGE plpgsql AS $fn$
BEGIN
  UPDATE pages SET inbox_rev = inbox_rev + 1 WHERE id = COALESCE(NEW.page_id, OLD.page_id);
  RETURN NULL;
END $fn$;

CREATE OR REPLACE TRIGGER inbox_threads_rev_new AFTER INSERT OR DELETE ON inbox_threads
  FOR EACH ROW EXECUTE FUNCTION bump_inbox_rev();
CREATE OR REPLACE TRIGGER inbox_threads_rev_change AFTER UPDATE ON inbox_threads
  FOR EACH ROW
  WHEN ((OLD.unread, OLD.needs_reply, OLD.hidden, OLD.snippet, OLD.last_activity_at, OLD.person_name)
        IS DISTINCT FROM (NEW.unread, NEW.needs_reply, NEW.hidden, NEW.snippet, NEW.last_activity_at, NEW.person_name))
  EXECUTE FUNCTION bump_inbox_rev();

-- Only the rows that are counted, so the counts stay quick however long the Inbox gets.
CREATE INDEX IF NOT EXISTS inbox_threads_waiting ON inbox_threads (page_id, kind)
  WHERE (kind = 'message' AND unread) OR (kind = 'comment' AND needs_reply AND NOT hidden);
`;

/** Chat psychology: how the AI read a person's way of chatting (see inbox/chatStyle.ts), and the newest message it saw. Same row as the notes, so both go together. */
export const chatStyleMigration = `
ALTER TABLE inbox_person_notes ADD COLUMN IF NOT EXISTS chat_style jsonb, ADD COLUMN IF NOT EXISTS chat_style_at timestamptz;
`;

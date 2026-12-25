/**
 * Approving on a card inside the AI app's chat (Figma 85). Replies to messages start in Page Manager only; an app may
 * offer them on a card once a harmless test card has shown that it keeps the card's code away from its AI.
 * Codes are stored as hashes. Only adds columns, so the version still running is unaffected. Safe to run again.
 */
export const aiCardsMigration = `
ALTER TABLE ai_connections
  ADD COLUMN IF NOT EXISTS replies_in   text NOT NULL DEFAULT 'app' CHECK (replies_in IN ('app','card')),
  ADD COLUMN IF NOT EXISTS card_state   text NOT NULL DEFAULT 'untested' CHECK (card_state IN ('untested','passed','failed')),
  ADD COLUMN IF NOT EXISTS card_code    text,
  ADD COLUMN IF NOT EXISTS card_pressed boolean NOT NULL DEFAULT false;
ALTER TABLE ai_actions ADD COLUMN IF NOT EXISTS card_code text;
`;

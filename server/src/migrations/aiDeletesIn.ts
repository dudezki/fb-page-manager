/**
 * Where the person approves an AI app's list of scheduled posts to delete (Figma 109 F): only in Page Manager, or also
 * with the button on a card in the chat. Off for every app until the person switches it on. Only adds a column.
 */
export const aiDeletesInMigration = `
ALTER TABLE ai_connections ADD COLUMN IF NOT EXISTS deletes_in text NOT NULL DEFAULT 'app' CHECK (deletes_in IN ('app','card'));
`;

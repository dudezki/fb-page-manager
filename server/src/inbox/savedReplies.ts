import { q } from "../db.js";

/**
 * Saved replies: a Page's ready answers to everyday questions (prices, ordering, delivery, hours), kept by the super
 * admin in Settings. Picking one puts it in the reply box to edit; nothing is sent by picking.
 */
export const SAVED_LIMITS = { count: 50, name: 60, text: 2000 } as const;

export interface SavedReply {
  id: string;
  name: string;
  text: string;
}

export const listSavedReplies = (pageId: string) =>
  q<SavedReply & Record<string, unknown>>("SELECT id, name, text FROM saved_replies WHERE page_id = $1 ORDER BY sort", [pageId]);

/** Replaces the Page's list with this one, in this order, in one statement. */
export async function saveSavedReplies(pageId: string, list: { name: string; text: string }[], userId: string) {
  await q(
    `WITH gone AS (DELETE FROM saved_replies WHERE page_id = $1)
     INSERT INTO saved_replies (page_id, name, text, sort, updated_by)
     SELECT $1, x.name, x.text, x.n, $4 FROM unnest($2::text[], $3::text[]) WITH ORDINALITY AS x(name, text, n)`,
    [pageId, list.map((r) => r.name), list.map((r) => r.text), userId],
  );
  return listSavedReplies(pageId);
}

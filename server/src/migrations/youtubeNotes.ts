/**
 * Notes about people who comment on a Page's YouTube channel now go with their comments (inbox/store.ts,
 * dropYouTubeNotes). This clears what was left before that: notes whose comments are gone already, and every AI
 * description of how a commenter writes, which is no longer made for YouTube. Facebook's people are never touched:
 * their ids are numbers, while YouTube's channel ids start with "UC".
 */
export const youtubeNotesMigration = `
DELETE FROM inbox_person_notes n WHERE n.person_id LIKE 'UC%'
  AND NOT EXISTS (SELECT 1 FROM inbox_threads t WHERE t.page_id = n.page_id AND t.source = 'youtube' AND t.person_id = n.person_id);
UPDATE inbox_person_notes SET chat_style = NULL, chat_style_at = NULL, insight_at = NULL WHERE person_id LIKE 'UC%';
`;

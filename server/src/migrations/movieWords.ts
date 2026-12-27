/**
 * What AI wrote of a movie's words in one go (Figma 107): the titles to choose from, the model, what it cost and the
 * prompt. `next` inside it is a rewrite the person hasn't kept yet. The caption and hashtags themselves stay in their
 * own columns.
 */
export const movieWordsMigration = `
ALTER TABLE batches ADD COLUMN words_ai jsonb;
`;

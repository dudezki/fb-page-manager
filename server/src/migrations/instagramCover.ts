/** A cover chosen for Instagram alone, instead of the video's thumbnail. The file is listed in instagram_files, whose clean-up deletes it. */
export const instagramCoverMigration = `ALTER TABLE instagram_posts ADD COLUMN cover_path text;`;

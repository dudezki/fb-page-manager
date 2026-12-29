/**
 * Posts on Instagram without one on Facebook: `alone` marks them. A Reel's movie stays in Uploads, and `file_path` holds
 * the file that was approved. Photos have no movie: `photos` lists their stored files, in order, with their alt texts.
 *
 * The version still running takes a waiting photo post for a video without a file and refuses it; it never posts one.
 */
export const instagramAloneMigration = `
ALTER TABLE instagram_posts
  ADD COLUMN alone  boolean NOT NULL DEFAULT false,
  ADD COLUMN photos jsonb,
  DROP CONSTRAINT instagram_posts_of_a_video,
  ADD CONSTRAINT instagram_posts_of_something CHECK (batch_id IS NOT NULL OR (page_id IS NOT NULL AND fb_video_id IS NOT NULL) OR (page_id IS NOT NULL AND photos IS NOT NULL));
ALTER TABLE instagram_files ALTER COLUMN fb_video_id DROP NOT NULL; -- a file for a post that has no video on Facebook
`;

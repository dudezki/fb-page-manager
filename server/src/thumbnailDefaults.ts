import { z } from "zod";
import type { User } from "./auth.js";
import { q } from "./db.js";

const Color = z.string().regex(/^#[0-9a-f]{6}$/i);
const Name = z.string().regex(/^[a-z0-9-]{1,40}$/);
const Place = z.union([z.literal(0), z.literal(1), z.literal(2)]);

/**
 * How the words on a thumbnail look and where they sit; never the words themselves. Mirrors `Design` in
 * web/src/lib/coverText.ts, which owns the lists of styles and fonts: a name it no longer knows is skipped there.
 */
export const ThumbnailDesignSchema = z
  .object({
    style: Name,
    font: Name,
    colors: z.tuple([Color, Color]),
    size: z.number().min(0.5).max(1.5),
    second: z.number().min(0.4).max(1.2),
    opacity: z.number().min(0.1).max(1),
    shade: z.number().min(0).max(0.8),
    col: Place,
    row: Place,
    dx: z.number().min(-1).max(1),
    dy: z.number().min(-1).max(1),
  })
  .strict();
export type ThumbnailDesign = z.infer<typeof ThumbnailDesignSchema>;

/** This person's own defaults for the Pages they can use now, the latest saved first. */
export const thumbnailDefaults = (user: User) =>
  q<{ pageId: string; design: ThumbnailDesign }>(
    'SELECT page_id AS "pageId", design FROM thumbnail_defaults WHERE user_id = $1 AND page_id = ANY($2) ORDER BY saved_at DESC, page_id',
    [user.id, user.pageIds],
  );

export const saveThumbnailDefault = (userId: string, pageId: string, design: ThumbnailDesign) =>
  q(
    `INSERT INTO thumbnail_defaults (user_id, page_id, design) VALUES ($1, $2, $3)
     ON CONFLICT (user_id, page_id) DO UPDATE SET design = excluded.design, saved_at = now()`,
    [userId, pageId, JSON.stringify(design)],
  );

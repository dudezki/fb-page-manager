import { z } from "zod";
import { CAPTION_MAX } from "../instagram/plan.js";

/** The Instagram copy a person approved together with a Facebook post. Nothing is filled in for them: every answer is required. */
export const InstagramAskSchema = z
  .object({
    accountId: z.string().regex(/^\d{5,30}$/, "Invalid account id"),
    caption: z
      .string()
      .trim()
      .refine((s) => [...s].length <= CAPTION_MAX, `Instagram captions have at most ${CAPTION_MAX} characters.`)
      .refine((s) => (s.match(/#[^\s#]+/g) ?? []).length <= 30, "Instagram allows at most 30 hashtags.")
      .refine((s) => (s.match(/@[\w.]+/g) ?? []).length <= 20, "Instagram allows at most 20 @ mentions."),
    aiGenerated: z.boolean(),
  })
  .strict();

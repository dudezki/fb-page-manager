import { z } from "zod";
import { DESCRIPTION_MAX_BYTES, TITLE_MAX } from "../youtube/plan.js";

export const Visibility = z.enum(["private", "unlisted", "public"]);
export const ChannelId = z.string().min(1).max(100);
const plain = (s: string) => !/[<>]/.test(s);

/** The YouTube copy a person approved together with a Facebook post. Nothing is filled in for them: every answer is required. */
export const YouTubeAskSchema = z
  .object({
    channelId: ChannelId,
    title: z
      .string()
      .trim()
      .min(1, "Give the YouTube video a title.")
      .refine((s) => [...s].length <= TITLE_MAX, `YouTube titles have at most ${TITLE_MAX} characters.`)
      .refine(plain, "YouTube titles can't contain < or >."),
    description: z
      .string()
      .trim()
      .refine((s) => Buffer.byteLength(s) <= DESCRIPTION_MAX_BYTES, "The YouTube description is too long.")
      .refine(plain, "YouTube descriptions can't contain < or >."),
    visibility: Visibility,
    madeForKids: z.boolean(),
    syntheticMedia: z.boolean(),
  })
  .strict();

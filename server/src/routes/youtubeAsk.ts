import { z } from "zod";
import { DESCRIPTION_MAX_BYTES, TAG_MAX, TAGS_MAX, tagsLength, TITLE_MAX } from "../youtube/wordsPrompt.js";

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
    /** Missing from a tab opened before tags existed. */
    tags: z
      .array(z.string().trim().min(1).refine((s) => [...s].length <= TAG_MAX, `A YouTube tag has at most ${TAG_MAX} characters.`).refine(plain, "YouTube tags can't contain < or >."))
      .max(100)
      .refine((t) => tagsLength(t) <= TAGS_MAX, "The YouTube tags are too long together.")
      .default([]),
    visibility: Visibility,
    madeForKids: z.boolean(),
    syntheticMedia: z.boolean(),
  })
  .strict();

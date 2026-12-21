import type { Aspect } from "./cropImage";

/** Thumbnail shapes, in menu order. `w` and `h` size the little outline that stands for each shape. */
export const SHAPES: { id: Aspect; hint: string; w: number; h: number }[] = [
  { id: "16:9", hint: "Video", w: 16, h: 9 },
  { id: "9:16", hint: "Reel", w: 9, h: 16 },
  { id: "1:1", hint: "Square", w: 12, h: 12 },
  { id: "4:5", hint: "Feed", w: 11, h: 13.75 },
];

/** The shape Facebook itself shows for this kind of post ("photo": a feed photo; "character": a reference image). */
export const bestShape = (kind: string | undefined): Aspect =>
  kind === "reel" ? "9:16" : kind === "photo" ? "4:5" : kind === "character" ? "1:1" : "16:9";

/** Why another shape may not look the same on Facebook. Empty when any shape works. */
export const shapeNote = (kind: string | undefined) =>
  kind === "character"
    ? ""
    : kind === "photo"
      ? "Facebook shows feed photos up to 4:5 tall, so a 9:16 photo is cropped in the feed."
      : `Facebook shows ${kind === "reel" ? "Reel covers at 9:16" : "video thumbnails at 16:9"}, so other shapes may be cropped or letterboxed there.`;

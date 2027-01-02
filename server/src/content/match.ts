/**
 * Whether two videos are the same one, or tell a similar story, judged by title and length alone (Figma 110). No AI:
 * it has to be instant, free, and the same answer every time.
 */

/** Small words that say nothing about the story. */
const FILLER = new Set(
  "a an and are as at be by can did do does for from has have how in into is it its of on or that the their this to was were what when where which who why will with you your".split(" "),
);

/** A title without capitals, accents or punctuation. */
export const plainTitle = (title: string) =>
  title
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

export const sameTitle = (a: string | null, b: string | null) => !!a && !!b && plainTitle(a) !== "" && plainTitle(a) === plainTitle(b);
/** Within a second: platforms round a video's length differently. Unknown on either side is never the same. */
export const sameLength = (a: number | null, b: number | null) => a !== null && b !== null && Math.abs(a - b) <= 1;
/** The same video, as far as a title and a length can tell. */
export const looksSame = (a: { title: string | null; durationSec: number | null }, b: { title: string | null; durationSec: number | null }) => sameTitle(a.title, b.title) && sameLength(a.durationSec, b.durationSec);

export const keyWords = (title: string) => new Set(plainTitle(title).split(" ").filter((w) => w.length > 2 && !FILLER.has(w)));
/** Most of the shorter title's key words are in the other one, and at least two of them. */
export function similarTitle(a: string | null, b: string | null): boolean {
  if (!a || !b) return false;
  const [x, y] = [keyWords(a), keyWords(b)];
  const fewer = Math.min(x.size, y.size);
  if (fewer < 2) return false;
  let shared = 0;
  for (const w of x) if (y.has(w)) shared++;
  return shared >= 2 && shared / fewer >= 0.6;
}

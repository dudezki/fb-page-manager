import type { Batch, PhotoPost } from "../api";

/** Plain lower case letters: no accents, and the styled letters captions use (𝗯𝗼𝗹𝗱) as ordinary ones. The server has the same (videoSearch.ts). */
export const fold = (s: string) => s.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
export const wordsOf = (q: string) => fold(q).split(/\s+/).filter(Boolean);
/** Whether every word is somewhere in the texts. No words match everything. */
export function matches(words: string[], ...texts: (string | null | undefined)[]) {
  if (!words.length) return true;
  const text = fold(texts.filter(Boolean).join("\n"));
  return words.every((w) => text.includes(w));
}

/** What a post says: its caption, or the prompt that stands in for it while it has none. */
export const postText = (p: PhotoPost) => p.caption.trim() || p.prompt.trim();
export const movieText = (b: Batch) => [b.description, b.caption, b.hashtags.join(" ")].filter(Boolean).join("\n");

/** Few enough that the word itself is in view on a phone. */
const BEFORE = 18;
const AFTER = 70;
/** Where a word that isn't in the title was found: the words around it, on one line. Null when the title has them all. */
export function excerpt(words: string[], title: string, text: string | null | undefined): { before: string; hit: string; after: string } | null {
  if (!text) return null;
  const shown = fold(title);
  const missing = words.filter((w) => !shown.includes(w));
  if (!missing.length) return null;
  // Folding changes lengths, so each folded letter remembers the character it came from.
  const chars = [...text.replace(/\s+/g, " ").trim()];
  let folded = "";
  const from: number[] = [];
  chars.forEach((c, i) => {
    const f = fold(c);
    folded += f;
    for (let n = 0; n < f.length; n++) from.push(i);
  });
  for (const w of missing) {
    const at = folded.indexOf(w);
    if (at < 0) continue;
    const start = from[at]!;
    const end = from[at + w.length - 1]! + 1;
    let a = Math.max(0, start - BEFORE);
    // From the start of a word, where one starts in that stretch.
    const space = a ? chars.indexOf(" ", a - 1) : -1;
    if (space >= 0 && space < start) a = space + 1;
    const z = Math.min(chars.length, end + AFTER);
    return { before: (a ? "…" : "") + chars.slice(a, start).join(""), hit: chars.slice(start, end).join(""), after: chars.slice(end, z).join("") + (z < chars.length ? "…" : "") };
  }
  return null;
}

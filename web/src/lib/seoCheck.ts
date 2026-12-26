/**
 * The search check of a YouTube video's words (Figma 96 B): a fixed checklist out of 100, worked out here from the
 * words alone. It is this app's checklist, not a number from YouTube, and it asks no one: the same words always
 * score the same. No imports, so the server's tests can run it (server/src/youtube/seoCheck.test.ts).
 */

export type SeoField = "title" | "description" | "hashtags" | "tags";
export interface SeoWords {
  title: string;
  /** Without the hashtags. */
  description: string;
  hashtags: string[];
  tags: string[];
  /** Titles of the channel's other videos, as far as the list has loaded them. */
  otherTitles?: string[];
}
export interface SeoCheck {
  score: number;
  /** One line for each field that needs work: the first thing to fix there. */
  issues: Partial<Record<SeoField, string>>;
  good: boolean;
}

export const SEO_GOOD = 80;
const TITLE_MIN = 30;
const TITLE_FIT = 70;
const DESCRIPTION_MIN = 200;
const TAGS_MIN = 5;
const TAGS_MOST = 15;
const TAGS_ROOM = 500;

/** Words that say nothing about a video. */
const FILLER = new Set(
  "the and for with from this that these those your you our are was were has have had not but its his her their they them what when where how why who all any can will just into over under out off new part video videos vlog official full episode vol".split(" "),
);
/** Hashtags that name no topic. */
const GENERAL = new Set("fyp fypage foryou foryoupage viral trending trend explore explorepage shorts short youtube youtubeshorts video videos reels reel subscribe like follow".split(" "));

const count = (s: string) => [...s].length;
const fold = (s: string) => s.toLowerCase().normalize("NFKD").replace(/\p{M}/gu, "");
/** The words of a title that people would search for. Hashtags in it don't count. */
export function mainWords(title: string): string[] {
  const words = fold(title.replace(/#[\p{L}\p{N}_]+/gu, " ")).match(/[\p{L}\p{N}]+/gu) ?? [];
  return [...new Set(words.filter((w) => (w.length >= 3 || /\P{ASCII}/u.test(w)) && !FILLER.has(w) && !/^\d+$/.test(w)))];
}
const carries = (text: string, words: string[]) => {
  const t = fold(text);
  return words.some((w) => t.includes(w));
};
/** YouTube counts the space between tags, and two quotation marks around a tag that has a space. */
const tagsLength = (tags: string[]) => tags.reduce((n, t) => n + count(t) + (t.includes(" ") ? 2 : 0), Math.max(0, tags.length - 1));

export function seoCheck(w: SeoWords): SeoCheck {
  const title = w.title.trim();
  const body = w.description.trim();
  const main = mainWords(title);
  const letters = title.match(/\p{L}/gu) ?? [];
  const shouting = (letters.length >= 8 && title === title.toUpperCase() && title !== title.toLowerCase()) || (title.match(/\p{Extended_Pictographic}/gu) ?? []).length >= 3;
  const twin = (w.otherTitles ?? []).some((t) => fold(t.trim()) === fold(title));
  const opening = body.split("\n").filter((l) => l.trim()).slice(0, 2).join(" ");
  const topical = w.hashtags.some((h) => !GENERAL.has(fold(h.replace(/^#/, ""))));
  const length = tagsLength(w.tags);

  // [field, points, passed, what to fix]. The first failed check of a field is its line.
  const checks: [SeoField, number, boolean, string][] = [
    ["title", 10, count(title) >= TITLE_MIN && count(title) <= TITLE_FIT, count(title) > TITLE_FIT ? `Search cuts titles off after about ${TITLE_FIT} characters.` : `Short for search. Aim for ${TITLE_MIN} to ${TITLE_FIT} characters, leading with the words people search for.`],
    ["title", 10, main.length > 0 && (carries(body, main) || carries(w.tags.join(" "), main)), main.length ? "Its main words aren’t in the description or the tags." : "It doesn’t say what the video is. Lead with the words people search for."],
    ["title", 5, !shouting, "Reads as shouting. Drop the capitals or the extra emoji."],
    ["title", 5, !twin, "Another video on this channel has the same title."],
    ["description", 15, count(body) >= DESCRIPTION_MIN, body ? "Too short. The first two lines show in search results." : "No description. The first two lines show in search results."],
    ["description", 15, main.length > 0 && carries(opening, main), "The first two lines don’t carry the title’s main words."],
    ["hashtags", 10, w.hashtags.length >= 1 && w.hashtags.length <= 3, w.hashtags.length ? "More than three. YouTube shows the first three above the title." : "No hashtags. Add one to three that name the topic."],
    ["hashtags", 5, topical, "Only general hashtags. Add one that names the topic."],
    ["tags", 10, w.tags.length > 0, `No tags yet. ${TAGS_MIN} to ${TAGS_MOST} short search phrases help with misspellings.`],
    ["tags", 10, w.tags.length >= TAGS_MIN && w.tags.length <= TAGS_MOST && length <= TAGS_ROOM, w.tags.length < TAGS_MIN ? `Only ${w.tags.length}. Aim for ${TAGS_MIN} to ${TAGS_MOST} tags.` : `Too many. Keep to ${TAGS_MOST} tags and ${TAGS_ROOM} characters.`],
    ["tags", 5, main.length > 0 && carries(w.tags.join(" "), main), "None of the tags carry the title’s main words."],
  ];
  const issues: SeoCheck["issues"] = {};
  let score = 0;
  for (const [field, points, ok, fix] of checks) {
    if (ok) score += points;
    else issues[field] ??= fix;
  }
  return { score, issues, good: score >= SEO_GOOD };
}

const HASHTAG_LINE = /^\s*#[\p{L}\p{N}_]+(\s+#[\p{L}\p{N}_]+)*\s*$/u;
/** A description as YouTube holds it, as the drawer shows it: the text, and the hashtags that stood on lines of their own. */
export function splitDescription(description: string): { body: string; hashtags: string[] } {
  const hashtags: string[] = [];
  const kept = description
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .filter((l) => {
      if (!HASHTAG_LINE.test(l)) return true;
      for (const h of l.trim().split(/\s+/)) if (!hashtags.some((x) => x.toLowerCase() === h.toLowerCase())) hashtags.push(h);
      return false;
    });
  return { body: kept.join("\n").replace(/\n{3,}/g, "\n\n").trim(), hashtags };
}
/** And back: the hashtags go under the text, where YouTube reads them. */
export const joinDescription = (body: string, hashtags: string[]) => [body.trim(), hashtags.join(" ")].filter(Boolean).join("\n\n");

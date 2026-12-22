/**
 * Caption text styles (Figma 33). Facebook captions are plain text, so "bold" or "script" means swapping letters for
 * look-alike Unicode characters (Mathematical Alphanumeric Symbols and friends). `toPlain` maps any of them back, so a
 * style is always applied to plain letters and "Plain" undoes it (small caps come back lowercase).
 */
export interface TextStyle {
  id: string;
  label: string;
  apply: (plain: string) => string;
}

type Alphabet = { upper: number; lower: number; digit?: number; holes?: Record<string, string> };

const ALPHABETS: Record<string, Alphabet> = {
  bold: { upper: 0x1d400, lower: 0x1d41a, digit: 0x1d7ce },
  "bold-sans": { upper: 0x1d5d4, lower: 0x1d5ee, digit: 0x1d7ec },
  italic: { upper: 0x1d608, lower: 0x1d622 },
  "bold-italic": { upper: 0x1d63c, lower: 0x1d656 },
  script: { upper: 0x1d4d0, lower: 0x1d4ea },
  gothic: { upper: 0x1d56c, lower: 0x1d586 },
  outline: { upper: 0x1d538, lower: 0x1d552, digit: 0x1d7d8, holes: { C: "ℂ", H: "ℍ", N: "ℕ", P: "ℙ", Q: "ℚ", R: "ℝ", Z: "ℤ" } },
  typewriter: { upper: 0x1d670, lower: 0x1d68a, digit: 0x1d7f6 },
  bubbles: { upper: 0x24b6, lower: 0x24d0 },
};

const SMALL_CAPS: Record<string, string> = {
  a: "ᴀ", b: "ʙ", c: "ᴄ", d: "ᴅ", e: "ᴇ", f: "ꜰ", g: "ɢ", h: "ʜ", i: "ɪ", j: "ᴊ", k: "ᴋ", l: "ʟ", m: "ᴍ",
  n: "ɴ", o: "ᴏ", p: "ᴘ", q: "ǫ", r: "ʀ", t: "ᴛ", u: "ᴜ", v: "ᴠ", w: "ᴡ", y: "ʏ", z: "ᴢ",
};
const UNDERLINE = "\u0332";
const SPARKLES = ["✦ ", " ✦"] as const;
const HEARTS = ["♡ ", " ♡"] as const;
const BAR = ["▌", ""] as const;
const WRAPS = [SPARKLES, HEARTS, BAR];

function mapAlphabet(text: string, a: Alphabet): string {
  let out = "";
  for (const ch of text) {
    const c = ch.codePointAt(0)!;
    if (a.holes?.[ch]) out += a.holes[ch];
    else if (c >= 65 && c <= 90) out += String.fromCodePoint(a.upper + c - 65);
    else if (c >= 97 && c <= 122) out += String.fromCodePoint(a.lower + c - 97);
    else if (a.digit !== undefined && c >= 48 && c <= 57) out += String.fromCodePoint(a.digit + c - 48);
    else out += ch;
  }
  return out;
}

// Reverse map: every styled character back to its plain letter.
const PLAIN = new Map<string, string>();
for (const a of Object.values(ALPHABETS)) {
  for (let i = 0; i < 26; i++) {
    const up = String.fromCharCode(65 + i);
    const low = String.fromCharCode(97 + i);
    PLAIN.set(a.holes?.[up] ?? String.fromCodePoint(a.upper + i), up);
    PLAIN.set(String.fromCodePoint(a.lower + i), low);
  }
  if (a.digit !== undefined) for (let i = 0; i < 10; i++) PLAIN.set(String.fromCodePoint(a.digit + i), String(i));
}
for (const [plain, small] of Object.entries(SMALL_CAPS)) PLAIN.set(small, plain);

/** Undoes any style from this file: letters back to plain, underlines and wrappers removed. */
export function toPlain(text: string): string {
  let t = text.replaceAll(UNDERLINE, "");
  for (const [open, close] of WRAPS) {
    if (t.startsWith(open) && t.endsWith(close) && t.length >= open.length + close.length) t = t.slice(open.length, t.length - close.length);
  }
  let out = "";
  for (const ch of t) out += PLAIN.get(ch) ?? ch;
  return out;
}

/** True when the text holds styled letters (they aren't searchable on Facebook). */
export function hasStyledLetters(text: string): boolean {
  if (text.includes(UNDERLINE)) return true;
  for (const ch of text) if (PLAIN.has(ch)) return true;
  return false;
}

const alpha = (id: keyof typeof ALPHABETS & string, label: string): TextStyle => {
  const a = ALPHABETS[id]!;
  return { id, label, apply: (t) => mapAlphabet(t, a) };
};

export const TEXT_STYLES: TextStyle[] = [
  alpha("bold", "Bold"),
  alpha("bold-sans", "Bold sans"),
  alpha("italic", "Italic"),
  alpha("bold-italic", "Bold italic"),
  alpha("script", "Script"),
  alpha("gothic", "Gothic"),
  alpha("outline", "Outline"),
  alpha("typewriter", "Typewriter"),
  { id: "small-caps", label: "Small caps", apply: (t) => [...t].map((c) => SMALL_CAPS[c.toLowerCase()] ?? c).join("") },
  alpha("bubbles", "Bubbles"),
  { id: "underlined", label: "Underlined", apply: (t) => [...t].map((c) => (/\s/.test(c) ? c : c + UNDERLINE)).join("") },
  { id: "sparkles", label: "Sparkles", apply: (t) => `${SPARKLES[0]}${t}${SPARKLES[1]}` },
  { id: "hearts", label: "Hearts", apply: (t) => `${HEARTS[0]}${t}${HEARTS[1]}` },
  { id: "quote-bar", label: "Quote bar", apply: (t) => `${BAR[0]}${t}` },
];

/** True when styled letters sit in the first 125 characters, the part Facebook shows before "See more". */
export const styledInHook = (caption: string) => hasStyledLetters(caption.slice(0, 125));

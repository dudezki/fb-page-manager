import { shallowReactive } from "vue";

/**
 * Words on a thumbnail (Figma 66): two lines of text drawn over a picture on a canvas, in the browser.
 * Everything is measured from the picture's own size, so the small previews and the saved JPEG look the same.
 */

// ---- Fonts -------------------------------------------------------------------------------
// Self-hosted, Latin only; licences sit next to the files in public/fonts/covers.
export const FONTS = {
  "barlow-condensed": { label: "Barlow Condensed", weight: 900, italic: true },
  anton: { label: "Anton", weight: 400, italic: false },
  "bebas-neue": { label: "Bebas Neue", weight: 400, italic: false },
  "archivo-black": { label: "Archivo Black", weight: 400, italic: false },
  "montserrat-black-italic": { label: "Montserrat Black", weight: 900, italic: true },
  "montserrat-bold": { label: "Montserrat Bold", weight: 700, italic: false },
  oswald: { label: "Oswald", weight: 600, italic: false },
  "playfair-display": { label: "Playfair Display", weight: 900, italic: true },
  cinzel: { label: "Cinzel", weight: 900, italic: false },
  bangers: { label: "Bangers", weight: 400, italic: false },
  "permanent-marker": { label: "Permanent Marker", weight: 400, italic: false },
} as const;
export type FontId = keyof typeof FONTS;
export const FONT_IDS = Object.keys(FONTS) as FontId[];

/** Fonts ready to draw with. A canvas silently falls back to another font, so nothing is drawn before its font is here. */
export const readyFonts = shallowReactive(new Set<FontId>());
const loading = new Map<FontId, Promise<void>>();
const family = (id: FontId) => `cover-${id}`;

export function loadFont(id: FontId): Promise<void> {
  let p = loading.get(id);
  if (!p) {
    const f = FONTS[id];
    const face = new FontFace(family(id), `url(/fonts/covers/${id}.woff2) format("woff2")`, {
      weight: String(f.weight),
      style: f.italic ? "italic" : "normal",
    });
    p = face.load().then(
      () => {
        document.fonts.add(face);
        readyFonts.add(id);
      },
      (e) => {
        loading.delete(id); // so "Try again" really tries again
        throw e;
      },
    );
    loading.set(id, p);
  }
  return p;
}

export const fontCss = (id: FontId) => ({
  fontFamily: `"${family(id)}"`,
  fontWeight: FONTS[id].weight,
  fontStyle: FONTS[id].italic ? "italic" : "normal",
});

// ---- Styles ------------------------------------------------------------------------------
interface Style {
  label: string;
  font: FontId;
  colors: [string, string];
  /** Second line's size, as a share of the first. */
  second: number;
  /** Width the first line aims for, as a share of the picture. */
  width: number;
  upper?: boolean;
  effect: "shadow" | "outline" | "hollow" | "box" | "plain";
  /** Box colour behind each line (effect "box"). */
  boxes?: [string, string];
  /** Extra space between letters, in ems. */
  tracking?: number;
}

const WHITE = "#ffffff";
const INK = "#14171b";
const YELLOW = "#ffd873";

const styles = {
  headline: { label: "Headline", font: "barlow-condensed", colors: [WHITE, YELLOW], second: 0.74, width: 0.74, upper: true, effect: "shadow" },
  poster: { label: "Poster", font: "anton", colors: [WHITE, WHITE], second: 0.55, width: 0.66, upper: true, effect: "shadow" },
  cinema: { label: "Cinema", font: "cinzel", colors: ["#f6e7c1", WHITE], second: 0.55, width: 0.8, upper: true, effect: "shadow", tracking: 0.04 },
  editorial: { label: "Editorial", font: "playfair-display", colors: [WHITE, WHITE], second: 0.8, width: 0.72, effect: "shadow" },
  comic: { label: "Comic", font: "bangers", colors: ["#ffe14a", WHITE], second: 0.8, width: 0.76, upper: true, effect: "outline" },
  brush: { label: "Brush", font: "permanent-marker", colors: [WHITE, WHITE], second: 0.8, width: 0.74, effect: "shadow" },
  label: { label: "Label", font: "archivo-black", colors: [INK, WHITE], second: 0.8, width: 0.66, upper: true, effect: "box", boxes: [YELLOW, INK] },
  tall: { label: "Tall", font: "bebas-neue", colors: [WHITE, "#9ed2ff"], second: 1, width: 0.62, upper: true, effect: "shadow" },
  clean: { label: "Clean", font: "montserrat-bold", colors: [WHITE, WHITE], second: 0.7, width: 0.7, effect: "shadow" },
  outline: { label: "Outline", font: "anton", colors: [WHITE, WHITE], second: 0.7, width: 0.7, upper: true, effect: "hollow" },
  caption: { label: "Caption", font: "oswald", colors: [WHITE, WHITE], second: 0.8, width: 0.56, effect: "box", boxes: ["rgb(15 17 20 / 0.72)", "rgb(15 17 20 / 0.72)"] },
  sport: { label: "Sport", font: "montserrat-black-italic", colors: [WHITE, "#ff9f45"], second: 0.85, width: 0.74, upper: true, effect: "shadow" },
} satisfies Record<string, Style>;
export type StyleId = keyof typeof styles;
export const STYLES: Record<StyleId, Style> = styles;
export const STYLE_IDS = Object.keys(STYLES) as StyleId[];

export const COLORS = [
  { value: WHITE, label: "White" },
  { value: INK, label: "Black" },
  { value: YELLOW, label: "Yellow" },
  { value: "#ff9f45", label: "Orange" },
  { value: "#ff6f91", label: "Pink" },
  { value: "#9ed2ff", label: "Sky blue" },
  { value: "#8be3b4", label: "Mint" },
];

// ---- The design --------------------------------------------------------------------------
export interface Design {
  style: StyleId;
  font: FontId;
  colors: [string, string];
  /** 0.5 to 1.5; 1 is the style's own size. */
  size: number;
  second: number;
  /** 0.1 to 1. */
  opacity: number;
  /** 0 to 0.8: black laid over the picture, under the words. */
  shade: number;
  col: 0 | 1 | 2;
  row: 0 | 1 | 2;
  /** How far the words were moved from that place, as a share of the picture. */
  dx: number;
  dy: number;
}

/** A saved design may name a style or font that has since been removed. */
export const isKnown = (d: Design) => d.style in STYLES && d.font in FONTS;
export const sameDesign = (a: Design, b: Design) =>
  (["style", "font", "size", "second", "opacity", "shade", "col", "row", "dx", "dy"] as const).every((k) => a[k] === b[k]) && a.colors.every((c, i) => c.toLowerCase() === b.colors[i]!.toLowerCase());

export function styleSettings(style: StyleId): Pick<Design, "style" | "font" | "colors" | "second"> {
  const s = STYLES[style];
  return { style, font: s.font, colors: [...s.colors], second: s.second };
}

export const newDesign = (style: StyleId = "headline"): Design => ({
  ...styleSettings(style),
  size: 1,
  opacity: 1,
  shade: 0,
  col: 1,
  row: 1,
  dx: 0,
  dy: 0,
});

/** Parts of a picture that stay clear of words. Facebook lays its buttons and caption over a Reel (Meta's guide for Reels ads). */
export const safeArea = (reel: boolean) => (reel ? { top: 0.14, bottom: 0.35, side: 0.06 } : { top: 0.06, bottom: 0.06, side: 0.06 });

export const MAX_LINE = 40;

/** A title as two lines of about the same length: "The Ember Dragon" gives "The Ember" and "Dragon". */
export function splitTitle(title: string): [string, string] {
  const words = title.trim().split(/\s+/).filter(Boolean);
  let best: [string, string] = [words.join(" "), ""];
  let gap = Infinity;
  for (let i = 1; i < words.length; i++) {
    const a = words.slice(0, i).join(" ");
    const b = words.slice(i).join(" ");
    if (Math.abs(a.length - b.length) < gap) {
      gap = Math.abs(a.length - b.length);
      best = [a, b];
    }
  }
  return [best[0].slice(0, MAX_LINE).trim(), best[1].slice(0, MAX_LINE).trim()];
}

// ---- Drawing -----------------------------------------------------------------------------
export interface Picture {
  image: CanvasImageSource;
  width: number;
  height: number;
}

interface Line {
  text: string;
  index: 0 | 1;
  px: number;
  /** Left edge and baseline of the text, then its box. */
  x: number;
  base: number;
  left: number;
  top: number;
  width: number;
  height: number;
}
export interface Layout {
  lines: Line[];
  /** Around all the words, in the picture's pixels. */
  box: { left: number; top: number; width: number; height: number };
  /** Where the words would start had nobody moved them. */
  home: { left: number; top: number };
  /** The words will be hard to read on a phone. */
  small: boolean;
}

const scratch = document.createElement("canvas").getContext("2d")!;
const fontOf = (id: FontId, px: number) => `${FONTS[id].italic ? "italic " : ""}${FONTS[id].weight} ${px}px "${family(id)}"`;

function setType(ctx: CanvasRenderingContext2D, d: Design, px: number) {
  ctx.font = fontOf(d.font, px);
  // Older browsers have no letter spacing on a canvas; the words are then just a little tighter.
  if ("letterSpacing" in ctx) ctx.letterSpacing = `${(STYLES[d.style].tracking ?? 0) * px}px`;
}

/** Where every word goes. Null when there is nothing to draw. */
export function layoutText(W: number, H: number, words: [string, string], d: Design, reel: boolean): Layout | null {
  const s = STYLES[d.style];
  const safe = safeArea(reel);
  const used = ([0, 1] as const)
    .map((index) => ({ index, text: words[index].trim() }))
    .filter((l) => l.text)
    .map((l) => ({ ...l, text: s.upper ? l.text.toLocaleUpperCase() : l.text }));
  if (!used.length) return null;

  // Wide pictures would get enormous words if only their width counted.
  const ref = Math.min(W, H * 1.35);
  const room = W * (1 - 2 * safe.side);
  const boxed = s.effect === "box";
  const measure = (text: string) => {
    setType(scratch, d, 100);
    const m = scratch.measureText(text);
    return { width: Math.max(1, m.width), up: m.actualBoundingBoxAscent, down: m.actualBoundingBoxDescent };
  };
  const sized = used.map((l) => ({ ...l, m: measure(l.text) }));
  const padX = boxed ? 0.18 : 0;
  const padY = boxed ? 0.13 : 0;
  const first = Math.min((100 * s.width * d.size * ref) / sized[0]!.m.width, ref * 0.3 * d.size);
  const wanted = sized.map((l) => (l.index === 1 && sized.length > 1 ? first * d.second : first));
  let px = sized.map((l, i) => Math.min(wanted[i]!, room / (l.m.width / 100 + 2 * padX)));
  const gapOf = (p: number[]) => (p.length > 1 ? p[0]! * (boxed ? 0.03 : 0.11) : 0);
  const heightOf = (p: number[]) => sized.reduce((h, l, i) => h + ((l.m.up + l.m.down) / 100 + 2 * padY) * p[i]!, gapOf(p));
  const tall = H * (1 - safe.top - safe.bottom);
  if (heightOf(px) > tall) px = px.map((p) => (p * tall) / heightOf(px));

  const widths = sized.map((l, i) => (l.m.width / 100 + 2 * padX) * px[i]!);
  const width = Math.max(...widths);
  const height = heightOf(px);
  const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), Math.max(lo, hi));
  const edge = W * 0.02;
  const home = {
    left: [W * safe.side, (W - width) / 2, W * (1 - safe.side) - width][d.col]!,
    top: 0,
  };
  const left = clamp(home.left + d.dx * W, edge, W - edge - width);
  const midY = (H * (safe.top + 1 - safe.bottom)) / 2;
  home.top = [H * safe.top, midY - height / 2, H * (1 - safe.bottom) - height][d.row]!;
  const top = clamp(home.top + d.dy * H, edge, H - edge - height);

  let y = top;
  const lines = sized.map((l, i): Line => {
    const p = px[i]!;
    const h = ((l.m.up + l.m.down) / 100 + 2 * padY) * p;
    const x = left + [0, (width - widths[i]!) / 2, width - widths[i]!][d.col]!;
    const line = { text: l.text, index: l.index, px: p, x: x + padX * p, base: y + padY * p + (l.m.up / 100) * p, left: x, top: y, width: widths[i]!, height: h };
    y += h + gapOf(px);
    return line;
  });
  return { lines, box: { left, top, width, height }, home, small: Math.min(...px) < ref * 0.06 };
}

/** The picture cropped from its centre to fill W × H. */
export function drawPicture(ctx: CanvasRenderingContext2D, W: number, H: number, pic: Picture) {
  const k = Math.max(W / pic.width, H / pic.height);
  const sw = W / k;
  const sh = H / k;
  ctx.drawImage(pic.image, (pic.width - sw) / 2, (pic.height - sh) / 2, sw, sh, 0, 0, W, H);
}

/**
 * Draws the finished thumbnail, W × H. `view` shows only a window of it (style samples): the canvas is that window.
 * The words are drawn on a layer of their own first, so opacity fades letters, shadow and box as one.
 */
export function drawCover(canvas: HTMLCanvasElement, W: number, H: number, pic: Picture, words: [string, string], d: Design, reel: boolean, view?: { width: number; height: number }) {
  const layout = readyFonts.has(d.font) ? layoutText(W, H, words, d, reel) : null;
  canvas.width = Math.round(view?.width ?? W);
  canvas.height = Math.round(view?.height ?? H);
  const ctx = canvas.getContext("2d")!;
  if (view) {
    const cx = layout ? layout.box.left + layout.box.width / 2 : W / 2;
    const cy = layout ? layout.box.top + layout.box.height / 2 : H / 2;
    const off = (c: number, size: number, full: number) => -Math.min(Math.max(c - size / 2, 0), Math.max(0, full - size));
    ctx.translate(off(cx, view.width, W), off(cy, view.height, H));
  }
  drawPicture(ctx, W, H, pic);
  if (d.shade) {
    ctx.fillStyle = `rgb(0 0 0 / ${d.shade})`;
    ctx.fillRect(0, 0, W, H);
  }
  if (!layout) return null;

  const layer = document.createElement("canvas");
  layer.width = Math.round(W);
  layer.height = Math.round(H);
  drawWords(layer.getContext("2d")!, Math.min(W, H * 1.35), layout, d);
  ctx.globalAlpha = d.opacity;
  ctx.drawImage(layer, 0, 0);
  ctx.globalAlpha = 1;
  return layout;
}

function drawWords(ctx: CanvasRenderingContext2D, ref: number, layout: Layout, d: Design) {
  const s = STYLES[d.style];
  ctx.textBaseline = "alphabetic";
  ctx.lineJoin = "round";
  if (s.effect === "box" && s.boxes) {
    for (const l of layout.lines) {
      ctx.fillStyle = s.boxes[l.index];
      ctx.fillRect(l.left, l.top, l.width, l.height);
    }
  }
  for (const l of layout.lines) {
    setType(ctx, d, l.px);
    ctx.fillStyle = ctx.strokeStyle = d.colors[l.index];
    if (s.effect === "hollow" && l.index === 0) {
      ctx.lineWidth = Math.max(1, l.px * 0.035);
      ctx.strokeText(l.text, l.x, l.base);
      continue;
    }
    if (s.effect === "outline") {
      ctx.strokeStyle = INK;
      ctx.lineWidth = l.px * 0.16;
      ctx.strokeText(l.text, l.x, l.base);
    }
    if (s.effect === "shadow") {
      ctx.shadowColor = "rgb(0 8 26 / 0.6)";
      ctx.shadowBlur = ref * 0.05;
      ctx.shadowOffsetY = ref * 0.008;
    }
    ctx.fillText(l.text, l.x, l.base);
    ctx.shadowColor = "transparent";
  }
}

// ---- Saving ------------------------------------------------------------------------------
const MIN_SIDE = 1280;
const MAX_SIDE = 1920;

/** The saved size for a shape: the picture's own size, but never too small for crisp words nor needlessly large. */
export function outputSize(ratio: number, pic: Picture) {
  const long = Math.min(MAX_SIDE, Math.max(MIN_SIDE, pic.width, pic.height));
  return ratio >= 1 ? { width: long, height: Math.round(long / ratio) } : { width: Math.round(long * ratio), height: long };
}

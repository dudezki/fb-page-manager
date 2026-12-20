/**
 * Draws a film title onto generated artwork in the browser, so the lettering is always spelled right
 * and the owner can edit it before it goes to Facebook. Poster styles use bundled open-licence fonts
 * (Cinzel, Bebas Neue) plus the app's Geist.
 */
export type ArtKind = "video" | "reel";
export type TitleStyle = "epic" | "steel" | "action" | "clean";

interface StyleSpec {
  label: string;
  family: string; // CSS font-family list for ctx.font
  load: string; // what document.fonts.load waits for
  weight: number;
  size: [landscape: number, vertical: number]; // starting size as a share of image width
  tracking: number; // em
  lineHeight: number; // em
  center: boolean; // centre on landscape too (vertical is always centred)
  fill: string[]; // vertical gradient stops, top to bottom
  glow?: string;
  edge?: string; // thin outline drawn under the fill
  rule?: "gold" | "steel"; // ornamental line under the title
  bar?: string; // accent bar above the title
}

const STYLES: Record<TitleStyle, StyleSpec> = {
  epic: {
    label: "Epic",
    family: 'Cinzel, Georgia, serif',
    load: '800 64px Cinzel',
    weight: 800,
    size: [0.066, 0.1],
    tracking: 0.06,
    lineHeight: 1.1,
    center: true,
    fill: ["#fff6d8", "#f5cf72", "#b9781f", "#e9b955"],
    glow: "rgba(255,170,60,0.45)",
    edge: "rgba(45,22,0,0.6)",
    rule: "gold",
  },
  steel: {
    label: "Steel",
    family: 'Cinzel, Georgia, serif',
    load: '700 64px Cinzel',
    weight: 700,
    size: [0.062, 0.095],
    tracking: 0.12,
    lineHeight: 1.12,
    center: true,
    fill: ["#ffffff", "#d9e0e8", "#8e99a6", "#e6ebf0"],
    glow: "rgba(120,180,255,0.4)",
    edge: "rgba(10,16,28,0.6)",
    rule: "steel",
  },
  action: {
    label: "Action",
    family: '"Bebas Neue", Impact, sans-serif',
    load: '400 64px "Bebas Neue"',
    weight: 400,
    size: [0.1, 0.15],
    tracking: 0.03,
    lineHeight: 0.95,
    center: false,
    fill: ["#ffffff", "#ffe2c2"],
    bar: "#e4572e",
  },
  clean: {
    label: "Clean",
    family: "Geist, ui-sans-serif, system-ui, sans-serif",
    load: "800 64px Geist",
    weight: 800,
    size: [0.072, 0.11],
    tracking: 0.02,
    lineHeight: 1.02,
    center: false,
    fill: ["#ffffff"],
  },
};

export const TITLE_STYLES = (Object.keys(STYLES) as TitleStyle[]).map((id) => ({ id, label: STYLES[id].label, family: STYLES[id].family }));
export const isTitleStyle = (v: unknown): v is TitleStyle => typeof v === "string" && v in STYLES;

export function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Couldn't load the artwork image."));
    img.src = src;
  });
}

/** Splits text into at most `maxLines` lines that fit `maxWidth`; null when it can't fit at this size. */
function wrap(ctx: CanvasRenderingContext2D, text: string, maxWidth: number, maxLines: number): string[] | null {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let line = "";
  for (const w of words) {
    const next = line ? `${line} ${w}` : w;
    if (ctx.measureText(next).width <= maxWidth) line = next;
    else {
      if (!line || ctx.measureText(w).width > maxWidth) return null;
      lines.push(line);
      line = w;
    }
  }
  if (line) lines.push(line);
  return lines.length <= maxLines ? lines : null;
}

export type Aspect = "16:9" | "9:16" | "1:1" | "4:5";
const RATIO: Record<Aspect, number> = { "16:9": 16 / 9, "9:16": 9 / 16, "1:1": 1, "4:5": 4 / 5 };

/**
 * Paints the artwork onto the canvas, centre-cropped to the exact aspect ratio when one is given
 * (models return their nearest supported size), with the title in the chosen poster style.
 */
export async function drawTitled(canvas: HTMLCanvasElement, img: HTMLImageElement, title: string, kind: ArtKind, styleId: TitleStyle = "epic", aspect?: Aspect) {
  let sw = img.naturalWidth;
  let sh = img.naturalHeight;
  if (aspect) {
    const r = RATIO[aspect];
    if (sw / sh > r) sw = Math.round(sh * r);
    else sh = Math.round(sw / r);
  }
  const sx = Math.round((img.naturalWidth - sw) / 2);
  const sy = Math.round((img.naturalHeight - sh) / 2);
  const W = sw;
  const H = sh;
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d")!;
  ctx.drawImage(img, sx, sy, sw, sh, 0, 0, W, H);

  const text = title.trim().toUpperCase();
  if (!text) return;
  const st = STYLES[styleId];
  await document.fonts.load(st.load).catch(() => undefined);

  const vertical = kind === "reel" || H > W;
  const center = vertical || st.center;
  const margin = Math.round(W * (vertical ? 0.07 : 0.05));
  const maxWidth = W - margin * 2;
  const maxLines = vertical ? 3 : 2;
  const font = (px: number) => `${st.weight} ${px}px ${st.family}`;

  // Largest size that fits; long titles shrink instead of overflowing.
  let size = Math.round(W * st.size[vertical ? 1 : 0]);
  const minSize = Math.round(W * 0.03);
  let lines: string[] | null = null;
  for (; size >= minSize; size -= 2) {
    ctx.font = font(size);
    setSpacing(ctx, size * st.tracking);
    lines = wrap(ctx, text, maxWidth, maxLines);
    if (lines) break;
  }
  if (!lines) {
    // Still too long at the minimum: cut the last line with an ellipsis.
    size = minSize;
    ctx.font = font(size);
    setSpacing(ctx, size * st.tracking);
    lines = [];
    let rest = text;
    while (rest && lines.length < maxLines) {
      let cut = rest.length;
      while (cut > 1 && ctx.measureText(rest.slice(0, cut)).width > maxWidth) cut--;
      lines.push(rest.slice(0, cut).trim());
      rest = rest.slice(cut).trim();
    }
    const last = lines.length - 1;
    if (rest && last >= 0) lines[last] = (lines[last] ?? "").replace(/.{0,2}$/, "…");
  }

  const lineHeight = size * st.lineHeight;
  const below = st.rule ? size * 0.55 : 0; // room for the ornament under the title
  const bottom = H - margin * (vertical ? 1.6 : 0.9) - below;
  const top = bottom - lineHeight * lines.length;
  const above = st.bar ? size * 0.45 : 0;

  // Fade from clear to near-black behind the text so it reads on any artwork.
  const fadeTop = Math.max(0, top - above - H * (vertical ? 0.2 : 0.28));
  const g = ctx.createLinearGradient(0, fadeTop, 0, H);
  g.addColorStop(0, "rgba(0,0,0,0)");
  g.addColorStop(0.55, "rgba(0,0,0,0.55)");
  g.addColorStop(1, "rgba(0,0,0,0.85)");
  ctx.fillStyle = g;
  ctx.fillRect(0, fadeTop, W, H - fadeTop);

  ctx.textBaseline = "alphabetic";
  ctx.textAlign = center ? "center" : "left";
  ctx.lineJoin = "round";
  // letterSpacing also pads after the last letter; shift centred text back by half of it.
  const x = center ? W / 2 + (size * st.tracking) / 2 : margin;
  const baselines = lines.map((_, i) => top + lineHeight * (i + 1) - size * 0.12);
  let widest = 0;

  lines.forEach((l, i) => {
    const y = baselines[i]!;
    widest = Math.max(widest, ctx.measureText(l).width);
    const fill = ctx.createLinearGradient(0, y - size * 0.75, 0, y + size * 0.05);
    st.fill.forEach((c, k) => fill.addColorStop(st.fill.length === 1 ? 0 : k / (st.fill.length - 1), c));

    if (st.edge) {
      ctx.shadowColor = "transparent";
      ctx.strokeStyle = st.edge;
      ctx.lineWidth = Math.max(2, size * 0.05);
      ctx.strokeText(l, x, y);
    }
    ctx.fillStyle = fill;
    ctx.shadowColor = "rgba(0,0,0,0.75)";
    ctx.shadowBlur = size * 0.25;
    ctx.shadowOffsetY = size * 0.04;
    ctx.fillText(l, x, y);
    if (st.glow) {
      ctx.shadowColor = st.glow;
      ctx.shadowBlur = size * 0.6;
      ctx.shadowOffsetY = 0;
      ctx.fillText(l, x, y);
    }
  });
  ctx.shadowColor = "transparent";

  if (st.rule) {
    // Thin line that fades out at both ends, with a small diamond in the middle.
    const color = st.rule === "gold" ? "233,185,85" : "214,222,232";
    const cx = center ? W / 2 : margin + widest / 2;
    const y = baselines[baselines.length - 1]! + size * 0.38;
    const half = Math.min(W * 0.28, widest * 0.42);
    const line = ctx.createLinearGradient(cx - half, 0, cx + half, 0);
    line.addColorStop(0, `rgba(${color},0)`);
    line.addColorStop(0.5, `rgba(${color},0.95)`);
    line.addColorStop(1, `rgba(${color},0)`);
    ctx.fillStyle = line;
    ctx.fillRect(cx - half, y - Math.max(1, size * 0.012), half * 2, Math.max(2, size * 0.024));
    const d = Math.max(4, size * 0.08);
    ctx.save();
    ctx.translate(cx, y);
    ctx.rotate(Math.PI / 4);
    ctx.fillStyle = `rgb(${color})`;
    ctx.fillRect(-d / 2, -d / 2, d, d);
    ctx.restore();
  }

  if (st.bar) {
    const bw = size * 1.1;
    const bh = Math.max(3, size * 0.09);
    const bx = center ? W / 2 - bw / 2 : margin;
    ctx.fillStyle = st.bar;
    ctx.fillRect(bx, top - size * 0.1 - bh - size * 0.18, bw, bh);
  }
}

function setSpacing(ctx: CanvasRenderingContext2D, px: number) {
  // letterSpacing is not in every browser; the title still renders without it.
  if ("letterSpacing" in ctx) (ctx as CanvasRenderingContext2D & { letterSpacing: string }).letterSpacing = `${px.toFixed(1)}px`;
}

/** The canvas as base64 JPEG (no data: prefix), small enough for the upload limit. */
export async function canvasJpegBase64(canvas: HTMLCanvasElement): Promise<string> {
  for (const quality of [0.9, 0.8, 0.7]) {
    const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/jpeg", quality));
    if (!blob) break;
    if (blob.size <= 2.8 * 1024 ** 2) {
      const bytes = new Uint8Array(await blob.arrayBuffer());
      let bin = "";
      for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      return btoa(bin);
    }
  }
  throw new Error("The titled image is too large to send. Try a shorter title or turn the title off.");
}

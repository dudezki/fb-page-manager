/**
 * Prepares a thumbnail in the browser: the picture is centre-cropped to the chosen shape on a canvas,
 * then sent as one JPEG. No title is drawn on; AI artwork has its title painted in by the model.
 */
export type ArtKind = "video" | "reel";
export type Aspect = "16:9" | "9:16" | "1:1" | "4:5";
const RATIO: Record<Aspect, number> = { "16:9": 16 / 9, "9:16": 9 / 16, "1:1": 1, "4:5": 4 / 5 };

export function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Couldn't load the image."));
    img.src = src;
  });
}

/** Paints the picture onto the canvas, centre-cropped to the exact shape (models return their nearest supported size). */
export function drawCropped(canvas: HTMLCanvasElement, img: HTMLImageElement, aspect: Aspect) {
  let sw = img.naturalWidth;
  let sh = img.naturalHeight;
  const r = RATIO[aspect];
  if (sw / sh > r) sw = Math.round(sh * r);
  else sh = Math.round(sw / r);
  const sx = Math.round((img.naturalWidth - sw) / 2);
  const sy = Math.round((img.naturalHeight - sh) / 2);
  canvas.width = sw;
  canvas.height = sh;
  canvas.getContext("2d")!.drawImage(img, sx, sy, sw, sh, 0, 0, sw, sh);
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
  throw new Error("The image is too large to send. Try a smaller one.");
}

const UPLOAD_TYPES = ["image/jpeg", "image/png", "image/webp"];

/** An image file the person chose, scaled down to `maxSide` and re-encoded as base64 JPEG for the upload limit. */
export async function fileToJpegBase64(file: File, maxSide = 2048): Promise<string> {
  if (!UPLOAD_TYPES.includes(file.type)) throw new Error("Choose a JPEG, PNG or WebP image.");
  if (file.size > 20 * 1024 ** 2) throw new Error("That image is over 20 MB. Choose a smaller one.");
  const url = URL.createObjectURL(file);
  try {
    const img = await loadImage(url).catch(() => {
      throw new Error("That file couldn't be opened as an image.");
    });
    const scale = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement("canvas");
    c.width = Math.round(img.naturalWidth * scale);
    c.height = Math.round(img.naturalHeight * scale);
    c.getContext("2d")!.drawImage(img, 0, 0, c.width, c.height);
    return await canvasJpegBase64(c);
  } finally {
    URL.revokeObjectURL(url);
  }
}

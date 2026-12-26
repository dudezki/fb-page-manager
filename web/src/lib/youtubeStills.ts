/**
 * The three stills YouTube makes for every video, about a quarter, half and three quarters in. They are public
 * pictures the browser may read, so a thumbnail can be made from one without the video file.
 */
const HOST = "https://i.ytimg.com/vi";
// Largest first: the video's own shape, then YouTube's fixed sizes. Not every video has every size.
const SIZES = ["oar", "maxres", "sd", "hq"];
export const STILL_COUNT = 3;

/** A small copy for a button. */
export const stillPreview = (videoId: string, n: number) => `${HOST}/${encodeURIComponent(videoId)}/hq${n}.jpg`;

function open(src: string): Promise<HTMLImageElement | null> {
  return new Promise((done) => {
    const img = new Image();
    img.crossOrigin = "anonymous"; // so the canvas made from it can be saved
    img.referrerPolicy = "no-referrer";
    // A size YouTube doesn't have comes back as a tiny grey placeholder, not as an error.
    img.onload = () => done(img.naturalWidth > 120 ? img : null);
    img.onerror = () => done(null);
    img.src = src;
  });
}

/** Still `n` (1 to 3) in the best size YouTube has. Throws when there is none. */
export async function loadStill(videoId: string, n: number): Promise<HTMLCanvasElement> {
  for (const size of SIZES) {
    const img = await open(`${HOST}/${encodeURIComponent(videoId)}/${size}${n}.jpg`);
    if (!img) continue;
    const c = document.createElement("canvas");
    c.width = img.naturalWidth;
    c.height = img.naturalHeight;
    c.getContext("2d")!.drawImage(img, 0, 0);
    return c;
  }
  throw new Error("YouTube has no still of this video yet. Use an image or the video file.");
}

/**
 * Takes still frames from a video in the browser: a file on this device (object URL) or a movie this app serves.
 * Nothing is uploaded. A codec the browser can't play makes `openVideo` reject.
 */
const MAX_SIDE = 1920;
/** The browser has the file but can't show it. Anything else (a lost connection, a timeout) may work on another try. */
export class UnreadableVideo extends Error {}

const OPEN_MS = 20_000;
const SEEK_MS = 15_000;

const within = <T>(p: Promise<T>, ms: number, what: string) =>
  new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(what)), ms);
    p.then(resolve, reject).finally(() => clearTimeout(t));
  });

export interface OpenVideo {
  duration: number;
  width: number;
  height: number;
  /** The frame at that second, scaled so its longer side is at most `maxSide`. One call at a time. */
  frameAt(sec: number, maxSide?: number): Promise<HTMLCanvasElement>;
  close(): void;
}

export async function openVideo(src: string): Promise<OpenVideo> {
  const v = document.createElement("video");
  v.muted = true;
  v.playsInline = true;
  v.preload = "auto";
  const close = () => {
    v.onloadeddata = v.onerror = v.onseeked = null;
    v.removeAttribute("src");
    v.load();
  };
  try {
    await within(
      new Promise<void>((resolve, reject) => {
        v.onloadeddata = () => resolve();
        v.onerror = () => {
          const code = v.error?.code;
          reject(code === MediaError.MEDIA_ERR_DECODE || code === MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED ? new UnreadableVideo("This browser can't play the video.") : new Error("The video didn't load."));
        };
        v.src = src;
        v.load(); // iOS loads nothing until asked
      }),
      OPEN_MS,
      "The video took too long to open.",
    );
    if (!v.videoWidth || !Number.isFinite(v.duration)) throw new UnreadableVideo("This browser can't show the video's picture.");
  } catch (e) {
    close();
    // The browser reports a refused address the same way as a codec it can't play, so ask the server which it was.
    if (e instanceof UnreadableVideo && !src.startsWith("blob:")) {
      const ok = await fetch(src, { headers: { range: "bytes=0-0" }, signal: AbortSignal.timeout(OPEN_MS) }).then(
        (r) => (void r.body?.cancel(), r.ok),
        () => false,
      );
      if (!ok) throw new Error("The video didn't load.");
    }
    throw e;
  }

  async function seek(sec: number) {
    const to = Math.min(Math.max(0, sec), Math.max(0, v.duration - 0.05));
    if (Math.abs(v.currentTime - to) < 0.001 && !v.seeking) return;
    // "seeked" can come before the new picture is ready to draw; the frame callback says when it is, where it exists.
    const painted = "requestVideoFrameCallback" in v ? new Promise<void>((r) => v.requestVideoFrameCallback(() => r())) : Promise.resolve();
    await within(
      new Promise<void>((resolve, reject) => {
        v.onseeked = () => resolve();
        v.onerror = () => reject(new Error("The video stopped loading."));
        v.currentTime = to;
      }),
      SEEK_MS,
      "That frame took too long to load.",
    );
    await Promise.race([painted, new Promise((r) => setTimeout(r, 150))]);
  }

  return {
    duration: v.duration,
    width: v.videoWidth,
    height: v.videoHeight,
    async frameAt(sec, maxSide = MAX_SIDE) {
      await seek(sec);
      const k = Math.min(1, maxSide / Math.max(v.videoWidth, v.videoHeight));
      const c = document.createElement("canvas");
      c.width = Math.max(1, Math.round(v.videoWidth * k));
      c.height = Math.max(1, Math.round(v.videoHeight * k));
      c.getContext("2d")!.drawImage(v, 0, 0, c.width, c.height);
      return c;
    },
    close,
  };
}

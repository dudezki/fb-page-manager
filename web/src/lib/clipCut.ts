/**
 * Cuts the part of a clip the person chose, in the browser, before it is uploaded for Kling motion control.
 * Kling makes a video as long as the clip it gets, so this is how the length is chosen.
 *
 * Mediabunny copies the encoded video where a key frame lies close enough to the chosen start, and re-encodes
 * (WebCodecs) otherwise. The result never holds media outside the chosen part.
 * The library is loaded only when a clip is actually cut.
 */

/** Whether this browser can re-encode video, which cutting may need. */
export const canCutClips = () =>
  typeof window !== "undefined" &&
  typeof (window as { VideoEncoder?: unknown }).VideoEncoder === "function";

export class ClipCutError extends Error {}

export async function cutClip(
  file: File,
  start: number,
  end: number,
  onProgress: (fraction: number) => void,
): Promise<File> {
  const {
    ALL_FORMATS,
    BlobSource,
    BufferTarget,
    Conversion,
    Input,
    Mp4OutputFormat,
    Output,
  } = await import("mediabunny");
  const input = new Input({
    source: new BlobSource(file),
    formats: ALL_FORMATS,
  });
  try {
    const target = new BufferTarget();
    const output = new Output({
      format: new Mp4OutputFormat({ fastStart: "in-memory" }),
      target,
    });
    const conversion = await Conversion.init({
      input,
      output,
      trim: { start, end },
      // Never keep media outside the chosen part (Kling bills every second it gets). Copy when that loses at most a
      // quarter second at the start; otherwise re-encode for an exact cut.
      copy: { boundaryPolicy: "shrink", boundaryTolerance: 0.25 },
      showWarnings: false,
    });
    // A track this browser can't decode is dropped silently (a sound-only file would reach Kling), so refuse instead.
    if (
      !conversion.isValid ||
      conversion.discardedTracks.some((d) => d.track.type === "video")
    )
      throw new ClipCutError(
        "This browser can't cut this clip's video. Try Chrome or Safari, or trim it on your phone first.",
      );
    conversion.onProgress = (p) => onProgress(Math.max(0, Math.min(1, p)));
    await conversion.execute();
    if (!target.buffer)
      throw new ClipCutError("Cutting the clip produced nothing. Try again.");
    const name =
      file.name.replace(/\.(mp4|mov)$/i, "") +
      `-${start.toFixed(1)}s-${end.toFixed(1)}s.mp4`;
    return new File([target.buffer], name, { type: "video/mp4" });
  } catch (e) {
    if (e instanceof ClipCutError) throw e;
    throw new ClipCutError(
      `Couldn't cut the clip: ${e instanceof Error ? e.message : String(e)}`,
    );
  } finally {
    input.dispose();
  }
}

/** A few evenly spaced frames for the trim strip, as data URLs. Empty when the browser can't draw them. */
export async function clipFrames(
  file: File,
  count: number,
  height = 88,
): Promise<string[]> {
  const url = URL.createObjectURL(file);
  const v = document.createElement("video");
  v.muted = true;
  v.playsInline = true;
  v.preload = "auto";
  v.src = url;
  try {
    await new Promise<void>((ok, fail) => {
      v.onloadeddata = () => ok();
      v.onerror = () => fail(new Error("unreadable"));
      setTimeout(() => fail(new Error("timeout")), 8000);
    });
    const d = v.duration;
    if (!Number.isFinite(d) || d <= 0 || !v.videoWidth) return [];
    const h = height;
    const w = Math.round((v.videoWidth / v.videoHeight) * h);
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) return [];
    const frames: string[] = [];
    for (let i = 0; i < count; i++) {
      v.currentTime = Math.min(d - 0.05, ((i + 0.5) / count) * d);
      await new Promise<void>((ok) => {
        v.onseeked = () => ok();
        setTimeout(ok, 1500);
      });
      ctx.drawImage(v, 0, 0, w, h);
      frames.push(canvas.toDataURL("image/jpeg", 0.6));
    }
    return frames;
  } catch {
    return [];
  } finally {
    URL.revokeObjectURL(url);
    v.removeAttribute("src");
  }
}

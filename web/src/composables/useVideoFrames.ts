import { onBeforeUnmount, ref, shallowRef, watch } from "vue";
import { openVideo, UnreadableVideo, type OpenVideo } from "../lib/videoFrames";

export const STILLS = 9;
/** A moment as "0:42.0". */
export const frameClock = (s: number) => `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, "0")}`;

/**
 * Choosing a moment of a video in the browser: the frame at `time`, and the stills for its strip. Shared by
 * "Take a frame" and the artwork drawer. Nothing loads until `start`; a new address closes the old video.
 */
export function useVideoFrames(source: () => string | null | undefined) {
  /** The opened video's own size; kept after a failed load, until the address changes. */
  const size = shallowRef<{ width: number; height: number } | null>(null);
  const duration = ref<number | null>(null);
  const frame = shallowRef<HTMLCanvasElement | null>(null);
  const stills = ref<string[]>([]);
  const time = ref(0);
  const loading = ref(false);
  const slow = ref(false); // only say "loading" when it takes long enough to notice
  const problem = ref<"unreadable" | "failed" | null>(null);

  let video: OpenVideo | null = null;
  let session = 0; // a new video makes everything still running for the old one stale
  let wanted: number | null = null;
  let running: Promise<void> | null = null;
  let slowTimer: ReturnType<typeof setTimeout> | undefined;
  let opening: string | null = null;
  let resumeAt: number | null = null; // the moment to come back to after a failed load

  function close() {
    session++;
    video?.close();
    video = null;
    duration.value = null;
    stills.value = [];
    frame.value = null;
    problem.value = null;
    wanted = opening = null;
    loading.value = slow.value = false;
    clearTimeout(slowTimer);
  }

  async function start() {
    const src = source();
    if (!src || video || opening === src) return;
    opening = src;
    const mine = ++session;
    problem.value = null;
    try {
      const v = await openVideo(src);
      if (mine !== session) return v.close();
      video = v;
      duration.value = v.duration;
      size.value = { width: v.width, height: v.height };
      time.value = resumeAt ?? Math.round(v.duration * 0.3 * 10) / 10; // the very start is often black
      resumeAt = null;
      show(time.value);
      void loadStills(src, mine);
    } catch (e) {
      if (mine === session) problem.value = e instanceof UnreadableVideo ? "unreadable" : "failed";
    } finally {
      if (mine === session) opening = null;
    }
  }

  /** Shows the frame at `sec`. While one loads, only the latest wish is kept. */
  function show(sec: number) {
    wanted = sec;
    if (video && !loading.value) running = load(video);
  }
  async function load(v: OpenVideo) {
    const mine = session;
    loading.value = true;
    slowTimer = setTimeout(() => (slow.value = true), 300);
    try {
      while (wanted !== null) {
        const t: number = wanted;
        wanted = null;
        let c: HTMLCanvasElement;
        try {
          c = await v.frameAt(t);
        } catch {
          if (mine !== session) return;
          if (wanted !== null) continue; // someone already moved on to another moment
          // Never leave the previous frame under the new time: start over with this moment.
          close();
          resumeAt = t;
          problem.value = "failed";
          return;
        }
        if (mine !== session) return;
        frame.value = c;
      }
    } finally {
      if (mine === session) {
        clearTimeout(slowTimer);
        loading.value = slow.value = false;
      }
    }
  }
  watch(time, show);

  /** The strip's stills come from a second copy of the video, so they never hold up the frame being chosen. */
  async function loadStills(src: string, mine: number) {
    let v: OpenVideo | null = null;
    try {
      v = await openVideo(src);
      for (let i = 0; i < STILLS && mine === session; i++) {
        const c = await v.frameAt(((i + 0.5) / STILLS) * v.duration, 160);
        if (mine === session) stills.value = [...stills.value, c.toDataURL("image/jpeg", 0.7)];
      }
    } catch {
      // The strip stays plain; choosing a moment still works.
    } finally {
      v?.close();
    }
  }

  /** The frame under the handle, once it has loaded, with its moment. */
  async function settled() {
    const at = time.value;
    await running;
    if (!frame.value) throw new Error("That frame didn't load. Try again, or pick another moment.");
    return { canvas: frame.value, at };
  }

  watch(source, () => {
    close();
    resumeAt = null;
    size.value = null;
  });
  onBeforeUnmount(close);

  return { size, duration, frame, stills, time, loading, slow, problem, start, settled };
}

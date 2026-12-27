import type { InstagramAsk } from "../lib/instagramApi";
import type { YouTubeAsk } from "../lib/youtubeApi";
import { defineStore } from "pinia";
import { computed, ref, shallowRef } from "vue";
import { api, type Batch } from "../api";
import { uploadFile, type VideoMeta } from "../upload";
import { useAppStore } from "./app";
import { useInstagramStore } from "./instagram";
import { useYouTubeStore } from "./youtube";

/**
 * Uploads that keep running while you move around the app.
 * Two kinds: sending a movie's files to storage (browser → private R2 storage), and posting to Facebook
 * (regular videos go in server rounds the browser keeps asking for; Reels go in one request).
 * Closing or reloading the tab stops storage uploads; Facebook rounds resume when the app opens again.
 */
export type UploadStage = "storage" | "facebook";
export interface UploadJob {
  id: string;
  batchId: string;
  title: string;
  stage: UploadStage;
  /** 0–100, or null when the step gives no progress (a Reel posting in one request). */
  pct: number | null;
  /** Weight for the overall percentage. */
  bytes: number;
  status: "running" | "done" | "failed";
  error: string | null;
}

const DONE_LINGER_MS = 6000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

export const useUploadsStore = defineStore("uploads", () => {
  const jobs = ref<UploadJob[]>([]);
  const driving = new Set<string>();
  let signedOut = false;

  const running = computed(() => jobs.value.filter((j) => j.status === "running"));
  /** Byte-weighted progress of running jobs; jobs without progress count as half done. */
  const overallPct = computed(() => {
    const r = running.value;
    if (!r.length) return 100;
    const total = r.reduce((s, j) => s + Math.max(j.bytes, 1), 0);
    return r.reduce((s, j) => s + Math.max(j.bytes, 1) * (j.pct ?? 50), 0) / total;
  });
  const hasStorageUploads = computed(() => running.value.some((j) => j.stage === "storage"));

  function add(job: Omit<UploadJob, "status" | "error">) {
    jobs.value = [...jobs.value.filter((j) => j.id !== job.id), { ...job, status: "running", error: null }];
    return jobs.value.find((j) => j.id === job.id)!;
  }
  function finish(id: string, ok: boolean, error: string | null = null) {
    const j = jobs.value.find((x) => x.id === id);
    if (!j) return;
    j.status = ok ? "done" : "failed";
    j.error = error;
    if (ok) {
      j.pct = 100;
      setTimeout(() => dismiss(id), DONE_LINGER_MS);
    }
  }
  function dismiss(id: string) {
    jobs.value = jobs.value.filter((j) => j.id !== id);
  }
  const jobFor = (batchId: string) => jobs.value.find((j) => j.batchId === batchId && j.status !== "done") ?? null;

  /** Thumbnails that didn't upload with their movie, kept so they can be sent again until the tab closes. */
  const failedThumbs = shallowRef<Record<string, File>>({});
  function forgetThumb(batchId: string) {
    if (!failedThumbs.value[batchId]) return;
    const { [batchId]: _, ...rest } = failedThumbs.value;
    failedThumbs.value = rest;
    dismiss(`storage:${batchId}`);
  }

  /**
   * Sends a new movie's video (and thumbnail) to storage. Resolves with the movie, or throws (the empty movie is removed).
   * When only the thumbnail fails, the movie is kept and the thumbnail waits in `failedThumbs`.
   */
  async function uploadMovie(batch: Batch, video: File, meta: VideoMeta, thumb: File | null): Promise<Batch> {
    const app = useAppStore();
    const total = video.size + (thumb?.size ?? 0);
    const job = add({ id: `storage:${batch.id}`, batchId: batch.id, title: batch.title, stage: "storage", pct: 0, bytes: total });
    try {
      let result = await uploadFile(batch, "video", video, meta, (p) => (job.pct = (p / 100) * (video.size / total) * 100));
      if (thumb) {
        try {
          result = await uploadFile(batch, "thumbnail", thumb, {}, (p) => (job.pct = ((video.size + (p / 100) * thumb.size) / total) * 100));
        } catch {
          failedThumbs.value = { ...failedThumbs.value, [batch.id]: thumb };
        }
      }
      app.upsertBatch(result.batch);
      void app.refresh();
      if (failedThumbs.value[batch.id]) finish(job.id, false, "The movie uploaded, but its thumbnail didn't. Open it to try again.");
      else finish(job.id, true);
      return result.batch;
    } catch (e) {
      finish(job.id, false, message(e));
      // A movie without its video is useless; remove it so the list stays clean.
      await api.deleteBatch(batch.id).catch(() => {});
      app.removeBatch(batch.id);
      throw e;
    }
  }

  /** Posts to Facebook. Regular videos keep going in rounds until done, wherever you are in the app. */
  async function publish(batch: Batch, mode: "now" | "schedule", scheduledFor: string | undefined, youtube: YouTubeAsk | null, instagram: InstagramAsk | null = null): Promise<Batch> {
    const app = useAppStore();
    const id = `facebook:${batch.id}`;
    const job = add({ id, batchId: batch.id, title: batch.title, stage: "facebook", pct: batch.format === "video" ? 0 : null, bytes: batch.videoBytes ?? 0 });
    let r: { batch: Batch };
    try {
      r = await api.publish(batch.id, mode, scheduledFor, youtube, instagram);
    } catch (e) {
      dismiss(id); // nothing started; the screen shows the error
      throw e;
    }
    app.upsertBatch(r.batch);
    if (r.batch.status === "uploading" && r.batch.format === "video") {
      job.pct = (r.batch.uploadProgress ?? 0) * 100;
      void drive(r.batch);
    } else settle(r.batch);
    return r.batch;
  }

  function settle(b: Batch) {
    const id = `facebook:${b.id}`;
    if (b.status === "failed") finish(id, false, b.error ?? "Posting failed.");
    else finish(id, true);
    void useYouTubeStore().check(); // its copies may start now
    void useInstagramStore().check();
  }

  /** Keeps a regular-video upload going, one server round at a time, until Facebook has the whole file. */
  async function drive(b: Batch) {
    if (driving.has(b.id)) return;
    driving.add(b.id);
    const app = useAppStore();
    const id = `facebook:${b.id}`;
    if (!jobs.value.some((j) => j.id === id)) {
      add({ id, batchId: b.id, title: b.title, stage: "facebook", pct: (b.uploadProgress ?? 0) * 100, bytes: b.videoBytes ?? 0 });
    }
    let current = b;
    let failures = 0;
    try {
      while (!signedOut && current.status === "uploading") {
        const before = current.uploadProgress;
        const r = await api.continueUpload(current.id).catch(() => null);
        if (!r) {
          if (++failures >= 5) {
            finish(id, false, "Lost contact with the server. Open the movie to resume.");
            return;
          }
          await sleep(5000);
          continue;
        }
        failures = 0;
        current = r.batch;
        app.upsertBatch(current);
        const job = jobs.value.find((j) => j.id === id);
        if (job && current.uploadProgress !== null) job.pct = current.uploadProgress * 100;
        // No change means another tab holds this round; wait before asking again.
        if (current.status === "uploading" && current.uploadProgress === before) await sleep(4000);
      }
      settle(current);
    } finally {
      driving.delete(b.id);
    }
  }

  /** Picks up regular-video uploads left mid-way (after a reload, or started in another tab). */
  function resume(batches: Batch[]) {
    for (const b of batches) if (b.status === "uploading" && b.format === "video" && !driving.has(b.id)) void drive(b);
  }

  function reset() {
    signedOut = true;
    jobs.value = [];
    failedThumbs.value = {};
    setTimeout(() => (signedOut = false), 0);
  }

  return { jobs, running, overallPct, hasStorageUploads, jobFor, failedThumbs, forgetThumb, uploadMovie, publish, drive, resume, dismiss, reset };
});

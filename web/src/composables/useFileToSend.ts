import { computed, reactive, ref } from "vue";
import { bytes } from "../format";
import { putFile, type UploadPart, type UploadStart } from "../upload";

interface Posted {
  pageId: string;
  videoId: string;
}
interface FileApi {
  facebookFile: (v: Posted) => Promise<{ file: { bytes: number } | null }>;
  startFile: (v: Posted, f: { name: string; size: number; contentType: string }) => Promise<UploadStart & { key: string }>;
  finishFile: (v: Posted, key: string, parts: UploadPart[]) => Promise<{ ok: true }>;
  dropFile: (v: Posted, key: string) => Promise<{ ok: true }>;
}

/**
 * Which file of a video that is already on Facebook goes to another platform: the original while it is kept, otherwise
 * Facebook's copy or the original uploaded again. FileToSend.vue draws the choice.
 */
export function useFileToSend(api: FileApi, video: () => Posted, original: () => { bytes: number } | null, limit?: { bytes: number; say: string }) {
  /** Undefined while Facebook is asked. */
  const facebook = ref<{ bytes: number } | null | undefined>(undefined);
  const error = ref<string | null>(null);
  const wanted = ref<"facebook" | "upload">("facebook");
  /** The original, on its way or arrived (`done`). */
  const file = ref<{ name: string; size: number; progress: number; done: boolean; error: string | null } | null>(null);
  let key: string | null = null;
  let keyOf = video();
  let stop: AbortController | null = null;
  let run = 0;

  async function checkFacebook() {
    const mine = run;
    facebook.value = undefined;
    error.value = null;
    try {
      const { file } = await api.facebookFile(video());
      if (mine === run) facebook.value = file;
    } catch (e) {
      if (mine === run) error.value = e instanceof Error ? e.message : String(e);
    }
  }
  /** Stops it and lets the server delete what arrived. */
  function drop() {
    stop?.abort();
    stop = null;
    if (key) void api.dropFile(keyOf, key).catch(() => undefined);
    key = null;
    file.value = null;
  }
  function reset() {
    run++;
    facebook.value = undefined;
    error.value = null;
    wanted.value = "facebook";
    drop();
  }
  async function choose(f: File) {
    drop();
    const mine = (stop = new AbortController());
    const v = (keyOf = video());
    file.value = { name: f.name, size: f.size, progress: 0, done: false, error: limit && f.size > limit.bytes ? `That file is ${limit.say}.` : null };
    const now = file.value;
    if (now.error) return;
    const contentType = f.type || "video/mp4";
    try {
      const start = await api.startFile(v, { name: f.name, size: f.size, contentType });
      if (mine.signal.aborted) return void api.dropFile(v, start.key).catch(() => undefined);
      key = start.key;
      const parts = await putFile(start, f, contentType, (pct) => (now.progress = pct), mine.signal);
      if (start.mode === "multipart") await api.finishFile(v, start.key, parts);
      if (!mine.signal.aborted) now.done = true;
    } catch (err) {
      if (!mine.signal.aborted) now.error = err instanceof Error ? err.message : String(err);
    }
  }

  const source = computed(() => (original() ? "stored" : facebook.value && wanted.value === "facebook" ? "facebook" : "upload"));
  const line = computed(() => {
    if (original()) return `Original file · ${bytes(original()!.bytes)}`;
    if (source.value === "facebook") return `Facebook's copy · ${bytes(facebook.value!.bytes)}`;
    return file.value ? `Your original · ${bytes(file.value.size)}` : null;
  });
  const problem = computed(() => {
    if (!original() && facebook.value === undefined) return "Checking Facebook's copy…";
    if (source.value === "facebook" && limit && facebook.value!.bytes > limit.bytes) return `Facebook's copy is ${limit.say}.`;
    if (source.value === "upload") {
      if (!file.value || file.value.error) return "Choose the original video.";
      if (!file.value.done) return "Wait for the original to upload.";
    }
    return null;
  });
  /** What the request names: the source, and the uploaded file when it is one. */
  const chosen = () => ({ source: source.value, ...(source.value === "upload" && { file: key! }) }) as { source: "stored" | "facebook" | "upload"; file?: string };
  /** The server took it: it isn't this screen's to delete any more. */
  const handedOver = () => {
    if (source.value === "upload") key = null;
  };
  return reactive({ facebook, error, wanted, file, source, line, problem, checkFacebook, drop, reset, choose, chosen, handedOver });
}
export type FileToSend = ReturnType<typeof useFileToSend>;

import { computed, ref } from "vue";
import { canvasJpegBase64, fileToCanvas, loadImage } from "../lib/cropImage";
import { formatCost } from "../lib/imageModels";
import { ownPresetsApi, type OwnEntry, type OwnKind, type PhotoReading } from "../lib/ownPresetsApi";
import { useStopGeneration } from "../lib/stopGeneration";
import { cardJpeg } from "../lib/wardrobe";

export const OWN_NOUN: Record<OwnKind, string> = { shot: "shot", mood: "mood", outfit: "outfit", hair: "hairstyle", place: "place" };

interface Job {
  kind: OwnKind;
  /** reading → check, or wrong / refused / failed. An existing entry goes straight to check. */
  step: "reading" | "check" | "wrong" | "refused" | "failed";
  /** Set when changing an existing entry. */
  id: string | null;
  /** The picture on show: a data URL, or an existing entry's own. */
  photo: string;
  jpeg: string;
  name: string;
  prompt: string;
  /** "Claude Haiku 5.5 · 0.2¢" */
  made: string;
  shows: OwnKind | null;
  /** What went wrong, or why the photo was refused. */
  message: string;
  startedAt: number;
  /** An existing entry's name and prompt when it was opened, to know whether they were changed. */
  was?: string;
}

/**
 * Adding your own shot, mood, outfit, hairstyle or place from a photo, and changing one later (Figma 81). The AI reads
 * the photo once; nothing is kept until it is saved. `saved` gets every entry that was made, changed or removed.
 */
export function useOwnPreset(pageId: () => string | null, saved: (kind: OwnKind, entry: OwnEntry, what: "added" | "changed" | "removed") => void) {
  const job = ref<Job | null>(null);
  const saving = ref(false);
  /** A photo that couldn't be opened, or an entry that couldn't be removed. */
  const error = ref<string | null>(null);
  const { begin, stop, handled } = useStopGeneration();
  const text = (e: unknown) => (e instanceof Error ? e.message : String(e));
  const set = (patch: Partial<Job>) => (job.value = { ...job.value!, ...patch });

  async function start(kind: OwnKind, file: File) {
    if (!leave()) return;
    error.value = null;
    try {
      const jpeg = await canvasJpegBase64(await fileToCanvas(file, 1024));
      job.value = { kind, step: "reading", id: null, photo: `data:image/jpeg;base64,${jpeg}`, jpeg, name: "", prompt: "", made: "", shows: null, message: "", startedAt: 0 };
    } catch (e) {
      error.value = text(e);
      return;
    }
    await read();
  }

  /** Reads the photo, or reads it again. An earlier reading is kept until a new one arrives. */
  async function read(kind = job.value!.kind) {
    set({ kind, step: "reading", message: "", startedAt: Date.now() });
    const photo = job.value!.jpeg;
    const mine = () => job.value?.jpeg === photo && job.value.step === "reading";
    const back = (message: string) => set({ step: job.value!.prompt ? "check" : "failed", message });
    let r: PhotoReading;
    try {
      r = await ownPresetsApi.read(kind, photo, pageId(), begin());
    } catch (e) {
      const stopped = handled(e);
      if (mine()) back(stopped ? "Stopped. Nothing was saved. The provider may still charge for it." : `${text(e).replace(/([^.!?])$/, "$1.")} Nothing was saved.`);
      return;
    }
    if (!mine()) return;
    const made = [r.model, formatCost(r.costUsd)].filter(Boolean).join(" · ");
    if (r.result === "ok") set({ step: "check", name: r.name, prompt: r.prompt, made });
    else if (r.result === "other") set({ step: "wrong", shows: r.shows, made, name: "", prompt: "" });
    else set({ step: "refused", message: r.reason, made, name: "", prompt: "" });
  }

  const edit = (kind: OwnKind, e: { id: string; name: string; prompt: string; image: string | null }) =>
    (job.value = { kind, step: "check", id: e.id, photo: e.image ?? "", jpeg: "", name: e.name, prompt: e.prompt, made: "", shows: null, message: "", startedAt: 0, was: e.name + "\n" + e.prompt });

  const ready = computed(() => !!job.value && !!job.value.name.trim() && job.value.prompt.trim().length >= 3);
  async function save() {
    const j = job.value;
    if (!j || !ready.value || saving.value) return;
    saving.value = true;
    set({ message: "" });
    // The server keeps both on one line.
    const fields = { name: j.name.replace(/\s+/g, " ").trim(), prompt: j.prompt.replace(/\s+/g, " ").trim() };
    try {
      const { entry } = await (j.id ? ownPresetsApi.update(j.kind, j.id, fields) : ownPresetsApi.create({ kind: j.kind, ...fields, jpeg: await cardJpeg(await loadImage(j.photo)) }));
      job.value = null;
      saved(j.kind, entry, j.id ? "changed" : "added");
    } catch (e) {
      set({ message: text(e) });
    } finally {
      saving.value = false;
    }
  }

  async function remove(kind: OwnKind, id: string, name: string) {
    if (!confirm(`Remove “${name}”? Photos and drafts that already use it keep working.`)) return;
    error.value = null;
    try {
      saved(kind, (await ownPresetsApi.update(kind, id, { archived: true })).entry, "removed");
    } catch (e) {
      error.value = text(e);
    }
  }

  /** Closes the panel; false when the person chose to stay with a reading they haven't saved. */
  function leave() {
    if (saving.value) return false;
    const j = job.value;
    if (j?.step === "check") {
      if (!j.id && !confirm(`Leave without saving this ${OWN_NOUN[j.kind]}? The photo would have to be read again.`)) return false;
      if (j.id && j.was !== `${j.name}\n${j.prompt}` && !confirm("Leave without saving your changes?")) return false;
    }
    if (j?.step === "reading") stop();
    job.value = null;
    return true;
  }
  return { job, saving, error, ready, start, read, edit, save, remove, leave, stop };
}
export type OwnPresetDraft = ReturnType<typeof useOwnPreset>;

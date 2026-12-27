import crypto from "node:crypto";
import { one, q } from "../db.js";
import { currentWorkspace } from "../workspace.js";

export type BatchStatus = "new" | "in_progress" | "uploading" | "scheduled" | "published" | "failed" | "removed";
export type PostFormat = "reel" | "video";

export interface Issue {
  level: "error" | "warning";
  message: string;
}
export interface CaptionCheck {
  label: string;
  passed: boolean;
  note: string;
}

export interface Batch {
  id: string;
  title: string;
  videoPath: string | null;
  videoName: string | null;
  thumbPath: string | null;
  thumbName: string | null;
  videoBytes: number | null;
  /** Set when the video file was deleted from storage after Facebook received it. */
  videoRemovedAt: string | null;
  durationSec: number | null;
  width: number | null;
  height: number | null;
  issues: Issue[];
  pageId: string | null;
  format: PostFormat;
  description: string;
  caption: string;
  hashtags: string[];
  checks: CaptionCheck[];
  captionGeneratedAt: string | null;
  captionProvider: string | null;
  captionDraft: number;
  /** What AI wrote with the caption in one go: titles to choose from, and what it cost. Null before that, and for older movies. */
  wordsAi: { titles: string[]; model: string; costUsd: number | null } | null;
  scheduledFor: string | null;
  status: BatchStatus;
  fbVideoId: string | null;
  fbPermalink: string | null;
  /** 0–1 while a regular video is being sent to Facebook in rounds; null otherwise. */
  uploadProgress: number | null;
  error: string | null;
  warnings: string[];
  submittedAt: string | null;
  uploadedBy: string | null;
  uploadedByName: string | null;
  createdAt: string;
  updatedAt: string;
}

/** The part of the stored column every reader of a movie gets: not the prompt, and not a rewrite that waits. */
function wordsAiOf(v: unknown): Batch["wordsAi"] {
  const w = v as { titles?: unknown; model?: unknown; costUsd?: unknown } | null;
  if (!w || !Array.isArray(w.titles) || typeof w.model !== "string") return null;
  return { titles: w.titles.filter((t): t is string => typeof t === "string"), model: w.model, costUsd: typeof w.costUsd === "number" ? w.costUsd : null };
}

const iso = (d: unknown) => (d instanceof Date ? d.toISOString() : d == null ? null : String(d));

/** Problems a batch has before it can be posted. Computed, not stored. */
export function issuesFor(b: Pick<Batch, "videoPath" | "thumbPath" | "durationSec" | "format" | "videoRemovedAt">): Issue[] {
  const out: Issue[] = [];
  if (b.videoRemovedAt) return out; // posted; the file now lives on Facebook
  if (!b.videoPath) out.push({ level: "error", message: "No video uploaded yet." });
  if (!b.thumbPath) out.push({ level: "warning", message: "No thumbnail. Facebook will pick a frame from the video." });
  return out;
}

function fromRow(r: Record<string, unknown>): Batch {
  const b = {
    id: r.id as string,
    title: r.title as string,
    videoPath: (r.video_path as string) ?? null,
    videoName: (r.video_name as string) ?? null,
    thumbPath: (r.thumb_path as string) ?? null,
    thumbName: (r.thumb_name as string) ?? null,
    videoBytes: r.video_bytes == null ? null : Number(r.video_bytes),
    videoRemovedAt: iso(r.video_removed_at),
    durationSec: (r.duration_sec as number) ?? null,
    width: (r.width as number) ?? null,
    height: (r.height as number) ?? null,
    issues: [] as Issue[],
    pageId: (r.page_id as string) ?? null,
    format: r.format as PostFormat,
    description: r.description as string,
    caption: r.caption as string,
    hashtags: r.hashtags as string[],
    checks: r.checks as CaptionCheck[],
    captionGeneratedAt: iso(r.caption_generated_at),
    captionProvider: (r.caption_provider as string) ?? null,
    captionDraft: r.caption_draft as number,
    wordsAi: wordsAiOf(r.words_ai),
    scheduledFor: iso(r.scheduled_for),
    status: r.status as BatchStatus,
    fbVideoId: (r.fb_video_id as string) ?? null,
    fbPermalink: (r.fb_permalink as string) ?? null,
    uploadProgress:
      r.status === "uploading" && r.upload_from != null && Number(r.video_bytes) > 0 ? Math.min(1, Number(r.upload_from) / Number(r.video_bytes)) : null,
    error: (r.error as string) ?? null,
    warnings: r.warnings as string[],
    submittedAt: iso(r.submitted_at),
    uploadedBy: (r.uploaded_by as string) ?? null,
    uploadedByName: (r.uploaded_by_name as string) ?? null,
    createdAt: iso(r.created_at)!,
    updatedAt: iso(r.updated_at)!,
  };
  b.issues = issuesFor(b);
  return b;
}

const SELECT = `SELECT b.*, COALESCE(NULLIF(u.name, ''), u.email) AS uploaded_by_name FROM batches b LEFT JOIN users u ON u.id = b.uploaded_by`;

export async function listBatches(): Promise<Batch[]> {
  return (await q(`${SELECT} WHERE b.workspace_id = $1 ORDER BY b.created_at DESC LIMIT 500`, [currentWorkspace()])).map(fromRow);
}

export async function getBatch(id: string): Promise<Batch | null> {
  const r = await one(`${SELECT} WHERE b.id = $1 AND b.workspace_id = $2`, [id, currentWorkspace()]);
  return r ? fromRow(r) : null;
}

const columns: Record<string, string> = {
  title: "title",
  videoPath: "video_path",
  videoName: "video_name",
  thumbPath: "thumb_path",
  thumbName: "thumb_name",
  videoBytes: "video_bytes",
  durationSec: "duration_sec",
  width: "width",
  height: "height",
  pageId: "page_id",
  format: "format",
  description: "description",
  caption: "caption",
  hashtags: "hashtags",
  checks: "checks",
  captionGeneratedAt: "caption_generated_at",
  captionProvider: "caption_provider",
  captionDraft: "caption_draft",
  scheduledFor: "scheduled_for",
  status: "status",
  fbVideoId: "fb_video_id",
  fbPermalink: "fb_permalink",
  error: "error",
  warnings: "warnings",
  submittedAt: "submitted_at",
};
const JSON_COLS = new Set(["hashtags", "checks", "warnings"]);

export type BatchPatch = Partial<Omit<Batch, "id" | "issues" | "createdAt" | "updatedAt" | "uploadedBy" | "uploadedByName" | "wordsAi">>;

export async function updateBatch(id: string, patch: BatchPatch): Promise<Batch> {
  const sets: string[] = [];
  const values: unknown[] = [id];
  for (const [key, value] of Object.entries(patch)) {
    const col = columns[key];
    if (!col || value === undefined) continue;
    values.push(JSON_COLS.has(col) ? JSON.stringify(value) : value);
    sets.push(`${col} = $${values.length}`);
  }
  sets.push("updated_at = now()");
  await q(`UPDATE batches SET ${sets.join(", ")} WHERE id = $1 AND workspace_id = $${values.push(currentWorkspace())}`, values);
  const b = await getBatch(id);
  if (!b) throw new Error(`Batch ${id} not found`);
  return b;
}

export function slugify(input: string): string {
  return input
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
}

export async function createBatch(input: { title: string; format: PostFormat; durationSec: number | null; width: number | null; height: number | null; uploadedBy: string }) {
  const id = `${slugify(input.title) || "movie"}-${crypto.randomBytes(3).toString("hex")}`;
  await q(
    `INSERT INTO batches (id, title, format, duration_sec, width, height, uploaded_by, workspace_id) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [id, input.title.trim(), input.format, input.durationSec, input.width, input.height, input.uploadedBy, currentWorkspace()],
  );
  return (await getBatch(id))!;
}

export async function deleteBatchRow(id: string) {
  await q("DELETE FROM batches WHERE id = $1 AND workspace_id = $2", [id, currentWorkspace()]);
}

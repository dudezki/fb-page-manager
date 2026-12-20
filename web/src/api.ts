export type BatchStatus = "new" | "in_progress" | "uploading" | "scheduled" | "published" | "failed" | "removed";
export type PostFormat = "reel" | "video";

export interface Batch {
  id: string;
  title: string;
  videoPath: string | null;
  videoName: string | null;
  thumbPath: string | null;
  thumbName: string | null;
  videoBytes: number | null;
  /** The video was deleted from storage after Facebook received it. */
  videoRemovedAt: string | null;
  durationSec: number | null;
  width: number | null;
  height: number | null;
  issues: { level: "error" | "warning"; message: string }[];
  pageId: string | null;
  format: PostFormat;
  description: string;
  caption: string;
  hashtags: string[];
  checks: { label: string; passed: boolean; note: string }[];
  captionGeneratedAt: string | null;
  captionProvider: string | null;
  captionDraft: number;
  scheduledFor: string | null;
  status: BatchStatus;
  fbVideoId: string | null;
  uploadProgress: number | null;
  fbPermalink: string | null;
  error: string | null;
  warnings: string[];
  submittedAt: string | null;
  uploadedBy: string | null;
  uploadedByName: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface Preflight {
  errors: string[];
  warnings: string[];
}

export interface Page {
  id: string;
  name: string;
  pictureUrl: string | null;
  captionRules: string[];
  connected: boolean;
  tokenAddedAt: string | null;
  lastSyncedAt: string | null;
  syncError: string | null;
  followers: number | null;
}

export type Role = "owner" | "contributor";

export interface User {
  id: string;
  email: string;
  name: string;
  role: Role;
  status: "invited" | "active" | "disabled";
  uploadsPerDay: number;
  aiPerDay: number;
  createdAt: string;
  lastLoginAt: string | null;
  pageIds: string[];
  usage?: Usage;
}

export interface Usage {
  uploads: number;
  ai: number;
}

export interface Me {
  user: User;
  usage: Usage;
  app: {
    graphVersion: string;
    aiProvider: AiProviderId;
    aiModel: string;
    timezone: string;
    minPostsForStrategy: number;
    mailConfigured: boolean;
    storageConfigured: boolean;
  };
}

export interface MetricChange {
  value: number | null;
  previous: number | null;
  change: number | null;
}

export interface Post {
  id: string;
  format: PostFormat;
  title: string | null;
  caption: string | null;
  published_at: string;
  duration_sec: number | null;
  permalink: string | null;
  thumbnail_url: string | null;
  views: number | null;
  engagements: number | null;
  avg_watch_sec: number | null;
}

export interface StrategyItem {
  title: string;
  detail: string;
  evidence: string;
  confidence: "high" | "medium" | "low";
  action: "schedule" | "format" | "caption" | "length" | "frequency" | "other";
}

export interface Strategy {
  generatedAt: string;
  provider: string;
  postCount: number;
  periodFrom: string | null;
  periodTo: string | null;
  items: StrategyItem[];
}

export interface Dashboard {
  page: Page;
  followers: { value: number; asOf: string; newFollows: MetricChange } | null;
  reach: MetricChange;
  views: MetricChange;
  engagements: MetricChange;
  postsLast28: number;
  series: { metric: string; points: { day: string; value: number }[] };
  heatmap: {
    weekdays: string[];
    blocks: string[];
    median: number;
    timezone: string;
    cells: { posts: number; avgViews: number | null; lift: number | null }[][];
  };
  topPosts: Post[];
  latestPosts: Post[];
  postCount: number;
  postsWithInsights: number;
  strategy: Strategy | null;
  /** Super admin only; absent for contributors. */
  contributors?: ContributorStat[];
}

/** One contributor's uploads for a Page over the last 28 days. */
export interface ContributorStat {
  id: string;
  name: string;
  uploads: number;
  published: number;
  scheduled: number;
  waiting: number;
  failed: number;
  /** Posted, then deleted or taken down on Facebook. */
  removed: number;
  views: number | null;
  viewsPerMovie: number | null;
}

export interface Slots {
  basis: "history" | "default";
  postCount: number;
  timezone: string;
  slots: { at: string; basis: "history" | "default"; reason: string }[];
}

export type AiProviderId = "anthropic" | "ollama" | "gateway";

export interface Settings {
  aiProvider: AiProviderId;
  gatewayModel: string;
  anthropicModel: string;
  ollamaModel: string;
  systemInstruction: string;
  timezone: string;
}

/** Owner-only settings of one Page. Null provider or time zone means "follow the workspace default". */
export interface PageSettings {
  category: string;
  language: string;
  persona: string;
  aiRole: "persona" | "narrator";
  audience: string;
  instructionMode: "default" | "custom";
  systemInstruction: string;
  instructionDraft: { at: string; posts: number } | null;
  aiProvider: AiProviderId | null;
  aiModel: string;
  timezone: string | null;
}

export interface InstructionDraft {
  instruction: string;
  evidence: { label: string; value: string }[];
  postCount: number;
  usedInsights: boolean;
  provider: string;
}

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

/** Called when the server says the session ended, so the app can return to sign-in. */
let onSignedOut: (() => void) | null = null;
export const setSignedOutHandler = (fn: () => void) => (onSignedOut = fn);

/** Status of an ApiError raised because the caller aborted the request (the Stop button). */
export const STOPPED = 499;

async function request<T>(method: string, url: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, {
      method,
      credentials: "same-origin",
      headers: body === undefined ? undefined : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal,
    });
  } catch {
    if (signal?.aborted) throw new ApiError("Stopped", STOPPED);
    throw new ApiError("Can't reach the server. Check your connection and try again.", 0);
  }
  const data = (await res.json().catch(() => null)) as { error?: string } | null;
  if (res.status === 401 && !url.startsWith("/api/auth/")) onSignedOut?.();
  if (!res.ok) throw new ApiError(data?.error ?? `Request failed (${res.status}).`, res.status);
  return data as T;
}

const enc = encodeURIComponent;

export type VideoKind = "video" | "reel";
export interface PageVideo {
  id: string;
  kind: VideoKind;
  title: string | null;
  description: string | null;
  createdAt: string | null;
  lengthSec: number | null;
  permalink: string | null;
  thumbnail: string | null;
}
export interface VideoStats {
  views: number | null;
  reactions: number | null;
}
export interface Frame {
  id: string;
  uri: string;
  width: number | null;
  height: number | null;
  isPreferred: boolean;
}
export interface FacebookStatus {
  state: "ready" | "processing" | "error" | "missing" | "unknown";
  progress: number | null;
  message: string | null;
  permalink: string | null;
}

/** An artwork model as the picker and Settings show it; names and prices come from AI Gateway. */
export interface ImageModel {
  id: string;
  gateway: string;
  /** Owner's name for it; empty means the Gateway's name. */
  label: string;
  letters: boolean;
  api: "images" | "chat";
  name: string;
  owner: string;
  description: string;
  price: string | null;
  available: boolean;
}
export interface CatalogImageModel {
  gateway: string;
  name: string;
  owner: string;
  description: string;
  api: "images" | "chat";
  price: string | null;
}
export type SavedImageModel = Pick<ImageModel, "id" | "gateway" | "label" | "letters" | "api">;

export interface Artwork {
  id: string;
  videoId: string | null;
  prompt: string;
  title: string | null;
  model: string;
  lettered: boolean;
  tokensIn: number | null;
  tokensOut: number | null;
  costUsd: number | null;
  rating: number | null;
  aspect: "16:9" | "9:16" | "1:1" | "4:5" | null;
  createdAt: string;
  appliedAt: string | null;
  createdByName: string | null;
}
export const artworkUrl = (id: string) => `/api/artwork/${enc(id)}/image`;
export const movieArtworkUrl = (batchId: string, artId: string) => `/api/batches/${enc(batchId)}/artwork/${enc(artId)}/image`;
type BatchResult = { batch: Batch; preflight: Preflight };

export const api = {
  // Auth
  login: (email: string, password: string) => request<{ ok: true }>("POST", "/api/auth/login", { email, password }),
  logout: () => request<{ ok: true }>("POST", "/api/auth/logout"),
  forgot: (email: string) => request<{ ok: true }>("POST", "/api/auth/forgot", { email }),
  linkInfo: (token: string) => request<{ email: string; name: string; purpose: "invite" | "reset" }>("POST", "/api/auth/link", { token }),
  setPassword: (token: string, password: string, name?: string) => request<{ ok: true }>("POST", "/api/auth/set-password", { token, password, name }),
  me: () => request<Me>("GET", "/api/me"),

  // Pages
  pages: () => request<Page[]>("GET", "/api/pages"),
  connect: (token: string) => request<{ pages: Page[] }>("POST", "/api/pages/connect", { token }),
  disconnect: (id: string) => request<{ ok: true }>("DELETE", `/api/pages/${enc(id)}`),
  sync: (id: string) => request<{ posts: number; problems: string[] }>("POST", `/api/pages/${enc(id)}/sync`),
  setRules: (id: string, rules: string[]) => request<Page>("PUT", `/api/pages/${enc(id)}/rules`, { rules }),
  pageSettings: (id: string) => request<{ settings: PageSettings }>("GET", `/api/pages/${enc(id)}/settings`),
  savePageSettings: (id: string, settings: PageSettings, rules: string[]) =>
    request<{ settings: PageSettings; page: Page }>("PUT", `/api/pages/${enc(id)}/settings`, { settings, rules }),
  draftInstruction: (id: string, body: { settings: PageSettings; rules: string[]; withoutInsights?: boolean; feedback?: string; previous?: string }) =>
    request<InstructionDraft>("POST", `/api/pages/${enc(id)}/instruction-draft`, body),
  pageVideos: (pageId: string, kind: VideoKind, after?: string | null) =>
    request<{ videos: PageVideo[]; next: string | null }>("GET", `/api/pages/${enc(pageId)}/videos?kind=${kind}${after ? `&after=${enc(after)}` : ""}`),
  videoStats: (pageId: string, kind: VideoKind, ids: string[]) =>
    request<{ stats: Record<string, VideoStats> }>("GET", `/api/pages/${enc(pageId)}/video-stats?kind=${kind}&ids=${ids.map(enc).join(",")}`),
  videoFrames: (pageId: string, videoId: string) => request<{ frames: Frame[] }>("GET", `/api/pages/${enc(pageId)}/videos/${enc(videoId)}/frames`),
  useFrame: (pageId: string, videoId: string, frameId: string) =>
    request<{ thumbnail: string | null }>("POST", `/api/pages/${enc(pageId)}/videos/${enc(videoId)}/frame`, { frameId }),
  useImage: (pageId: string, videoId: string, jpeg: string) =>
    request<{ thumbnail: string | null }>("POST", `/api/pages/${enc(pageId)}/videos/${enc(videoId)}/image`, { jpeg }),
  videoArtwork: (pageId: string, videoId: string) => request<{ artwork: Artwork[] }>("GET", `/api/pages/${enc(pageId)}/videos/${enc(videoId)}/artwork`),
  generateArtwork: (pageId: string, videoId: string, kind: VideoKind, model: string, aspect: NonNullable<Artwork["aspect"]>, signal?: AbortSignal) =>
    request<{ artwork: Artwork }>("POST", `/api/pages/${enc(pageId)}/videos/${enc(videoId)}/artwork`, { kind, model, aspect }, signal),
  rateArtwork: (id: string, rating: number | null) => request<{ artwork: Artwork }>("POST", `/api/artwork/${enc(id)}/rating`, { rating }),
  deleteArtwork: (id: string) => request<{ ok: true }>("DELETE", `/api/artwork/${enc(id)}`),
  imageModels: () => request<{ models: ImageModel[]; defaultId: string }>("GET", "/api/image-models"),
  setDefaultImageModel: (id: string) => request<{ models: ImageModel[]; defaultId: string }>("PUT", "/api/settings/image-models/default", { id }),
  imageModelSettings: () => request<{ models: ImageModel[]; defaultId: string; catalogReadable: boolean }>("GET", "/api/settings/image-models"),
  saveImageModelSettings: (body: { models: SavedImageModel[]; defaultId: string }) =>
    request<{ models: ImageModel[]; defaultId: string; catalogReadable: boolean }>("PUT", "/api/settings/image-models", body),
  imageModelCatalog: () => request<{ models: CatalogImageModel[] }>("GET", "/api/settings/image-models/catalog"),
  modelRatings: () => request<{ ratings: Record<string, { average: number; count: number }> }>("GET", "/api/image-models/ratings"),
  useArtwork: (id: string, titledJpeg?: string) =>
    request<{ thumbnail: string | null }>("POST", `/api/artwork/${enc(id)}/apply`, titledJpeg ? { titledJpeg } : {}),
  facebookStatus: (id: string) => request<{ status: FacebookStatus }>("GET", `/api/batches/${enc(id)}/facebook-status`),
  movieArtwork: (id: string) => request<{ artwork: Artwork[] }>("GET", `/api/batches/${enc(id)}/artwork`),
  generateMovieArtwork: (id: string, model: string, aspect: NonNullable<Artwork["aspect"]>, signal?: AbortSignal) =>
    request<{ artwork: Artwork }>("POST", `/api/batches/${enc(id)}/artwork`, { model, aspect }, signal),
  deleteMovieArtwork: (id: string, artId: string) => request<{ ok: true }>("DELETE", `/api/batches/${enc(id)}/artwork/${enc(artId)}`),
  setMovieThumbnail: (id: string, body: { jpeg: string; source: "upload" | "frame" | "artwork"; artworkId?: string }) =>
    request<{ batch: Batch; preflight: Preflight }>("POST", `/api/batches/${enc(id)}/thumbnail-image`, body),
  dashboard: (id: string) => request<Dashboard>("GET", `/api/pages/${enc(id)}/dashboard`),
  strategy: (id: string) => request<Strategy>("POST", `/api/pages/${enc(id)}/strategy`),

  // Batches
  batches: () => request<Batch[]>("GET", "/api/batches"),
  createBatch: (input: { title: string; format: PostFormat; pageId: string | null; durationSec: number | null; width: number | null; height: number | null }) =>
    request<Batch>("POST", "/api/batches", input),
  batch: (id: string) => request<BatchResult>("GET", `/api/batches/${enc(id)}`),
  patchBatch: (id: string, patch: Partial<Pick<Batch, "title" | "description" | "format" | "pageId" | "caption" | "hashtags" | "scheduledFor">>) =>
    request<BatchResult>("PATCH", `/api/batches/${enc(id)}`, patch),
  deleteBatch: (id: string) => request<{ ok: true }>("DELETE", `/api/batches/${enc(id)}`),
  startUpload: (body: { batchId: string; kind: "video" | "thumbnail"; name: string; size: number; contentType: string }) =>
    request<{ mode: "single"; key: string; url: string } | { mode: "multipart"; key: string; uploadId: string; partSize: number; urls: string[] }>(
      "POST",
      "/api/uploads/start",
      body,
    ),
  completeUpload: (body: { batchId: string; key: string; uploadId: string; parts: { partNumber: number; etag: string }[] }) =>
    request<{ ok: true }>("POST", "/api/uploads/complete", body),
  abortUpload: (body: { batchId: string; key: string; uploadId: string }) => request<{ ok: true }>("POST", "/api/uploads/abort", body),
  attachFile: (
    id: string,
    file: { kind: "video" | "thumbnail"; pathname: string; name: string; durationSec?: number | null; width?: number | null; height?: number | null },
  ) => request<BatchResult>("POST", `/api/batches/${enc(id)}/files`, file),
  caption: (id: string, refinement?: "shorter" | "stronger_hook") =>
    request<BatchResult>("POST", `/api/batches/${enc(id)}/caption`, refinement ? { refinement } : {}),
  slots: (id: string) => request<Slots>("GET", `/api/batches/${enc(id)}/slots`),
  publish: (id: string, mode: "now" | "schedule", scheduledFor?: string) =>
    request<{ batch: Batch }>("POST", `/api/batches/${enc(id)}/publish`, { mode, scheduledFor }),
  continueUpload: (id: string) => request<{ batch: Batch }>("POST", `/api/batches/${enc(id)}/publish/continue`, {}),

  // Settings
  settings: () => request<{ settings: Settings; defaultInstruction: string }>("GET", "/api/settings"),
  saveSettings: (patch: Partial<Settings>) => request<{ settings: Settings }>("PUT", "/api/settings", patch),
  gatewayModels: () => request<{ models: string[] | null }>("GET", "/api/settings/gateway-models"),
  ollamaModels: () => request<{ url: string; cloud: boolean; models: string[] | null }>("GET", "/api/settings/ollama-models"),

  // Users
  users: () => request<User[]>("GET", "/api/users"),
  invite: (input: { email: string; name: string; pageIds: string[]; uploadsPerDay: number; aiPerDay: number }) => request<User>("POST", "/api/users", input),
  updateUser: (id: string, patch: Partial<Pick<User, "name" | "uploadsPerDay" | "aiPerDay" | "pageIds">> & { status?: "active" | "disabled" }) =>
    request<User>("PATCH", `/api/users/${enc(id)}`, patch),
  resendInvite: (id: string) => request<{ ok: true }>("POST", `/api/users/${enc(id)}/resend`),
};

export const mediaUrl = (b: Batch, kind: "video" | "thumbnail") => `/api/batches/${enc(b.id)}/${kind}?v=${enc(b.updatedAt)}`;

import type { Design } from "./lib/coverText";
import type { InstagramAsk } from "./lib/instagramApi";
import type { SavedWords, YouTubeAsk } from "./lib/youtubeApi";
import type { CustomOutfit } from "./lib/wardrobeApi";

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
  /** What AI wrote with the caption in one go: titles to choose from, and what it cost. Null before that, and for older movies. */
  wordsAi: { titles: string[]; model: string; costUsd: number | null } | null;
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
  needsReconnect: boolean;
  tokenAddedAt: string | null;
  lastSyncedAt: string | null;
  syncError: string | null;
  followers: number | null;
}

/** A Page in the app's own list, with whether its AI has a key: for text, and for pictures and motion videos. */
export interface ListedPage extends Page {
  ai: { text: boolean; pictures: boolean };
  /** Facebook has given this Page an amount. Always false for contributors. */
  earns: boolean;
  /** The Page's YouTube channel. Null without one, where YouTube is off, and for contributors. */
  youtube: {
    id: string;
    title: string;
    handle: string | null;
    needsReconnect: boolean;
    /** As of the server's daily check. Null when the channel hides its count, or it hasn't been checked yet. */
    subscribers: number | null;
    /** The channel gave the analytics permission: Home shows its last 28 days. */
    analytics: boolean;
  } | null;
  /** The Page's Instagram account. Null without one, where Instagram is off, and for contributors. */
  instagram: { id: string; username: string; followers: number | null; needsReconnect: boolean; aiGenerated: boolean | null; autoSync: boolean } | null;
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
  /** Runs the platform: answers access requests and edits the built-in wardrobe. */
  isPlatformAdmin: boolean;
  usage?: Usage;
}

/** Someone who asked for access from the sign-in page and waits for an answer. `pages` is in their own words. */
export interface AccessRequest {
  id: string;
  email: string;
  name: string;
  pages: string;
  createdAt: string;
}

export interface Usage {
  uploads: number;
  ai: number;
}

export interface Me {
  user: User;
  usage: Usage;
  /** Their own starting text setup for thumbnails, per Page, the latest saved first. */
  thumbnailDefaults: { pageId: string; design: Design }[];
  app: {
    graphVersion: string;
    aiProvider: AiProviderId;
    aiModel: string;
    /** The providers this workspace has a key for. */
    aiReady: AiProviderId[];
    timezone: string;
    minPostsForStrategy: number;
    /** YouTube is set up on the server and switched on for this workspace. */
    youtube: boolean;
    /** Instagram is switched on for this workspace. */
    instagram: boolean;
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
  /** What Facebook estimates the Page earned in the last 28 days. Super admin only; absent for contributors. */
  earnings?: EarningsFigure;
}

/** How the last try to read a Page's earnings ended: read, not in Content Monetization, or refused. Null before the first. */
export type EarningsState = "ok" | "none" | "denied" | null;
export interface EarningsFigure {
  state: EarningsState;
  syncedAt: string | null;
  /** The last day Facebook has counted; the figure covers the 28 days that end on it. */
  through: string | null;
  currency: string | null;
  value: number | null;
  change: number | null;
}
export type EarningsPeriod = 7 | 28 | 90;
/** Home's Earnings tab: the amount over the chosen days, day by day, and what Facebook says it came from. */
export interface Earnings {
  state: EarningsState;
  syncedAt: string | null;
  through: string | null;
  currency: string | null;
  days: EarningsPeriod;
  /** What `total` counts: every programme Facebook pays the Page from, or Content Monetization alone. */
  basis: "all" | "content";
  total: MetricChange;
  /** The total's two parts, when it counts every programme: Content Monetization, and the rest. */
  parts: { content: number; other: number; contentChange: number | null; otherChange: number | null } | null;
  /** Each day's amount; `content` is the Content Monetization inside it. */
  series: { day: string; value: number; content: number | null }[];
  /** Facebook's own split of Content Monetization, largest first; empty when it gave none. */
  sources: { source: string; amount: number }[];
  /** Posts with an amount of their own, largest first; empty when Facebook gave none. */
  posts: { id: string; title: string | null; format: "reel" | "video"; views: number | null; earnings: number; permalink: string | null; batchId: string | null }[];
}

/** One person's uploads across every Page over the last 28 days (the super admin included). */
export interface ContributorStat {
  id: string;
  name: string;
  role: "owner" | "contributor";
  uploads: number;
  published: number;
  scheduled: number;
  waiting: number;
  failed: number;
  /** Posted, then deleted or taken down on Facebook. */
  removed: number;
  views: number | null;
  viewsPerMovie: number | null;
  /** US dollars spent on AI artwork in the same 28 days. */
  spendUsd: number;
}

export interface Slots {
  basis: "history" | "default";
  postCount: number;
  timezone: string;
  slots: { at: string; basis: "history" | "default"; reason: string }[];
}

export type AiProviderId = "anthropic" | "ollama" | "gateway";
export interface AiKey {
  provider: AiProviderId;
  /** Whose key runs it: this workspace's, the app's (the first workspace only), or nobody's. */
  source: "workspace" | "app" | null;
  last4: string | null;
  /** The app's key takes over when this workspace's is removed. */
  fallback: boolean;
}

/** The AI request behind a caption, so its stars count for the right model. Null when the provider's requests aren't recorded. */
export interface AiRequestRef {
  id: string;
  model: string;
}

/** A text model as the picker shows it. See server/src/ai/textModels.ts. */
export interface TextModel {
  id: string;
  name: string;
  owner: string;
  description: string;
  /** Per 1M tokens, like "$0.75"; null when AI Gateway lists no price. */
  price: { in: string; out: string } | null;
  free: boolean;
  privacy: "trains" | "unclear" | null;
  recommended: boolean;
}
/** Vercel's reading for the last hour, across all its customers; null where it measured nothing. */
export interface ModelSpeed {
  startMs: number | null;
  tokensPerSecond: number | null;
}
export interface TextModelSpeeds {
  /** A model that could not be read is missing. */
  speeds: Record<string, ModelSpeed>;
  /** This workspace's own typical (median) response time per model. */
  own: Record<string, { ms: number; count: number }>;
}
export type ModelRatings = Record<string, { average: number; count: number }>;
export interface TextModelsReply {
  models: TextModel[] | null;
  /** Still on AI Gateway, but left out of the picker. */
  others: string[];
  ratings: ModelRatings;
}

export interface Settings {
  aiProvider: AiProviderId;
  gatewayModel: string;
  anthropicModel: string;
  ollamaModel: string;
  systemInstruction: string;
  timezone: string;
  /** Most the Motion tab may spend per calendar month, in US dollars. 0 turns it off. */
  motionMonthlyCapUsd: number;
  /** AI budget per calendar month for the whole workspace, in US dollars. 0 means none. */
  aiBudgetUsd: number;
  aiBudgetWarnPct: number;
  aiBudgetWhenOver: "pause" | "warn";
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
    /** What else the server said with the refusal. */
    readonly data: Record<string, unknown> | null = null,
  ) {
    super(message);
  }
}

/** Called when the server says the session ended, so the app can return to sign-in. */
let onSignedOut: (() => void) | null = null;
export const setSignedOutHandler = (fn: () => void) => (onSignedOut = fn);

/** Status of an ApiError raised because the caller aborted the request (the Stop button). */
export const STOPPED = 499;

/** JSON request to the API. Feature clients in web/src/lib/*Api.ts use it too. */
export async function request<T>(method: string, url: string, body?: unknown, signal?: AbortSignal): Promise<T> {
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
  if (!res.ok) throw new ApiError(data?.error ?? `Request failed (${res.status}).`, res.status, data);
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
  /** Whether Facebook offered a file to play; null when it could not be asked. */
  playable: boolean | null;
}
/** A movie Facebook holds until its time. `id` is Facebook's; `batchId` is the movie's page here. */
export interface ScheduledVideo extends PageVideo {
  batchId: string;
  scheduledFor: string;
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

/** What a thumbnail set on a posted video is. "earlier": one that was put back. */
export type ThumbnailKind = "artwork" | "frame_text" | "frame" | "upload" | "earlier";
/** One thumbnail changed on a posted video, with its result once there is one. Averages are views a day. */
export interface ThumbnailChange {
  id: string;
  videoId: string;
  title: string | null;
  format: VideoKind | null;
  permalink: string | null;
  kind: ThumbnailKind;
  changedAt: string;
  hasBefore: boolean;
  hasAfter: boolean;
  /** Null while it is being measured. */
  outcome: "better" | "worse" | "same" | "few_views" | "no_before" | "no_peers" | "too_short" | "no_views" | null;
  /** Against what was expected; only for better, worse and same. */
  percent: number | null;
  before: number | null;
  after: number | null;
  expected: number | null;
  days: number;
  /** Changed again before its seven days were over. */
  cutShort: boolean;
  day: number | null;
  readyAt: string | null;
  /** The newest change of its video. */
  latest: boolean;
}
export interface KindResult {
  kind: Exclude<ThumbnailKind, "earlier">;
  results: number;
  /** Null until 3 changes have a result. */
  percent: number | null;
}
export interface ThumbnailResults {
  changes: ThumbnailChange[];
  kinds: KindResult[];
  viewsSavedAt: string | null;
}
export interface ViewsDay {
  from: string;
  views: number | null;
  expected: number | null;
}
export interface ThumbnailResult {
  change: ThumbnailChange;
  beforeKind: ThumbnailKind | null;
  days: ViewsDay[];
  /** `kind` is null for the thumbnail from before the first change here. */
  earlier: { id: string; kind: ThumbnailKind | null; from: string | null; to: string }[];
}

/** An artwork model as the picker and Settings show it; names and prices come from AI Gateway. */
export interface ImageModel {
  id: string;
  gateway: string;
  /** Owner's name for it; empty means the Gateway's name. */
  label: string;
  api: "images" | "chat";
  name: string;
  owner: string;
  description: string;
  price: string | null;
  available: boolean;
  /** Can be given reference images (a character's set). */
  references: boolean;
}
export interface CatalogImageModel {
  gateway: string;
  name: string;
  owner: string;
  description: string;
  api: "images" | "chat";
  price: string | null;
}
export type SavedImageModel = Pick<ImageModel, "id" | "gateway" | "label" | "api">;

/** The person's own words for the art generator. Limits match MAX_ART_TITLE and MAX_ART_INSTRUCTIONS on the server. */
export interface ArtDirection {
  /** Title the model letters into the image; empty lets the AI pick a short one. */
  title: string;
  /** Added to the prompt the AI writes from the movie. */
  instructions: string;
}
/** What the artwork is made from: an uploaded photo or a video frame (neither is stored), an image from Assets, or a character. The last two are the super admin's. */
export type ArtworkReference = { jpeg: string } | { jpeg: string; frameAt: number } | { assetId: string } | { characterId: string };
export interface ArtworkRequest extends ArtDirection {
  model: string;
  aspect: NonNullable<Artwork["aspect"]>;
  reference?: ArtworkReference;
}
export const ART_TITLE_MAX = 60;
export const ART_INSTRUCTIONS_MAX = 600;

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
  /** Images that went with the prompt. */
  refsUsed: number;
  /** The moment (seconds) of the video frame it was repainted from. */
  frameAt: number | null;
  createdAt: string;
  appliedAt: string | null;
  createdByName: string | null;
}
export const artworkUrl = (id: string) => `/api/artwork/${enc(id)}/image`;
export const movieArtworkUrl = (batchId: string, artId: string) => `/api/batches/${enc(batchId)}/artwork/${enc(artId)}/image`;
type BatchResult = { batch: Batch; preflight: Preflight };
/** A rewrite of a movie's words that waits to be kept. */
export interface WordsNext {
  caption: string;
  hashtags: string[];
  titles: string[];
  tags: string[];
  model: string;
  costUsd: number | null;
}
/** `next`: a caption was there, so the new words wait. `youtube`: the tags kept for the Page's channel, when they were written. */
export type WordsResult = BatchResult & { request: AiRequestRef | null; next: WordsNext | null; youtube: SavedWords | null };

/** A fictional persona kept per Page. Its reference set goes with each prompt so the same person appears every time. */
export interface Character {
  id: string;
  pageId: string;
  name: string;
  look: string;
  voice: string;
  setIds: string[];
  createdAt: string;
  updatedAt: string;
}
export type CharacterFields = Pick<Character, "name" | "look" | "voice">;
/** Limits match LIMITS in server/src/studio/studio.ts. */
export const STUDIO_LIMITS = { name: 60, look: 1500, voice: 800, brief: 600, prompt: 1500, notes: 600, caption: 5000, set: 8, references: 4 } as const;

export type Shot = "portrait" | "three_quarter" | "profile" | "full_body" | "candid";
export type PhotoStyle = "phone" | "editorial" | "as_written";

export type MotionStatus = "draft" | "running" | "done" | "failed" | "stopped" | "saved" | "deleted";
export interface MotionVideo {
  id: string;
  pageId: string;
  characterId: string | null;
  characterName: string | null;
  imageId: string | null;
  title: string;
  format: PostFormat;
  prompt: string;
  orientation: "video" | "image";
  keepSound: boolean;
  mode: "std" | "pro";
  clipName: string;
  clipSec: number | null;
  status: MotionStatus;
  model: string;
  error: string | null;
  hasResult: boolean;
  estCostUsd: number | null;
  costUsd: number | null;
  batchId: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
}
export interface MotionBudget {
  capUsd: number;
  spentUsd: number;
  prices: { std: number; pro: number };
}
export interface MotionPicture {
  id: string;
  inSet: boolean;
  usable: boolean;
  why: string | null;
}
export interface MotionStart {
  /** A character's picture, or one uploaded for this video (motionPicture). */
  source: "character" | "upload";
  characterId: string | null;
  imageId: string | null;
  title: string;
  format: PostFormat;
  prompt: string;
  orientation: "video" | "image";
  keepSound: boolean;
  mode: "std" | "pro";
  clipSec: number;
  clipWidth: number | null;
  clipHeight: number | null;
}
export const motionVideoUrl = (id: string) => `/api/motion/${enc(id)}/video`;

export interface AiImage {
  id: string;
  characterId: string | null;
  postId: string | null;
  /** "reference": a clothes or background photo attached to a post. */
  purpose: "character" | "post" | "reference";
  source: "ai" | "upload";
  prompt: string;
  model: string | null;
  aspect: Artwork["aspect"];
  refsUsed: number;
  tokensIn: number | null;
  tokensOut: number | null;
  costUsd: number | null;
  rating: number | null;
  inSet: boolean;
  /** The images that went with the prompt, in the order sent: character images, then clothes, then background. */
  refIds: string[];
  createdAt: string;
}
export const aiImageUrl = (id: string) => `/api/ai-images/${enc(id)}/image`;

/** A photo post: a draft that saves as you work, or one already on Facebook. */
export type CaptionRefinement = "shorter" | "stronger_hook" | "warmer" | "in_voice" | "fix_spelling" | "custom";

export interface PhotoPost {
  id: string;
  pageId: string;
  status: "draft" | "scheduled" | "posted";
  /** "text": a status update with no photo. */
  kind: "photo" | "text";
  characterId: string | null;
  imageId: string | null;
  /** Every photo in the post, in order; the first is the cover. */
  imageIds: string[];
  /** Clothes and background photos sent with the prompt. */
  clothesId: string | null;
  backgroundId: string | null;
  prompt: string;
  style: PhotoStyle;
  /** Shot, mood and place presets (ids from /api/image-presets) and a whole outfit (from /api/wardrobe), or null. */
  shot: string | null;
  mood: string | null;
  outfit: string | null;
  outfitColour: string | null;
  /** An outfit built from pieces, instead of a whole one. */
  outfitCustom: CustomOutfit | null;
  outfitOccasion: string | null;
  /** A hairstyle from /api/wardrobe; null keeps the character's own hair. */
  hair: string | null;
  hairColour: string | null;
  hairBangs: string | null;
  place: string | null;
  environment: string | null;
  model: string | null;
  aspect: NonNullable<Artwork["aspect"]>;
  notes: string;
  caption: string;
  tagsText: string;
  aiLabel: boolean;
  permalink: string | null;
  createdAt: string;
  updatedAt: string;
  postedAt: string | null;
  /** While scheduled: when Facebook will publish it. */
  scheduledFor: string | null;
  /** From Plan a week: its plan, the idea in a few words, and the time picked for it. */
  planId: string | null;
  ideaTitle: string | null;
  plannedFor: string | null;
}
/** What went into a post, for the Posts list. Matches PostSummary in server/src/studio/postSummary.ts. */
export interface PostSummary {
  characterName: string | null;
  byName: string | null;
  /** The chosen image's model; null when there's no image or it was uploaded. */
  model: string | null;
  uploaded: boolean;
  /** AI images made for the post, kept or not. */
  imagesMade: number;
  /** Sum of the reported image costs; null when none was reported. */
  costUsd: number | null;
  models: { model: string; count: number; costUsd: number | null }[];
}
export type PhotoPostListItem = PhotoPost & { summary: PostSummary };
/** A posted post's exact Facebook text and who made it. */
export interface PostedMeta {
  message: string;
  byName: string | null;
}
/** Live numbers for a posted post, read from Facebook when it's opened. Null: Facebook didn't give that one. */
export interface PostStats {
  gone: boolean;
  reactions: number | null;
  comments: number | null;
  shares: number | null;
  views: number | null;
  viewers: number | null;
  checkedAt: string;
}
export type DraftPatch = Partial<
  Pick<PhotoPost, "characterId" | "imageId" | "imageIds" | "prompt" | "style" | "shot" | "mood" | "outfit" | "outfitColour" | "outfitCustom" | "outfitOccasion" | "hair" | "hairColour" | "hairBangs" | "place" | "environment" | "model" | "aspect" | "notes" | "caption" | "tagsText" | "aiLabel">
>;

/** A shot, mood or place preset: `line` is exactly what it adds to the image prompt. */
export interface ImagePreset {
  id: string;
  label: string;
  /** Shots and moods: one short line on the card. */
  blurb?: string;
  /** Places: the heading it's listed under. */
  group?: string;
  line: string;
  /** Made from your own photo: it has its own picture. Removed ones are only shown where they are still used. */
  own?: true;
  image?: string;
  archived?: boolean;
}
export interface OutfitColour {
  id: string;
  label: string;
  hex: string;
}
/** Time of day or weather at a place. */
export interface PlaceEnvironment {
  id: string;
  label: string;
}
export interface ImagePresets {
  shots: ImagePreset[];
  moods: ImagePreset[];
  colours: OutfitColour[];
  places: ImagePreset[];
  environments: PlaceEnvironment[];
}

/** Photos in one post (server MAX_PHOTOS). */
export const MAX_PHOTOS = 10;

export const api = {
  imagePresets: () => request<ImagePresets>("GET", "/api/image-presets"),
  // Auth
  login: (email: string, password: string) => request<{ ok: true }>("POST", "/api/auth/login", { email, password }),
  logout: () => request<{ ok: true }>("POST", "/api/auth/logout"),
  forgot: (email: string) => request<{ ok: true }>("POST", "/api/auth/forgot", { email }),
  requestAccess: (input: { name: string; email: string; pages: string }) => request<{ ok: true }>("POST", "/api/auth/request-access", input),
  linkInfo: (token: string) => request<{ email: string; name: string; purpose: "invite" | "reset" }>("POST", "/api/auth/link", { token }),
  setPassword: (token: string, password: string, name?: string) => request<{ ok: true }>("POST", "/api/auth/set-password", { token, password, name }),
  me: () => request<Me>("GET", "/api/me"),
  saveThumbnailDefault: (pageId: string, design: Design) => request<{ ok: true }>("PUT", `/api/pages/${enc(pageId)}/thumbnail-default`, design),

  // Pages
  pages: () => request<ListedPage[]>("GET", "/api/pages"),
  connect: (token: string) => request<{ pages: Page[] }>("POST", "/api/pages/connect", { token }),
  disconnect: (id: string) => request<{ ok: true }>("DELETE", `/api/pages/${enc(id)}`),
  /** `part` syncs one half (the Page's posts and numbers, or its earnings); without it, both. */
  sync: (id: string, part?: "page" | "earnings") => request<{ posts: number; problems: string[] }>("POST", `/api/pages/${enc(id)}/sync`, part ? { part } : undefined),
  earnings: (id: string, days: EarningsPeriod) => request<Earnings>("GET", `/api/pages/${enc(id)}/earnings?days=${days}`),
  setRules: (id: string, rules: string[]) => request<Page>("PUT", `/api/pages/${enc(id)}/rules`, { rules }),
  // A Page's own AI Gateway key (super admin). Write-only: the API only says whether one is saved.
  gatewayKey: (id: string) => request<{ hasKey: boolean }>("GET", `/api/pages/${enc(id)}/ai-gateway-key`),
  setGatewayKey: (id: string, key: string | null) => request<{ hasKey: boolean }>("PUT", `/api/pages/${enc(id)}/ai-gateway-key`, { key }),
  pageSettings: (id: string) => request<{ settings: PageSettings }>("GET", `/api/pages/${enc(id)}/settings`),
  savePageSettings: (id: string, settings: PageSettings, rules: string[]) =>
    request<{ settings: PageSettings; page: Page }>("PUT", `/api/pages/${enc(id)}/settings`, { settings, rules }),
  polish: (
    body: { kind: "instruction" | "rules"; text: string; pageId?: string; ai?: { aiProvider: PageSettings["aiProvider"]; aiModel: string } },
    signal?: AbortSignal,
  ) => request<{ text: string; provider: string }>("POST", "/api/ai/polish", body, signal),
  draftInstruction: (id: string, body: { settings: PageSettings; rules: string[]; withoutInsights?: boolean; feedback?: string; previous?: string }) =>
    request<InstructionDraft>("POST", `/api/pages/${enc(id)}/instruction-draft`, body),
  scheduledVideos: (pageId: string, kind: VideoKind, signal?: AbortSignal) =>
    request<{ videos: ScheduledVideo[] }>("GET", `/api/pages/${enc(pageId)}/scheduled-videos?kind=${kind}`, undefined, signal),
  postScheduledNow: (batchId: string) => request<{ batch: Batch }>("POST", `/api/batches/${enc(batchId)}/post-now`, {}),
  pageVideos: (pageId: string, kind: VideoKind, after?: string | null, signal?: AbortSignal) =>
    request<{ videos: PageVideo[]; next: string | null }>(
      "GET",
      `/api/pages/${enc(pageId)}/videos?kind=${kind}${after ? `&after=${enc(after)}` : ""}`,
      undefined,
      signal,
    ),
  /** Searches one batch of older videos, from where the list or the last batch ended. */
  searchVideos: (pageId: string, kind: VideoKind, q: string, after: string, signal?: AbortSignal) =>
    request<{ videos: PageVideo[]; checked: string[]; oldest: string | null; next: string | null }>(
      "GET",
      `/api/pages/${enc(pageId)}/video-search?kind=${kind}&q=${enc(q)}&after=${enc(after)}`,
      undefined,
      signal,
    ),
  /** Pinned in this app, the last pinned first. Without a kind, only the pins of both lists, without their videos. */
  pinnedVideos: (pageId: string, kind?: VideoKind, signal?: AbortSignal) =>
    request<{ pins: { videoId: string; kind: VideoKind }[]; videos: PageVideo[] }>("GET", `/api/pages/${enc(pageId)}/pinned-videos${kind ? `?kind=${kind}` : ""}`, undefined, signal),
  /** A movie Facebook no longer has, as a new movie with its words and thumbnail, to post again from its page. */
  repostMovie: (id: string) => request<{ batch: Batch }>("POST", `/api/batches/${enc(id)}/repost`, {}),
  /** Copies a video that is on the Page into a new movie, ready to post again. `api.publish` then posts it. */
  repostVideo: (pageId: string, videoId: string, body: { kind: VideoKind; title: string; caption: string }) =>
    request<{ batch: Batch }>("POST", `/api/pages/${enc(pageId)}/videos/${enc(videoId)}/repost`, body),
  pinVideo: (pageId: string, videoId: string, kind: VideoKind) => request<{ ok: true }>("PUT", `/api/pages/${enc(pageId)}/videos/${enc(videoId)}/pin`, { kind }),
  /** Without a kind, from both lists. */
  unpinVideo: (pageId: string, videoId: string, kind?: VideoKind) =>
    request<{ ok: true }>("DELETE", `/api/pages/${enc(pageId)}/videos/${enc(videoId)}/pin${kind ? `?kind=${kind}` : ""}`),
  videoStats: (pageId: string, kind: VideoKind, ids: string[]) =>
    request<{ stats: Record<string, VideoStats> }>("GET", `/api/pages/${enc(pageId)}/video-stats?kind=${kind}&ids=${ids.map(enc).join(",")}`),
  /** A fresh, short-lived link to play one of the Page's videos. */
  videoPlay: (pageId: string, videoId: string, signal?: AbortSignal) =>
    request<{ url: string }>("GET", `/api/pages/${enc(pageId)}/videos/${enc(videoId)}/play`, undefined, signal),
  /** The video served by this app, so frames can be copied from it. */
  videoFile: (pageId: string, videoId: string) => `/api/pages/${enc(pageId)}/videos/${enc(videoId)}/file`,
  videoFrames: (pageId: string, videoId: string) => request<{ frames: Frame[] }>("GET", `/api/pages/${enc(pageId)}/videos/${enc(videoId)}/frames`),
  useFrame: (pageId: string, videoId: string, frameId: string) =>
    request<{ thumbnail: string | null }>("POST", `/api/pages/${enc(pageId)}/videos/${enc(videoId)}/frame`, { frameId }),
  thumbnailResults: (pageId: string) => request<ThumbnailResults>("GET", `/api/pages/${enc(pageId)}/thumbnail-results`),
  thumbnailResult: (id: string) => request<ThumbnailResult>("GET", `/api/thumbnail-changes/${enc(id)}`),
  thumbnailPicture: (id: string, side: "before" | "after") => `/api/thumbnail-changes/${enc(id)}/${side}`,
  /** Sets the thumbnail this change replaced on Facebook again. */
  putThumbnailBack: (id: string) => request<{ thumbnail: string | null }>("POST", `/api/thumbnail-changes/${enc(id)}/put-back`, {}),
  useImage: (pageId: string, videoId: string, jpeg: string, kind: "upload" | "frame" | "frame_text") =>
    request<{ thumbnail: string | null }>("POST", `/api/pages/${enc(pageId)}/videos/${enc(videoId)}/image`, { jpeg, kind }),
  videoArtwork: (pageId: string, videoId: string) => request<{ artwork: Artwork[] }>("GET", `/api/pages/${enc(pageId)}/videos/${enc(videoId)}/artwork`),
  generateArtwork: (
    pageId: string,
    videoId: string,
    kind: VideoKind,
    body: ArtworkRequest,
    signal?: AbortSignal,
  ) => request<{ artwork: Artwork }>("POST", `/api/pages/${enc(pageId)}/videos/${enc(videoId)}/artwork`, { kind, ...body }, signal),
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
  generateMovieArtwork: (id: string, body: ArtworkRequest, signal?: AbortSignal) =>
    request<{ artwork: Artwork }>("POST", `/api/batches/${enc(id)}/artwork`, body, signal),
  deleteMovieArtwork: (id: string, artId: string) => request<{ ok: true }>("DELETE", `/api/batches/${enc(id)}/artwork/${enc(artId)}`),
  setMovieThumbnail: (id: string, body: { jpeg: string; source: "upload" | "frame" | "artwork"; artworkId?: string }) =>
    request<{ batch: Batch; preflight: Preflight }>("POST", `/api/batches/${enc(id)}/thumbnail-image`, body),
  dashboard: (id: string) => request<Dashboard>("GET", `/api/pages/${enc(id)}/dashboard`),
  strategy: (id: string) => request<Strategy>("POST", `/api/pages/${enc(id)}/strategy`),

  // Persona studio: characters, their reference sets, and photo posts (super admin)
  characters: (pageId: string) => request<{ characters: Character[] }>("GET", `/api/pages/${enc(pageId)}/characters`),
  createCharacter: (pageId: string, fields: CharacterFields) => request<{ character: Character }>("POST", `/api/pages/${enc(pageId)}/characters`, fields),
  draftPersona: (pageId: string, brief: string, signal?: AbortSignal) =>
    request<{ draft: CharacterFields & { provider: string } }>("POST", `/api/pages/${enc(pageId)}/characters/draft`, { brief }, signal),
  updateCharacter: (id: string, fields: Partial<CharacterFields>) => request<{ character: Character }>("PATCH", `/api/characters/${enc(id)}`, fields),
  deleteCharacter: (id: string) => request<{ ok: true }>("DELETE", `/api/characters/${enc(id)}`),
  characterImages: (id: string) => request<{ images: AiImage[] }>("GET", `/api/characters/${enc(id)}/images`),
  generateCharacterImage: (id: string, body: { shot: Shot; model: string; aspect: NonNullable<Artwork["aspect"]>; notes?: string }, signal?: AbortSignal) =>
    request<{ image: AiImage; character: Character }>("POST", `/api/characters/${enc(id)}/images`, body, signal),
  uploadCharacterImage: (id: string, jpeg: string) => request<{ image: AiImage; character: Character }>("POST", `/api/characters/${enc(id)}/uploads`, { jpeg }),
  patchAiImage: (id: string, patch: { inSet?: boolean; rating?: number | null }) =>
    request<{ image: AiImage; character: Character | null }>("PATCH", `/api/ai-images/${enc(id)}`, patch),
  deleteAiImage: (id: string) => request<{ ok: true; character: Character | null }>("DELETE", `/api/ai-images/${enc(id)}`),
  photoPosts: (pageId: string) => request<{ posts: PhotoPostListItem[] }>("GET", `/api/pages/${enc(pageId)}/photo-posts`),
  createDraft: (pageId: string, kind: "photo" | "text" = "photo") => request<{ post: PhotoPost }>("POST", `/api/pages/${enc(pageId)}/photo-posts`, { kind }),
  photoPostStats: (id: string) => request<{ stats: PostStats }>("GET", `/api/photo-posts/${enc(id)}/stats`),
  photoPost: (id: string) => request<{ post: PhotoPost; images: AiImage[]; posted: PostedMeta | null }>("GET", `/api/photo-posts/${enc(id)}`),
  saveDraft: (id: string, patch: DraftPatch) => request<{ post: PhotoPost }>("PATCH", `/api/photo-posts/${enc(id)}`, patch),
  clearDraft: (id: string) => request<{ post: PhotoPost }>("POST", `/api/photo-posts/${enc(id)}/clear`, {}),
  deleteDraft: (id: string) => request<{ ok: true }>("DELETE", `/api/photo-posts/${enc(id)}`),
  addAssetsToPost: (id: string, assetIds: string[]) => request<{ post: PhotoPost; images: AiImage[] }>("POST", `/api/photo-posts/${enc(id)}/assets`, { assetIds }),
  generatePostImage: (
    id: string,
    body: { characterId: string | null; prompt: string; style: PhotoStyle; shot: string | null; mood: string | null; outfit: string | null; outfitColour: string | null; outfitCustom: CustomOutfit | null; outfitOccasion: string | null; hair: string | null; hairColour: string | null; hairBangs: string | null; place: string | null; environment: string | null; model: string; aspect: NonNullable<Artwork["aspect"]> },
    signal?: AbortSignal,
  ) => request<{ image: AiImage; post: PhotoPost }>("POST", `/api/photo-posts/${enc(id)}/images`, body, signal),
  setPostReference: (id: string, kind: "clothes" | "background", jpeg: string) =>
    request<{ post: PhotoPost }>("PUT", `/api/photo-posts/${enc(id)}/references/${kind}`, { jpeg }),
  removePostReference: (id: string, kind: "clothes" | "background") => request<{ post: PhotoPost }>("DELETE", `/api/photo-posts/${enc(id)}/references/${kind}`),
  uploadPostImage: (id: string, jpeg: string) => request<{ image: AiImage; post: PhotoPost }>("POST", `/api/photo-posts/${enc(id)}/uploads`, { jpeg }),
  postCaption: (
    pageId: string,
    body: { characterId: string | null; scene: string; notes?: string; refinement?: CaptionRefinement; current?: string; textOnly?: boolean },
    signal?: AbortSignal,
  ) => request<{ caption: string; hashtags: string[]; provider: string; request: AiRequestRef | null }>("POST", `/api/pages/${enc(pageId)}/post-caption`, body, signal),
  /** "Show prompt" for a caption: the instructions it would be written from. No AI call. */
  postCaptionPrompt: (pageId: string, body: { characterId: string | null; scene: string; notes?: string; refinement?: CaptionRefinement; current?: string; textOnly?: boolean }) =>
    request<{ system: string; prompt: string }>("POST", `/api/pages/${enc(pageId)}/post-caption`, { ...body, preview: true }),
  publishPost: (id: string, hashtags: string[]) => request<{ post: PhotoPost }>("POST", `/api/photo-posts/${enc(id)}/publish`, { hashtags }),
  photoPostSlots: (id: string) => request<Slots>("GET", `/api/photo-posts/${enc(id)}/slots`),
  schedulePost: (id: string, hashtags: string[], scheduledFor: string) =>
    request<{ post: PhotoPost }>("POST", `/api/photo-posts/${enc(id)}/schedule`, { hashtags, scheduledFor }),
  cancelSchedule: (id: string) => request<{ post: PhotoPost }>("DELETE", `/api/photo-posts/${enc(id)}/schedule`),

  // Batches
  batches: () => request<Batch[]>("GET", "/api/batches"),
  createBatch: (input: { title: string; format: PostFormat; pageId: string | null; youtubeId?: string; durationSec: number | null; width: number | null; height: number | null }) =>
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
  /** A movie's words in one go. `change` is what the person wants different; `tags` asks for YouTube's too. */
  writeWords: (id: string, body: { change?: string; current?: { caption: string; hashtags: string[] }; tags?: boolean }, signal?: AbortSignal) =>
    request<WordsResult>("POST", `/api/batches/${enc(id)}/words`, body, signal),
  keepWords: (id: string) => request<WordsResult>("POST", `/api/batches/${enc(id)}/words/keep`),
  wordsPrompt: (id: string) => request<{ prompt: string | null }>("GET", `/api/batches/${enc(id)}/words/prompt`),
  /** `id` is the AI request that wrote the caption. */
  rateCaption: (id: string, rating: number | null) => request<{ rating: number | null }>("PUT", `/api/captions/${enc(id)}/rating`, { rating }),
  slots: (id: string) => request<Slots>("GET", `/api/batches/${enc(id)}/slots`),
  /** `youtube`: its copy for the Page's channel, or null for Facebook only. */
  publish: (id: string, mode: "now" | "schedule", scheduledFor: string | undefined, youtube: YouTubeAsk | null, instagram: InstagramAsk | null = null) =>
    request<{ batch: Batch }>("POST", `/api/batches/${enc(id)}/publish`, { mode, scheduledFor, youtube, instagram }),
  continueUpload: (id: string) => request<{ batch: Batch }>("POST", `/api/batches/${enc(id)}/publish/continue`, {}),

  // Settings
  // Upload → Motion (super admin): Kling motion control
  motion: (pageId: string) => request<{ budget: MotionBudget; open: MotionVideo | null }>("GET", `/api/motion?pageId=${enc(pageId)}`),
  motionPictures: (characterId: string) => request<{ pictures: MotionPicture[] }>("GET", `/api/characters/${enc(characterId)}/motion-pictures`),
  motionDraft: (body: { pageId: string; name: string; size: number; contentType: string }) => request<{ id: string; url: string }>("POST", "/api/motion", body),
  motionPicture: (id: string, body: { size: number; contentType: "image/jpeg" | "image/png" }) => request<{ url: string }>("POST", `/api/motion/${enc(id)}/picture`, body),
  motionStart: (id: string, body: MotionStart) => request<{ motion: MotionVideo }>("POST", `/api/motion/${enc(id)}/start`, body),
  motionGet: (id: string) => request<{ motion: MotionVideo }>("GET", `/api/motion/${enc(id)}`),
  motionStop: (id: string) => request<{ motion: MotionVideo }>("POST", `/api/motion/${enc(id)}/stop`),
  motionSave: (id: string) => request<{ batchId: string }>("POST", `/api/motion/${enc(id)}/save`),
  motionDelete: (id: string) => request<{ ok: true }>("DELETE", `/api/motion/${enc(id)}`),
  settings: () => request<{ settings: Settings; defaultInstruction: string }>("GET", "/api/settings"),
  saveSettings: (patch: Partial<Settings>) => request<{ settings: Settings }>("PUT", "/api/settings", patch),
  textModels: () => request<TextModelsReply>("GET", "/api/settings/gateway-models"),
  textModelSpeeds: () => request<TextModelSpeeds>("GET", "/api/settings/gateway-speeds"),
  // This workspace's own AI keys (super admin). Write-only: the API only says how each one ends.
  aiKeys: () => request<{ keys: AiKey[] }>("GET", "/api/settings/ai-keys"),
  setAiKey: (provider: AiProviderId, key: string | null, signal?: AbortSignal) =>
    request<{ keys: AiKey[]; aiProvider: AiProviderId }>("PUT", `/api/settings/ai-keys/${provider}`, { key }, signal),
  ollamaModels: () => request<{ url: string; cloud: boolean; models: string[] | null }>("GET", "/api/settings/ollama-models"),

  // Users
  users: () => request<User[]>("GET", "/api/users"),
  invite: (input: { email: string; name: string; pageIds: string[]; uploadsPerDay: number; aiPerDay: number }) => request<User>("POST", "/api/users", input),
  updateUser: (id: string, patch: Partial<Pick<User, "name" | "uploadsPerDay" | "aiPerDay" | "pageIds">> & { status?: "active" | "disabled" }) =>
    request<User>("PATCH", `/api/users/${enc(id)}`, patch),
  resendInvite: (id: string) => request<{ ok: true }>("POST", `/api/users/${enc(id)}/resend`),
  accessRequests: () => request<AccessRequest[]>("GET", "/api/access-requests"),
  declineRequest: (id: string) => request<{ ok: true }>("DELETE", `/api/access-requests/${enc(id)}`),
};

export const mediaUrl = (b: Batch, kind: "video" | "thumbnail") => `/api/batches/${enc(b.id)}/${kind}?v=${enc(b.updatedAt)}`;

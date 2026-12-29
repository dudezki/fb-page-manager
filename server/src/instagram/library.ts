import { currentWorkspace } from "../workspace.js";
import { q } from "../db.js";
import { graphDelete, graphGet, graphPost, GraphError, inspectToken } from "../facebook/graph.js";
import { getPageToken } from "../facebook/pages.js";
import { playLink } from "../facebook/playLink.js";
import { dropInstagramNotes } from "../inbox/store.js";
import { InstagramError, instagramOpen } from "./access.js";
import { getAccount, type LinkedAccount } from "./account.js";

/**
 * What is on a Page's Instagram account: every Reel and photo, posted from here or not, with Instagram's own numbers.
 * Read from Instagram each time and passed on; nothing of it is stored. Super admin only (the routes check).
 */
export interface AccountPost {
  id: string;
  kind: "reel" | "video" | "photo";
  caption: string;
  /** How many pictures and videos an album has; 1 for anything else. */
  items: number;
  createdAt: string | null;
  thumbnail: string | null;
  /** Instagram gives a file to play. It gives none for some Reels with licensed music. */
  playable: boolean;
  url: string | null;
  /** Null where Instagram gives no number: not allowed yet, hidden, or too old. */
  views: number | null;
  likes: number | null;
  comments: number | null;
  commentsOn: boolean;
  /** Known only for a movie posted from here: Instagram gives no length. */
  durationSec: number | null;
  /** The same video on this Page. `batchId`: its movie in this app. */
  facebook: { videoId: string | null; batchId: string | null } | null;
}
/** What the Page's token may do beyond listing, each with a permission of its own. */
export interface Rights {
  numbers: boolean;
  comments: boolean;
  remove: boolean;
}
export interface AccountPosts {
  /** Null when the Page has no account, or Instagram is off for the workspace. */
  account: { username: string; followers: number | null; posts: number | null } | null;
  reconnect: boolean;
  rights: Rights;
  posts: AccountPost[];
  /** Where the next page starts. */
  next: string | null;
}
export interface PostDetails extends AccountPost {
  reached: number | null;
  saves: number | null;
  averageWatchSec: number | null;
  rights: Rights;
}

const PERMISSIONS = { numbers: "instagram_manage_insights", comments: "instagram_manage_comments", remove: "instagram_manage_contents" } as const;
const NONE: Rights = { numbers: false, comments: false, remove: false };

/** What the token may do. When Facebook won't say, everything is offered, and a refusal names what is missing. */
export async function rightsOf(token: string): Promise<Rights> {
  const scopes = (await inspectToken(token).catch(() => null))?.scopes;
  const has = (p: string) => !scopes || scopes.includes(p);
  return { numbers: has(PERMISSIONS.numbers), comments: has(PERMISSIONS.comments), remove: has(PERMISSIONS.remove) };
}
/** The permissions for managing posts that the Page's token hasn't been given, for Settings. */
export async function missingPermissions(pageId: string): Promise<string[]> {
  const token = await getPageToken(pageId);
  if (!token) return [];
  const rights = await rightsOf(token);
  return (Object.keys(PERMISSIONS) as (keyof Rights)[]).filter((k) => !rights[k]).map((k) => PERMISSIONS[k]);
}

export interface GraphMedia {
  id: string;
  caption?: string;
  media_type?: "IMAGE" | "VIDEO" | "CAROUSEL_ALBUM";
  media_product_type?: string;
  media_url?: string;
  thumbnail_url?: string;
  permalink?: string;
  timestamp?: string;
  like_count?: number;
  comments_count?: number;
  is_comment_enabled?: boolean;
  owner?: { id: string };
  username?: string;
  children?: { data?: { media_type?: string; media_url?: string; thumbnail_url?: string }[] };
}
const FIELDS = "id,caption,media_type,media_product_type,media_url,thumbnail_url,permalink,timestamp,like_count,comments_count,is_comment_enabled,children{media_type,media_url,thumbnail_url}";
const PAGE_SIZE = 24;
/** Requests at once for the numbers of a page of posts. */
const AT_ONCE = 8;

const whole = (n: unknown) => (typeof n === "number" && Number.isFinite(n) && n >= 0 ? Math.floor(n) : null);
const web = (u: unknown) => (typeof u === "string" && u.startsWith("https://") ? u : null);
const picture = (m: { media_type?: string; media_url?: string; thumbnail_url?: string } | undefined) => web(m?.thumbnail_url) ?? (m?.media_type === "IMAGE" ? web(m.media_url) : null);

/** The picture that stands for a post; an album's is its first one's. */
export const mediaPicture = (m: GraphMedia) => (m.media_type === "CAROUSEL_ALBUM" ? (picture(m.children?.data?.[0]) ?? picture(m)) : picture(m));

function toPost(m: GraphMedia, twin: Twin | undefined): AccountPost {
  const album = m.media_type === "CAROUSEL_ALBUM";
  const parts = m.children?.data ?? [];
  return {
    id: m.id,
    kind: m.media_product_type === "REELS" ? "reel" : m.media_type === "VIDEO" ? "video" : "photo",
    caption: m.caption ?? "",
    items: album ? Math.max(1, parts.length) : 1,
    createdAt: m.timestamp && !Number.isNaN(Date.parse(m.timestamp)) ? new Date(m.timestamp).toISOString() : null,
    thumbnail: mediaPicture(m),
    playable: m.media_type === "VIDEO" && !!playLink(m.media_url),
    url: web(m.permalink),
    views: null,
    likes: whole(m.like_count),
    comments: whole(m.comments_count),
    commentsOn: m.is_comment_enabled !== false,
    durationSec: twin?.durationSec ?? null,
    facebook: twin?.videoId ? { videoId: twin.videoId, batchId: twin.batchId } : null,
  };
}

interface Twin { videoId: string | null; batchId: string | null; durationSec: number | null }
/** Which of these posts went up from this Page, by Instagram's id. */
async function twinsOf(pageId: string, ids: string[]): Promise<Map<string, Twin>> {
  if (!ids.length) return new Map();
  const rows = await q<{ media_id: string; video: string | null; batch_id: string | null; seconds: number | null }>(
    `SELECT i.media_id, COALESCE(i.fb_video_id, b.fb_video_id) AS video, i.batch_id, b.duration_sec AS seconds
     FROM instagram_posts i JOIN instagram_accounts a ON a.id = i.account_ref LEFT JOIN batches b ON b.id = i.batch_id
     WHERE i.workspace_id = $1 AND a.page_id = $2 AND i.media_id = ANY($3)`,
    [currentWorkspace(), pageId, ids],
  );
  return new Map(rows.map((r) => [r.media_id, { videoId: r.video, batchId: r.batch_id, durationSec: r.seconds === null ? null : Number(r.seconds) }]));
}

type Insights = { data?: { name?: string; values?: { value?: unknown }[]; total_value?: { value?: unknown } }[] };
async function insights(id: string, token: string, metrics: string[]): Promise<Record<string, number | null>> {
  const r = await graphGet<Insights>(`${id}/insights`, token, { metric: metrics.join(",") });
  return Object.fromEntries((r.data ?? []).map((d) => [d.name ?? "", whole(d.values?.[0]?.value ?? d.total_value?.value)]));
}
/** Each post's views. One Instagram won't report on stays without a number; a refusal for all of them ends the asking. */
async function addViews(posts: AccountPost[], token: string): Promise<boolean> {
  let allowed = true;
  let stop = false;
  const left = [...posts];
  const worker = async () => {
    for (let p = left.shift(); p && !stop; p = left.shift()) {
      try {
        p.views = (await insights(p.id, token, ["views"])).views ?? null;
      } catch (e) {
        if (!(e instanceof GraphError)) continue;
        if (e.isPermission && /permission/i.test(e.message)) allowed = !(stop = true);
        else if (e.isRateLimit || e.isTokenProblem) stop = true;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(AT_ONCE, posts.length) }, worker));
  return allowed;
}

/** Instagram's fault in words for the person. */
function inWords(e: unknown, asked: "list" | "read" | "change" | "delete" = "read", permission?: string): never {
  if (e instanceof InstagramError) throw e;
  const changes = asked === "change" || asked === "delete";
  // No answer, or a fault of Instagram's own: the change may have arrived all the same.
  if (changes && (!(e instanceof GraphError) || e.httpStatus >= 500 || e.code === 1 || e.code === 2)) throw new InstagramError("Instagram didn't answer, so it may have been done. Reload the list to see.", 502, e);
  if (!(e instanceof GraphError)) throw new InstagramError("Couldn't reach Instagram.", 502);
  console.warn(JSON.stringify({ event: "instagram_library_failed", asked, code: e.code, subcode: e.subcode }));
  if (e.isTokenProblem) throw new InstagramError("Instagram needs the Page reconnected.", 409);
  if (e.isRateLimit) throw new InstagramError("Instagram's limit for this app is reached. Wait a while and try again.", 503);
  if (e.subcode === 2207073) throw new InstagramError("Instagram doesn't let apps delete this post. Delete it in Instagram.", 409);
  if (e.code === 100 && e.subcode === 33) throw new InstagramError("Instagram no longer has this post.", 404);
  if (e.isPermission) throw new InstagramError(permission ? `Page Manager isn't allowed to do this yet. It needs ${permission}.` : "Page Manager isn't allowed to read this account. Check its permissions in Settings.", 409);
  if (asked === "list") throw new InstagramError("Couldn't load the account's posts.", 502);
  throw new InstagramError(asked === "read" ? "Couldn't load this from Instagram." : `Instagram didn't accept this${asked === "delete" ? "" : " change"}. Try again.`, 502, changes ? e : undefined);
}

/** The Page's account and token. `lost`: it can't be reached until the Page is reconnected. */
async function reach(pageId: string): Promise<{ account: LinkedAccount; token: string | null } | null> {
  const account = await getAccount(pageId);
  if (!account || !instagramOpen()) return null;
  return { account, token: account.needsReconnect ? null : await getPageToken(pageId) };
}

export async function accountPosts(pageId: string, cursor?: string): Promise<AccountPosts> {
  const here = await reach(pageId);
  if (!here) return { account: null, reconnect: false, rights: NONE, posts: [], next: null };
  const { account, token } = here;
  const known = { username: account.username, followers: account.followers, posts: null };
  const lost: AccountPosts = { account: known, reconnect: true, rights: NONE, posts: [], next: null };
  if (!token) return lost;
  try {
    const [list, totals, rights] = await Promise.all([
      graphGet<{ data?: GraphMedia[]; paging?: { cursors?: { after?: string }; next?: string } }>(`${account.id}/media`, token, { fields: FIELDS, limit: PAGE_SIZE, after: cursor }),
      // Only for the bar at the bottom: the list stands without it.
      graphGet<{ followers_count?: number; media_count?: number }>(account.id, token, { fields: "followers_count,media_count" }).catch(() => null),
      rightsOf(token),
    ]);
    const media = list.data ?? [];
    const twins = await twinsOf(pageId, media.map((m) => m.id));
    const posts = media.map((m) => toPost(m, twins.get(m.id)));
    if (rights.numbers) rights.numbers = await addViews(posts, token);
    return {
      account: { ...known, followers: whole(totals?.followers_count) ?? known.followers, posts: whole(totals?.media_count) },
      reconnect: false,
      rights,
      posts,
      next: list.paging?.next ? (list.paging.cursors?.after ?? null) : null,
    };
  } catch (e) {
    if (e instanceof GraphError && e.isTokenProblem) return lost;
    return inWords(e, "list");
  }
}

/** One post of the Page's own account, as Instagram has it now. Refuses any other account's. */
async function own(pageId: string, postId: string): Promise<{ media: GraphMedia; token: string }> {
  const here = await reach(pageId);
  if (!here) throw new InstagramError("This Page has no Instagram account.", 409);
  if (!here.token) throw new InstagramError("Instagram needs the Page reconnected.", 409);
  let media: GraphMedia;
  try {
    media = await graphGet<GraphMedia>(postId, here.token, { fields: `${FIELDS},owner,username` });
  } catch (e) {
    return inWords(e);
  }
  if (media.owner ? media.owner.id !== here.account.id : media.username !== here.account.username) throw new InstagramError("That post isn't on this account.", 404);
  return { media, token: here.token };
}

export async function postDetails(pageId: string, postId: string): Promise<PostDetails> {
  const { media, token } = await own(pageId, postId);
  const [rights, twins] = await Promise.all([rightsOf(token), twinsOf(pageId, [media.id])]);
  const post = toPost(media, twins.get(media.id));
  let n: Record<string, number | null> = {};
  if (rights.numbers) {
    try {
      n = await insights(media.id, token, ["views", "reach", "saved", ...(post.kind === "reel" ? ["ig_reels_avg_watch_time"] : [])]);
    } catch (e) {
      // The numbers are missing; the post can still be read and managed.
      if (e instanceof GraphError && e.isPermission && /permission/i.test(e.message)) rights.numbers = false;
    }
  }
  const watch = n.ig_reels_avg_watch_time ?? null;
  // Meta's page names no unit for the average watch time; the values are milliseconds.
  return { ...post, views: n.views ?? null, reached: n.reach ?? null, saves: n.saved ?? null, averageWatchSec: watch === null ? null : Math.round(watch / 1000), rights };
}

/** A fresh link to play one: Instagram's links expire, so none is kept. */
export async function playPost(pageId: string, postId: string): Promise<{ url: string }> {
  const { media } = await own(pageId, postId);
  const url = media.media_type === "VIDEO" ? playLink(media.media_url) : null;
  if (!url) throw new InstagramError("Instagram gives no file for this one. Watch it on Instagram.", 404);
  return { url };
}

/** Turns comments on or off. The post's Facebook twin is never touched. */
export async function setComments(pageId: string, postId: string, on: boolean): Promise<{ commentsOn: boolean }> {
  const { media, token } = await own(pageId, postId);
  try {
    await graphPost(media.id, token, { comment_enabled: on });
  } catch (e) {
    return inWords(e, "change", PERMISSIONS.comments);
  }
  return { commentsOn: on };
}

/**
 * Deletes a post from the Page's own account, for good. The Facebook post stays. What this app noted about the copy goes
 * too, so no video keeps saying it is on Instagram.
 */
export async function deletePost(pageId: string, postId: string): Promise<void> {
  const { media, token } = await own(pageId, postId);
  try {
    await graphDelete(media.id, token);
  } catch (e) {
    return inWords(e, "delete", PERMISSIONS.remove);
  }
  await q("DELETE FROM instagram_posts i USING instagram_accounts a WHERE a.id = i.account_ref AND i.workspace_id = $1 AND a.page_id = $2 AND i.media_id = $3", [currentWorkspace(), pageId, media.id]);
  // Its comments went with it.
  await q("DELETE FROM inbox_threads WHERE page_id = $1 AND source = 'instagram' AND post_id = $2", [pageId, media.id]);
  await dropInstagramNotes([pageId]);
}

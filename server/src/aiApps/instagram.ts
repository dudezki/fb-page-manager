import { throttle, type User } from "../auth.js";
import type { Batch } from "../batches/repository.js";
import { inspectToken } from "../facebook/graph.js";
import { getPageToken, type Page } from "../facebook/pages.js";
import { getThread, listItems, listThreads, type Thread } from "../inbox/store.js";
import { instagramOpen } from "../instagram/access.js";
import { getAccount, lookUp, refresh, saveSettings, type LinkedAccount } from "../instagram/account.js";
import { writeCaption } from "../instagram/captions.js";
import { hideOnInstagram, instagramInbox, replyOnInstagram, syncInstagramComments } from "../instagram/comments.js";
import { copiesOn, facebookCopy, laterState, sendLater, type Posted, type Source } from "../instagram/later.js";
import { accountPosts, deletePost, postDetails, setComments, type AccountPost, type Rights } from "../instagram/library.js";
import { cancelCopy, getCopy, retryCopy, unfit, unfitLater, type InstagramAsk, type InstagramCopy } from "../instagram/plan.js";
import { COVER_MAX_BYTES, releaseCopy, sweepFiles } from "../instagram/post.js";
import { changeCopy, plannedPosts, timeProblem } from "../instagram/schedule.js";
import { timezoneFor } from "../pageSettings.js";
import { InstagramAskSchema } from "../routes/instagramAsk.js";
import type { Action, Change } from "./actions.js";
import type { ToolName } from "./catalog.js";
import { AiToolError, pageVideo } from "./facebook.js";
import { handOver, mediaOf, type Media } from "./media.js";
import { movieFor, one, target, type Which } from "./youtube.js";

/**
 * A Page's Instagram account for AI apps. Nothing here talks to Instagram: it turns what an app asks for into calls to
 * the functions the app's own screens use (server/src/instagram), which check the account, its access and the limits.
 *
 * What Instagram told us (captions, comments, names) is only put in a request's `message` and `changes`, which the person
 * reads before a yes. They are dropped once the request is settled (actions.ts), so the activity log keeps none of it.
 */

const lines = (...l: (string | false | null | undefined)[]) => l.filter((x) => typeof x === "string").join("\n");
const onOff = (b: boolean | null) => (b === null ? "Not answered" : b ? "On" : "Off");
const short = (s: string, n = 140) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);
const SETTINGS = "Page Manager's Settings: the Page, Instagram";
/** What no app can change, and where a person can. */
const PROFILE = { edit_profile_url: "https://www.instagram.com/accounts/edit/", only_there: "The account's picture, name, username, bio and website can only be changed on Instagram, at edit_profile_url." };

// ---- Access --------------------------------------------------------------------------------------

/** What each permission on the Page's token is for. */
const NEEDED = {
  instagram_basic: "Read the account",
  pages_read_engagement: "Read the account",
  instagram_content_publish: "Post, and see how many posts went out today",
  instagram_manage_insights: "Views, reach, saves and watch time",
  instagram_manage_comments: "Read, answer and hide comments, turn them on or off",
  instagram_manage_contents: "Delete posts",
} as const;
type Permission = keyof typeof NEEDED;
const HOW = `The person who connected the Page grants it to Page Manager's app on Facebook, then presses Check again in ${SETTINGS}, or has you call instagram_check_account. The Page doesn't have to be reconnected for that.`;
const missing = (p: Permission) => `The Page's token doesn't have the Facebook permission ${p} (${NEEDED[p].toLowerCase()}). ${HOW}`;

/** The token's permissions, or null when Facebook won't say. Never the token. */
async function granted(pageId: string): Promise<string[] | null> {
  const token = await getPageToken(pageId);
  return (token && (await inspectToken(token).catch(() => null))?.scopes) || null;
}
/** Names a missing permission before anything is prepared. When Facebook won't say, its refusal names it later. */
async function need(pageId: string, p: Permission) {
  const has = await granted(pageId);
  if (has && !has.includes(p)) throw new AiToolError(missing(p));
}

async function connected(pageId: string): Promise<LinkedAccount> {
  if (!instagramOpen()) throw new AiToolError("Instagram isn't switched on for this workspace.");
  const a = await getAccount(pageId);
  if (!a) throw new AiToolError(`This Page has no Instagram account in Page Manager. The person can connect one in ${SETTINGS}.`);
  if (a.needsReconnect) throw new AiToolError(`Instagram can't be reached for this Page. ${a.lostReason ?? ""} Call instagram_check_account to see what is wrong. Connecting is done by the person, in Page Manager's Settings.`.replace("  ", " "));
  return a;
}
const reads = (user: User) => throttle(`instagram-read:${user.id}`, 300, 60);

// ---- Reading -------------------------------------------------------------------------------------

export async function accountInfo(pageId: string, user: User) {
  if (!instagramOpen()) return { connected: false, note: "Instagram isn't switched on for this workspace." };
  const a = await getAccount(pageId);
  if (!a) return { connected: false, note: `This Page has no Instagram account in Page Manager. The person connects one in ${SETTINGS}.` };
  await reads(user);
  // Followers and today's count move during the day; what is stored is from the last check.
  const now = a.needsReconnect ? null : await lookUp(pageId);
  const live = now?.outcome === "found" && now.account.id === a.id ? now.account : null;
  const { posts, ...shown } = live ?? a;
  return {
    connected: true,
    account_id: a.id,
    username: shown.username,
    name: shown.name,
    url: `https://www.instagram.com/${encodeURIComponent(shown.username)}/`,
    followers: shown.followers,
    posts_last_24_hours: posts && { used: posts.used, limit: posts.limit },
    needs_attention: a.needsReconnect,
    ...(a.needsReconnect ? { problem: `${a.lostReason ?? "Instagram can't be reached for this account."} Call instagram_check_account to see what is wrong.` } : live ? {} : { note: "Facebook didn't answer just now, so these are the numbers of the last check." }),
    settings: { ai_generated: a.aiGenerated, auto_sync: a.autoSync },
    ...PROFILE,
  };
}

/** Asks Facebook again. A connected account is brought up to date; connecting one stays with the person. */
export async function checkAccount(pageId: string, user: User) {
  if (!instagramOpen()) throw new AiToolError("Instagram isn't switched on for this workspace.");
  await throttle(`instagram-check:${user.id}`, 30, 60);
  const before = await getAccount(pageId);
  const found = before ? await refresh(pageId) : await lookUp(pageId);
  const after = await getAccount(pageId);
  const has = found.outcome === "token" ? null : await granted(pageId);
  const lacks = has && (Object.keys(NEEDED) as Permission[]).filter((p) => !has.includes(p));
  const say = {
    found: !after ? `This account is linked on Facebook but not connected in Page Manager. The person can connect it in ${SETTINGS}.` : after.needsReconnect ? `${after.lostReason} That is done by the person, in ${SETTINGS}.` : "The account is connected and answers.",
    none: `Facebook names no Instagram account for this Page. Either none is linked (it has to be a professional account, linked to the Page on Facebook), or the token lacks instagram_basic. ${HOW}`,
    permission: `Facebook refused to show the account. The token needs instagram_basic and pages_read_engagement. ${HOW}`,
    token: "The Page's token is missing or refused. The person has to reconnect the Page with a new token in Page Manager's Settings.",
    failed: "Facebook didn't answer. Try again in a moment. Nothing was changed.",
  }[found.outcome];
  return {
    linked_on_facebook: found.outcome === "found" ? { account_id: found.account.id, username: found.account.username, followers: found.account.followers } : null,
    connected_in_page_manager: !!after && !after.needsReconnect,
    page_must_be_reconnected: found.outcome === "token",
    says: say,
    permissions: has ? (Object.keys(NEEDED) as Permission[]).map((permission) => ({ permission, granted: has.includes(permission), needed_for: NEEDED[permission] })) : "Facebook didn't say which permissions the token has.",
    ...(lacks?.length ? { missing: lacks, how_to_fix: HOW } : {}),
  };
}

const postLine = (p: AccountPost) => ({
  instagram_id: p.id,
  kind: p.items > 1 ? "album" : p.kind,
  caption: p.caption,
  ...(p.items > 1 ? { items: p.items } : {}),
  posted_at: p.createdAt,
  url: p.url,
  views: p.views,
  likes: p.likes,
  comments: p.comments,
  comments_on: p.commentsOn,
  seconds: p.durationSec,
  facebook_video_id: p.facebook?.videoId ?? null,
});
const noNumbers = (r: Rights) => (r.numbers ? {} : { numbers_missing: missing("instagram_manage_insights") });

export async function posts(pageId: string, user: User, after?: string) {
  await connected(pageId);
  await reads(user);
  const r = await accountPosts(pageId, after);
  return {
    ...(r.reconnect ? { problem: "Instagram can't be reached for this Page. Call instagram_check_account to see what is wrong." } : {}),
    account: r.account && { username: r.account.username, followers: r.account.followers, posts: r.account.posts },
    ...(r.reconnect ? {} : noNumbers(r.rights)),
    posts: r.posts.map(postLine),
    next: r.next,
  };
}

export async function post(pageId: string, user: User, id: string) {
  await connected(pageId);
  await reads(user);
  const p = await postDetails(pageId, id);
  return { ...postLine(p), reached: p.reached, saves: p.saves, average_watch_seconds: p.averageWatchSec, ...noNumbers(p.rights), note: "Instagram doesn't let apps change a caption after posting. The person can edit it in Instagram, at url." };
}

const commenter = (t: Thread) => t.personName.trim() || "Someone";
async function commentThread(pageId: string, id: string): Promise<Thread> {
  const t = await getThread(id);
  if (!t || t.pageId !== pageId || t.kind !== "comment" || t.source !== "instagram") throw new AiToolError("There is no such Instagram comment on this Page. Use instagram_get_comments.");
  return t;
}
/** Reads what is new, unless that was done in the last minute. A problem is kept with the account and told along. */
async function commentsNow(pageId: string) {
  await syncInstagramComments(pageId).catch((e: unknown) => console.warn("[ai apps] Instagram comments:", e instanceof Error ? e.message : e));
  const state = await instagramInbox(pageId);
  if (state && !state.canRead) throw new AiToolError(missing("instagram_manage_comments"));
  return state;
}

export async function comments(pageId: string, o: { waitingOnly: boolean; limit: number }) {
  await connected(pageId);
  const state = await commentsNow(pageId);
  return {
    comments: (await listThreads(pageId, "comment", 500, ["instagram"]))
      .filter((t) => t.source === "instagram" && (!o.waitingOnly || t.needsReply))
      .slice(0, o.limit)
      .map((t) => ({ comment_id: t.id, from: commenter(t), last_text: t.snippet, last_at: t.lastActivityAt, waits_for_reply: t.needsReply, hidden: t.hidden, post: t.post && { instagram_id: t.post.id, caption: t.post.message && short(t.post.message) }, url: t.permalink })),
    covers: "Comments of the last 30 days on the 50 newest posts.",
    ...(state?.error ? { problem: state.error } : {}),
  };
}

export async function comment(pageId: string, id: string) {
  await connected(pageId);
  const t = await commentThread(pageId, id);
  return {
    comment_id: t.id,
    hidden: t.hidden,
    post: t.post && { instagram_id: t.post.id, caption: t.post.message },
    url: t.permalink,
    messages: (await listItems(t.id)).map((i) => ({ message_id: i.id, from: i.fromPage ? "account" : i.senderName || "Someone", text: i.text, at: i.createdAt, hidden: i.hidden })),
  };
}

const copyLine = (c: InstagramCopy) => ({
  status: c.status === "waiting" && c.waitsFor === "time" ? "scheduled" : c.status,
  account: c.account,
  caption: c.caption,
  ai_label: c.aiGenerated,
  scheduled_for: c.publishAt,
  waits_for: c.waitsFor,
  progress: c.progress,
  url: c.url,
  note: c.note,
  error: c.error,
  tried_again_at: c.retryAt,
  on_hold: c.hold,
  can_change: c.canChange,
  can_retry: c.canRetry,
  can_stop: c.canStop,
});

const NOT_THERE = "This movie isn't on Facebook yet, and a post on Instagram alone isn't possible from here. Use publish_reel or publish_video with `instagram` to post it on both.";
/** Which video on the Page is meant. A movie from Uploads counts once it was posted on Facebook. */
async function posted(pageId: string, w: Which): Promise<{ v: Posted; movie: Batch | null }> {
  one(w);
  if (w.video_id) return { v: { pageId, videoId: w.video_id }, movie: null };
  const movie = await movieFor(pageId, w.upload_id!);
  if (!movie.fbVideoId || movie.pageId !== pageId) throw new AiToolError(NOT_THERE);
  return { v: { pageId, videoId: movie.fbVideoId }, movie };
}
/** Its copy, whichever way it was asked for: a movie has one before Facebook gave it an id. */
async function copyOf(pageId: string, w: Which) {
  one(w);
  if (w.upload_id) await movieFor(pageId, w.upload_id);
  return getCopy(w.upload_id ?? { pageId, videoId: w.video_id! });
}

export async function uploadStatus(pageId: string, w: Which) {
  await connected(pageId);
  if (!w.video_id && !w.upload_id) return { uploads: Object.entries(await copiesOn(pageId)).map(([id, c]) => ({ video_id: id, status: c.status })) };
  const c = await copyOf(pageId, w);
  return { ...target(w), copy: c && copyLine(c), ...(c ? {} : { note: "This video wasn't sent to Instagram from Page Manager." }) };
}

const HELD = { off: "Instagram is switched off.", reconnect: "The account can't be reached. Call instagram_check_account.", limit: "Instagram's daily limit is reached. It goes up when there is room." } as const;
export async function scheduled(pageId: string) {
  await connected(pageId);
  return {
    scheduled: (await plannedPosts(pageId)).map((p) => ({ video_id: p.video.videoId, title: p.video.title, scheduled_for: p.publishAt, ...(p.problem ? { problem: HELD[p.problem] } : {}) })),
    note: "Reels of videos that are on Facebook already. A video scheduled for Facebook and Instagram together is in get_posts with status scheduled.",
  };
}

/** A draft by AI. It is only given back: nothing uses it until the person has seen it. */
export async function draftCaption(page: Page, user: User, w: Which, o: { title?: string; text?: string; change?: string; current?: string }) {
  await connected(page.id);
  one(w);
  const movie = w.upload_id ? await movieFor(page.id, w.upload_id) : null;
  if (movie && movie.pageId !== page.id) throw new AiToolError("This movie has no Page yet. The person chooses it in Page Manager, under Uploads.");
  const video = w.video_id ? await pageVideo(page.id, w.video_id) : null;
  await throttle(`instagram-caption:${user.id}`, 60, 60);
  const title = o.title ?? movie?.title ?? video?.title ?? "";
  const text = o.text ?? (movie ? [movie.caption, movie.hashtags.join(" ")].filter(Boolean).join("\n\n") : (video?.description ?? ""));
  const r = await writeCaption(movie ? { pageId: page.id, movieId: movie.id } : { pageId: page.id, videoId: w.video_id! }, { title, text, change: o.change, current: o.current });
  return { ...target(w), draft: r.caption, model: r.model, cost_usd: r.costUsd, next_step: "This is a draft: nothing was posted or changed. Show it to the person in full. Only when they want it, use it as the caption." };
}

// ---- Preparing: what is checked and written down before the yes ------------------------------------

export interface ReelDetails {
  caption: string;
  ai_generated: boolean;
}
/** The words and the answer as they will be approved, for the account connected right now. Another account by then is refused. */
async function askFor(pageId: string, d: ReelDetails): Promise<{ ask: InstagramAsk; account: LinkedAccount }> {
  const account = await connected(pageId);
  await need(pageId, "instagram_content_publish");
  const said = InstagramAskSchema.safeParse({ accountId: account.id, caption: d.caption, aiGenerated: d.ai_generated });
  if (!said.success) throw new AiToolError(said.error.issues[0]!.message);
  return { ask: said.data, account };
}
const about = (ask: InstagramAsk, account: LinkedAccount) => [`Instagram account: @${account.username}`, `Instagram's AI label: ${onOff(ask.aiGenerated)}`];

/** The Instagram part of a Facebook post, approved together with it. `movie`: the one from Uploads, if it is known. */
export async function prepareAlso(pageId: string, d: ReelDetails, at?: string, movie?: Batch | null): Promise<{ ask: InstagramAsk; words: string }> {
  const { ask, account } = await askFor(pageId, d);
  const problem = movie && unfit(movie);
  if (problem) throw new AiToolError(`${problem.replace(", so it goes to Facebook only.", ".")} Leave \`instagram\` out to post it without Instagram.`);
  return { ask, words: lines(...about(ask, account), at && "Goes up at the same time as on Facebook", ask.caption && `\n${ask.caption}`) };
}

export function checkCover(m: Media) {
  if (m.mime !== "image/jpeg") throw new AiToolError("Instagram takes only JPEG covers. Use a JPEG.");
  if (m.bytes > COVER_MAX_BYTES) throw new AiToolError("Instagram takes covers up to 8 MB. Use a smaller JPEG.");
}

export async function prepareReel(page: Page, w: Which, d: ReelDetails, when: string | undefined, cover: boolean) {
  const { ask, account } = await askFor(page.id, d);
  const problem = when && timeProblem(new Date(when));
  if (problem) throw new AiToolError(problem);
  const at = when && new Date(when).toISOString();
  const { v, movie } = await posted(page.id, w);
  // Also what refuses a video of another Page.
  const video = await pageVideo(page.id, v.videoId);
  const s = await laterState(v);
  if (!s.canSend) throw new AiToolError(s.copy ? "This video is already on Instagram, or on its way. Use instagram_get_upload_status." : "This video isn't live on Facebook yet. Send it to Instagram once it is.");
  const file = s.original ?? (await facebookCopy(v));
  if (!file) throw new AiToolError("The original is no longer kept, and Facebook doesn't offer this video's file. The person can choose the original in Page Manager: Content, Published, Post to Instagram.");
  const tooBig = s.unfit ?? unfitLater({ durationSec: movie?.durationSec ?? video.length ?? null, videoBytes: file.bytes });
  if (tooBig) throw new AiToolError(tooBig);
  const source: Source = s.original ? "stored" : "facebook";
  const title = short(movie?.title || video.title || video.description?.split("\n")[0] || "a video", 80);
  return {
    input: {
      video_id: v.videoId,
      ask,
      source,
      message: lines(`Video: “${title}”`, ...about(ask, account), `Cover: ${cover ? "the picture shown here" : "the video's thumbnail"}`, `Sends ${source === "stored" ? "the original file" : "Facebook's compressed copy"}`, ask.caption ? `\n${ask.caption}` : "\nNo caption"),
      ...(at ? { scheduled_for: at } : {}),
    },
    summary: `${at ? "Schedule" : "Post"} “${title}” as a Reel on the Instagram account of ${page.name}${at ? ` for ${at}` : ""}`,
  };
}

const timeIn = async (pageId: string) => {
  const zone = await timezoneFor(pageId);
  return (iso: string) => `${new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: zone }).format(new Date(iso))} (${zone})`;
};
export async function prepareChange(page: Page, w: Which, given: { caption?: string; ai_generated?: boolean; scheduled_for?: string | null }) {
  const account = await connected(page.id);
  const { v } = await posted(page.id, w);
  const now = await getCopy(v);
  if (!now?.canChange) throw new AiToolError("This video has no Reel waiting for its time, so there is nothing to change. Instagram doesn't let apps change a post that is up. Use instagram_list_scheduled.");
  const problem = given.scheduled_for && timeProblem(new Date(given.scheduled_for));
  if (problem) throw new AiToolError(problem);
  const said = InstagramAskSchema.safeParse({ accountId: account.id, caption: given.caption ?? now.caption, aiGenerated: given.ai_generated ?? now.aiGenerated });
  if (!said.success) throw new AiToolError(said.error.issues[0]!.message);
  const { caption, aiGenerated } = said.data;
  const at = given.scheduled_for && new Date(given.scheduled_for).toISOString();
  const time = await timeIn(page.id);
  const changes: Change[] = [];
  const patch: Parameters<typeof changeCopy>[1] = {};
  if (caption !== now.caption) {
    changes.push({ label: "Caption", before: now.caption, after: caption });
    patch.caption = caption;
  }
  if (aiGenerated !== now.aiGenerated) {
    changes.push({ label: "Instagram's AI label", before: onOff(now.aiGenerated), after: onOff(aiGenerated) });
    patch.aiGenerated = aiGenerated;
  }
  if (at !== undefined && at !== now.publishAt) {
    changes.push({ label: "Goes up", before: time(now.publishAt!), after: at ? time(at) : "As soon as this is approved" });
    patch.publishAt = at || null;
  }
  if (!changes.length) throw new AiToolError("It already has exactly this. There is nothing to change.");
  return { input: { video_id: v.videoId, account_id: account.id, patch, changes, message: `“${nameOf(now)}”\nWaits for its time on @${now.account}` }, summary: `Change a scheduled Reel of ${page.name} on Instagram: ${changes.map((c) => c.label).join(", ")}` };
}

const nameOf = (c: InstagramCopy) => short(c.caption.split("\n").find((l) => l.trim()) ?? "a Reel without a caption", 80);
export async function prepareRetry(page: Page, w: Which) {
  const account = await connected(page.id);
  await need(page.id, "instagram_content_publish");
  const c = await copyOf(page.id, w);
  if (c?.status !== "failed") throw new AiToolError("Only a post that failed can be tried again. Use instagram_get_upload_status.");
  if (!c.canRetry) throw new AiToolError("This one can't be sent again: it may be on Instagram, or its file is no longer kept. The person can look on Instagram.");
  return { input: { ...target(w), account_id: account.id, message: lines(`Send “${nameOf(c)}” to @${c.account} again.`, c.error && `Last time: ${c.error}`) }, summary: `Try an Instagram post of ${page.name} again` };
}
/** Works without an account that answers, as in Page Manager itself: stopping never depends on Instagram. */
export async function prepareStop(page: Page, w: Which) {
  const c = await copyOf(page.id, w);
  if (!c?.canStop) throw new AiToolError("There is no Instagram post of this video that can still be stopped. Use instagram_get_upload_status.");
  return { input: { ...target(w), message: `Stop “${nameOf(c)}” from going to @${c.account}. Nothing of it stays on Instagram. The Facebook post stays.` }, summary: `Stop an Instagram post of ${page.name}` };
}

export async function prepareCommentReply(page: Page, id: string, reply: string) {
  const account = await connected(page.id);
  await need(page.id, "instagram_manage_comments");
  const t = await commentThread(page.id, id);
  if (t.hidden) throw new AiToolError("This comment is hidden, and Instagram takes no reply to it. Show it first, with instagram_hide_comment.");
  const theirs = (await listItems(t.id)).filter((i) => !i.fromPage).at(-1);
  return {
    input: { comment_id: t.id, account_id: account.id, reply, message: lines(t.post?.message && `On “${short(t.post.message, 80)}”`, `${commenter(t)}: “${theirs?.text ?? t.snippet}”`, `\nReply as @${account.username}:\n${reply}`) },
    summary: `Reply to an Instagram comment as ${page.name}’s account: “${short(reply)}”`,
  };
}
export async function prepareHide(page: Page, id: string, hidden: boolean, messageId?: string) {
  const account = await connected(page.id);
  await need(page.id, "instagram_manage_comments");
  const t = await commentThread(page.id, id);
  const item = (await listItems(t.id)).find((i) => (messageId ? i.id === messageId : i.fbId === t.fbId));
  if (!item) throw new AiToolError("There is no such message in this thread. Read it with instagram_get_comments and its comment_id.");
  if (item.fromPage) throw new AiToolError("This is the account's own comment, so it can't be hidden.");
  if (item.hidden === hidden) throw new AiToolError(`This comment is already ${hidden ? "hidden" : "shown"}.`);
  return {
    input: { comment_id: t.id, item_id: item.id, account_id: account.id, hidden, message: lines(`${item.senderName || "Someone"}: “${item.text}”`, t.post?.message && `On “${short(t.post.message, 80)}”`, hidden ? "Nobody but its writer sees it. It can be shown again." : "Everyone sees it again.") },
    summary: `${hidden ? "Hide" : "Show"} an Instagram comment of ${page.name}`,
  };
}

const postWords = (p: AccountPost) => lines(p.caption ? `“${short(p.caption, 200)}”` : `A ${p.kind} without a caption`, p.url);
export async function prepareComments(page: Page, id: string, on: boolean) {
  const account = await connected(page.id);
  await need(page.id, "instagram_manage_comments");
  const p = await postDetails(page.id, id);
  if (p.commentsOn === on) throw new AiToolError(`Comments are already ${on ? "on" : "off"} for this post.`);
  return {
    input: { instagram_id: id, account_id: account.id, on, message: lines(postWords(p), on ? "People can comment again." : "Nobody can comment any more, and the comments that are there aren't shown. The Facebook post isn't changed.") },
    summary: `Turn comments ${on ? "on" : "off"} for Instagram post ${id} of ${page.name}`,
  };
}
export async function prepareDelete(page: Page, id: string) {
  const account = await connected(page.id);
  await need(page.id, "instagram_manage_contents");
  const p = await postDetails(page.id, id);
  return {
    input: { instagram_id: id, account_id: account.id, message: lines(postWords(p), "It goes from Instagram for good, with its views, likes and comments. The Facebook post stays.") },
    summary: `Delete Instagram post ${id} of ${page.name}`,
  };
}

interface Defaults {
  aiGenerated: boolean | null;
  autoSync: boolean;
}
export async function prepareSettings(page: Page, given: { ai_generated?: boolean; auto_sync?: boolean }) {
  const a = await connected(page.id);
  const was: Defaults = { aiGenerated: a.aiGenerated, autoSync: a.autoSync };
  const to: Defaults = { aiGenerated: given.ai_generated ?? was.aiGenerated, autoSync: given.auto_sync ?? was.autoSync };
  if (to.aiGenerated === null && to.autoSync) throw new AiToolError("Automatic sync needs an answer first: are this Page's movies made or changed with AI? Ask the person, then give `ai_generated` too.");
  const changes: Change[] = [];
  if (to.aiGenerated !== was.aiGenerated) changes.push({ label: "Movies are made or changed with AI", before: was.aiGenerated === null ? "Not answered" : was.aiGenerated ? "Yes" : "No", after: to.aiGenerated ? "Yes" : "No" });
  if (to.autoSync !== was.autoSync) changes.push({ label: "Automatic sync", before: onOff(was.autoSync), after: to.autoSync ? `On: “Also post to Instagram” starts switched on for every new movie in Uploads. The person still confirms every post, and can switch it off there.` : "Off" });
  if (!changes.length) throw new AiToolError("The settings are already exactly this. There is nothing to change.");
  return {
    input: { account_id: a.id, was, to, changes, message: `Defaults for new posts on @${a.username}` },
    summary: `Change the Instagram settings of ${page.name}: ${changes.map((c) => c.label).join(", ")}`,
  };
}

// ---- Carrying out what was approved ----------------------------------------------------------------

type Work = (a: Action, user: User) => Promise<Record<string, unknown>>;
const text = (a: Action, key: string) => String(a.input[key]);
const copy = (a: Action) => (typeof a.input.upload_id === "string" ? a.input.upload_id : { pageId: a.input.page_id, videoId: text(a, "video_id") });
const which = (a: Action) => target(a.input as Which);
const sending = "It goes up in the background, usually within some minutes. instagram_get_upload_status shows how far it is, and its link once it is up.";
/** What was approved was for one account. */
async function sameAccount(a: Action): Promise<LinkedAccount> {
  const now = await connected(a.input.page_id);
  if (now.id !== a.input.account_id) throw new AiToolError("The Page's Instagram account changed since this was prepared. Nothing was done. Prepare it again.");
  return now;
}

export const INSTAGRAM_WORK: Partial<Record<ToolName, Work>> = {
  instagram_publish_reel: async (a, user) => {
    const at = typeof a.input.scheduled_for === "string" ? a.input.scheduled_for : undefined;
    const [cover] = await mediaOf(user.workspaceId, a.input.media ?? []);
    await sendLater({ pageId: a.input.page_id, videoId: text(a, "video_id") }, a.input.ask as InstagramAsk, a.input.source as Source, undefined, at, cover?.path);
    // The Reel is queued by now, so this must not look like a failure.
    if (cover) await handOver(cover).catch((e: unknown) => console.error("[ai apps] cover not handed over:", e instanceof Error ? e.message : e));
    return { status: at ? "scheduled" : "queued", ...which(a), ...(at ? { scheduled_for: at } : {}), note: at ? "It goes up by itself at its time. instagram_change_scheduled changes it until then." : sending };
  },
  instagram_change_scheduled: async (a) => {
    await sameAccount(a);
    const patch = a.input.patch as Parameters<typeof changeCopy>[1];
    await changeCopy({ pageId: a.input.page_id, videoId: text(a, "video_id") }, patch);
    return { status: "updated", ...which(a), ...(patch.publishAt ? { scheduled_for: patch.publishAt } : {}), ...(patch.publishAt === null ? { note: sending } : {}) };
  },
  instagram_retry_post: async (a) => {
    await sameAccount(a);
    await retryCopy(copy(a));
    return { status: "queued", ...which(a), note: sending };
  },
  instagram_cancel_post: async (a) => {
    const { movie } = await cancelCopy(copy(a));
    // It is stopped now; a file that can't be deleted yet goes with the regular clean-up.
    if (movie) await releaseCopy(movie).catch((e: unknown) => console.warn("[ai apps] file not released:", e instanceof Error ? e.message : e));
    await sweepFiles().catch((e: unknown) => console.warn("[ai apps] files not swept:", e instanceof Error ? e.message : e));
    return { status: "stopped", ...which(a) };
  },
  instagram_reply_to_comment: async (a, user) => {
    await sameAccount(a);
    const t = await commentThread(a.input.page_id, text(a, "comment_id"));
    await replyOnInstagram(t, text(a, "reply"), user);
    return { status: "published", comment_id: t.id, permalink: t.permalink };
  },
  instagram_hide_comment: async (a) => {
    await sameAccount(a);
    const t = await commentThread(a.input.page_id, text(a, "comment_id"));
    const item = (await listItems(t.id)).find((i) => i.id === a.input.item_id);
    if (!item) throw new AiToolError("This comment is no longer there.");
    await hideOnInstagram(a.input.page_id, item, a.input.hidden === true);
    return { status: a.input.hidden ? "hidden" : "shown", comment_id: t.id, permalink: t.permalink };
  },
  instagram_set_comments: async (a) => {
    await sameAccount(a);
    const { commentsOn } = await setComments(a.input.page_id, text(a, "instagram_id"), a.input.on === true);
    return { status: "updated", instagram_id: text(a, "instagram_id"), comments_on: commentsOn };
  },
  instagram_update_settings: async (a, user) => {
    const now = await sameAccount(a);
    const { was, to } = a.input as unknown as { was: Defaults; to: { aiGenerated: boolean; autoSync: boolean } };
    // Both are saved together, so a change made meanwhile would be undone without anyone having seen it.
    if (now.aiGenerated !== was.aiGenerated || now.autoSync !== was.autoSync) throw new AiToolError("These settings were changed meanwhile. Nothing was done. Prepare it again.");
    await saveSettings(user.id, a.input.page_id, now.id, to);
    return { status: "updated", settings: { ai_generated: to.aiGenerated, auto_sync: to.autoSync } };
  },
  instagram_delete_post: async (a) => {
    await sameAccount(a);
    await deletePost(a.input.page_id, text(a, "instagram_id"));
    return { status: "deleted", instagram_id: text(a, "instagram_id") };
  },
};

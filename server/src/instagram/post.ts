import { randomUUID } from "node:crypto";
import { abortMultipart, blobInfo, deleteBlobs, readBuffer, signedGet, storedFileProblem } from "../batches/media.js";
import { getBatch, type Batch } from "../batches/repository.js";
import { config } from "../config.js";
import { one, q } from "../db.js";
import { GraphError, graphGet, graphPost, rawPost } from "../facebook/graph.js";
import { getPageToken } from "../facebook/pages.js";
import { releaseVideo } from "../facebook/publish.js";
import { chosenThumbnail, THUMBNAILS, type RemoteThumbnail } from "../facebook/sharpThumbnail.js";
import { NO_FILE, ThumbError } from "../facebook/thumbnails.js";
import { facebookFile, readFacebook } from "../youtube/facebookFile.js";
import { inWorkspace } from "../workspace.js";
import { PHOTO_MAX_BYTES, type Photo } from "./alone.js";
import { MAX_BYTES, NO_FACEBOOK_FILE, NOT_ON_FACEBOOK } from "./plan.js";

/**
 * Posts approved Reels and photos to Instagram, a round at a time, from the 5-minute cron job. A copy starts only once Facebook
 * has the movie (one for Instagram alone doesn't wait for that) and its time has come: Instagram has no "post later", so the
 * app posts it then. The steps are Instagram's:
 * make a container, send the file to it, wait until it is prepared, publish. Each is saved before the next, so a round
 * that is cut off goes on where it stopped and never posts twice. Nothing here changes the Facebook post.
 */

const ROUND_BUDGET_MS = 200_000; // leaves room for one upload in the function's 300 s
const UPLOAD_ROOM_MS = 150_000; // an upload isn't started with less time left than this
const UPLOAD_TIMEOUT_MS = 200_000;
const LEASE = "interval '6 minutes'"; // longer than a function can run
const MAX_TRIES = 8;
const MAX_CHECKS = 16;
export const COVER_MAX_BYTES = 8 * 1024 ** 2;
const COVER_LINK_SECONDS = 60 * 60;

interface Row {
  id: string;
  workspace_id: string;
  /** The movie, when the video was posted from here. */
  batch_id: string | null;
  /** The account's Page. */
  page: string;
  /** The video on Facebook, for one sent after it was posted. */
  fb_video_id: string | null;
  source: "stored" | "facebook" | "upload";
  /** On Instagram without a post on Facebook. */
  alone: boolean;
  /** The photos, for a post without a video. */
  photos: Photo[] | null;
  file_path: string | null;
  /** A cover chosen for Instagram alone. */
  cover_path: string | null;
  ig_id: string;
  caption: string;
  ai_generated: boolean;
  status: "waiting" | "uploading" | "processing";
  container_id: string | null;
  publishing: boolean;
  media_id: string | null;
  attempts: number;
  lease_id: string;
}

/** The claim was taken away: the person stopped it, disconnected the account, or another round has it. */
class Stopped extends Error {}
/** Ends the copy with words for the person. `final`: sending it again wouldn't help. */
class Ends extends Error {
  constructor(
    message: string,
    readonly final = false,
  ) {
    super(message);
  }
}

/** Saves progress, only while this round still holds the claim. `sql` comes from this file alone. */
async function save(r: Row, sql: string, values: unknown[] = []) {
  const kept = await q(`UPDATE instagram_posts SET ${sql}, updated_at = now() WHERE id = $1 AND lease_id = $2 RETURNING id`, [r.id, r.lease_id, ...values]);
  if (!kept.length) throw new Stopped();
}
const RELEASE = "lease_id = NULL, lease_until = NULL, progress = NULL";
const SAY_EVERY_MS = 1_500;

/**
 * Saves how far the file is, for the progress ring. Reading it is the first half and sending it the second, since every
 * byte makes both trips. Never holds up or fails the upload; `end` waits for the last save, so none comes after the next step's.
 */
function progressOf(r: Row, bytes: number) {
  let said = 0;
  let busy: Promise<unknown> | null = null;
  const tell = (share: number) => {
    if (busy || Date.now() - said < SAY_EVERY_MS) return;
    said = Date.now();
    busy = q("UPDATE instagram_posts SET progress = $3 WHERE id = $1 AND lease_id = $2", [r.id, r.lease_id, Math.min(1, share)])
      .catch(() => undefined)
      .finally(() => (busy = null));
  };
  return { read: (n: number) => tell(n / bytes / 2), sent: (n: number) => tell(0.5 + n / bytes / 2), end: async () => void (await busy) };
}
const LATER = (minutes: string) => `next_try_at = now() + ${minutes} * interval '1 minute'`;

/** The next copy with something to do; the one that waited longest goes first. */
const claim = () =>
  one<Row>(
    `UPDATE instagram_posts SET lease_id = $1, lease_until = now() + ${LEASE} WHERE id = (
       SELECT i.id FROM instagram_posts i LEFT JOIN batches b ON b.id = i.batch_id JOIN instagram_accounts a ON a.id = i.account_ref JOIN pages p ON p.id = a.page_id JOIN workspaces w ON w.id = i.workspace_id
       WHERE i.status IN ('waiting','uploading','processing') AND (i.batch_id IS NULL OR i.alone OR b.status IN ('published','scheduled','removed')) AND (i.publish_at IS NULL OR i.publish_at <= now())
         AND i.next_try_at <= now() AND i.keep_until > now() AND (i.lease_until IS NULL OR i.lease_until < now())
         AND a.lost_at IS NULL AND p.token_enc IS NOT NULL AND w.suspended_at IS NULL
         AND ($2::uuid[] IS NULL OR i.workspace_id = ANY($2)) -- the ones Instagram is switched on for
       ORDER BY i.next_try_at, i.updated_at LIMIT 1 FOR UPDATE OF i SKIP LOCKED)
     RETURNING *, (SELECT a.page_id FROM instagram_accounts a WHERE a.id = account_ref) AS page, (SELECT a.ig_id FROM instagram_accounts a WHERE a.id = account_ref) AS ig_id`,
    [randomUUID(), config.instagram.workspaces === "all" ? null : config.instagram.workspaces],
  );

/** Instagram's own reasons for a container it couldn't prepare, by its code. `final`: the same file would fail again. */
const REASONS: Record<string, { say: string; final?: boolean }> = {
  "2207026": { say: "Instagram can't read this video's format. It takes MP4 or MOV with H.264 or HEVC video and AAC sound.", final: true },
  "2207023": { say: "Instagram doesn't recognise this file as a video.", final: true },
  "2207051": { say: "Instagram blocked the post as spam.", final: true },
  "2207050": { say: "Instagram has restricted this account.", final: true },
  "2207001": { say: "Instagram had a problem on its side." },
  "2207003": { say: "Instagram took too long to read the video." },
  "2207032": { say: "Instagram couldn't prepare the video." },
  "2207053": { say: "Instagram couldn't take the upload." },
  "2207052": { say: "Instagram couldn't fetch the cover image." },
};
/** The same codes in words that fit photos, and those only photos get. */
const PHOTO_REASONS: typeof REASONS = {
  "2207003": { say: "Instagram took too long to read a photo." },
  "2207004": { say: "Instagram says a photo is too large. It takes up to 8 MB.", final: true },
  "2207005": { say: "Instagram can't read a photo's format. It takes JPEG.", final: true },
  "2207009": { say: "Instagram doesn't take a photo's shape. It takes 4:5 to 1.91:1.", final: true },
  "2207032": { say: "Instagram couldn't prepare the photos." },
  "2207052": { say: "Instagram couldn't fetch a photo." },
};
const reasonIn = (r: Row, text: string) => {
  const code = text.match(/2207\d{3}/)?.[0] ?? "";
  return (r.photos && PHOTO_REASONS[code]) || REASONS[code];
};
/** What it is, in words for the person. */
const thing = (r: Row) => (r.photos ? "the photos" : "the video");

const tokenFor = async (r: Row) => {
  const token = await getPageToken(r.page);
  if (!token) throw new Stopped(); // the claim skips a Page without a token; this one lost it just now
  return token;
};

/** The thumbnail people see on Facebook now, by Facebook's own link. Null when it can't be had. */
async function facebookCover(r: Row, token: string): Promise<string | null> {
  const v = await graphGet<{ picture?: string; thumbnails?: { data?: RemoteThumbnail[] } }>(r.fb_video_id!, token, { fields: `picture,${THUMBNAILS}` }).catch(() => null);
  return chosenThumbnail(v?.thumbnails)?.uri ?? v?.picture ?? null;
}

/**
 * The video's thumbnail as the Reel's cover. The movie's own goes through a link that expires, unless it was changed on
 * Facebook since. Instagram takes JPEG only.
 */
async function cover(r: Row, b: Batch | null, token: string): Promise<{ url: string | null; note: string | null }> {
  if (r.cover_path) {
    const own = await blobInfo(r.cover_path);
    return own ? { url: await signedGet(r.cover_path, COVER_LINK_SECONDS), note: null } : { url: null, note: "The cover chosen for it is gone. Instagram picked a frame instead." };
  }
  // The movie's thumbnail may have been replaced since the yes; the approved one would be in cover_path.
  if (r.alone) return { url: null, note: null };
  const changed = r.fb_video_id && b?.thumbPath && (await one("SELECT 1 FROM thumbnail_changes WHERE page_id = $1 AND video_id = $2 LIMIT 1", [r.page, r.fb_video_id]));
  if (r.fb_video_id && (changed || !b?.thumbPath)) {
    const url = await facebookCover(r, token);
    return { url, note: url ? null : "Facebook didn't give the thumbnail. Instagram picked a frame instead." };
  }
  if (!b?.thumbPath) return { url: null, note: null };
  const instead = " Instagram picked a frame instead.";
  const info = await blobInfo(b.thumbPath).catch(() => null);
  if (!info) return { url: null, note: null };
  if (info.contentType !== "image/jpeg") return { url: null, note: `Instagram takes only JPEG covers.${instead}` };
  if (info.size > COVER_MAX_BYTES) return { url: null, note: `The thumbnail is over Instagram's 8 MB.${instead}` };
  return { url: await signedGet(b.thumbPath, COVER_LINK_SECONDS), note: null };
}

/** Today's posts, as Instagram counts them. Not knowing never stops a post: Instagram refuses it itself when it is over. */
async function limitReached(r: Row, token: string): Promise<boolean> {
  try {
    const d = (await graphGet<{ data?: { quota_usage?: number; config?: { quota_total?: number } }[] }>(`${r.ig_id}/content_publishing_limit`, token, { fields: "quota_usage,config" })).data?.[0];
    const used = d?.quota_usage;
    const limit = d?.config?.quota_total;
    return typeof used === "number" && typeof limit === "number" && used >= limit;
  } catch {
    return false;
  }
}
const waitForLimit = (r: Row) =>
  save(r, `status = 'waiting', container_id = NULL, ${LATER("60")}, note = $3, error = NULL, ${RELEASE}`, ["Waiting: Instagram's limit for today is reached. It goes up when there is room."]);

const GONE = "The stored video is gone.";
/** Where the stored file is, for a copy that has one. A movie for Instagram alone stops when it got another file since the yes. */
const storedAt = (r: Row, b: Batch | null) => (r.source === "upload" ? r.file_path : r.alone && b?.videoPath !== r.file_path ? null : (b?.videoPath ?? null));

/** How big the file is now, or an end when there is none Instagram can take. */
async function look(r: Row, b: Batch | null): Promise<number> {
  let bytes: number;
  if (r.source === "facebook") {
    try {
      bytes = (await facebookFile(r.page, r.fb_video_id!)).bytes;
    } catch (e) {
      if (e instanceof ThumbError && e.status === 404) throw new Ends(e.message === NO_FILE ? NO_FACEBOOK_FILE : NOT_ON_FACEBOOK, true);
      throw e;
    }
  } else {
    const path = storedAt(r, b);
    if (!path && b?.videoPath) throw new Ends("The movie got another video after this was approved, so nothing was sent.", true);
    const info = path ? await blobInfo(path) : null;
    const problem = path ? storedFileProblem("video", info, r.source === "stored" ? b?.videoBytes : undefined) : GONE;
    if (problem) throw new Ends(problem.replace(" Upload it again.", ""), true);
    bytes = info!.size;
  }
  if (bytes > MAX_BYTES) throw new Ends("The video is over Instagram's 300 MB.", true);
  return bytes;
}

/** Makes Instagram's container for the Reel. Nothing is on Instagram yet. */
async function open(r: Row, b: Batch | null): Promise<void> {
  await look(r, b);
  const token = await tokenFor(r);
  if (await limitReached(r, token)) return waitForLimit(r);
  const { url, note } = await cover(r, b, token);
  const made = await graphPost<{ id?: string }>(`${r.ig_id}/media`, token, {
    media_type: "REELS",
    upload_type: "resumable",
    caption: r.caption,
    cover_url: url ?? undefined,
    share_to_feed: true,
    is_ai_generated: r.ai_generated ? true : undefined,
  });
  if (!made.id || !/^\d+$/.test(made.id)) throw new GraphError("Instagram didn't name a container.", null, null, 502);
  await save(r, "status = 'uploading', container_id = $3, note = $4, error = NULL", [made.id, note]);
  Object.assign(r, { status: "uploading", container_id: made.id });
}

const CHILD_CHECKS = 10;
/** One photo of an album. Instagram fetches it through the link; the album can be made once all are prepared. */
async function child(r: Row, token: string, image: { image_url: string; alt_text?: string }): Promise<string> {
  const { id } = await graphPost<{ id?: string }>(`${r.ig_id}/media`, token, { ...image, is_carousel_item: true });
  if (!id || !/^\d+$/.test(id)) throw new GraphError("Instagram didn't name a container.", null, null, 502);
  for (let n = 0; n < CHILD_CHECKS; n++) {
    const c = await graphGet<{ status_code?: string; status?: string }>(id, token, { fields: "status_code,status" });
    if (c.status_code === "FINISHED") return id;
    if (c.status_code === "ERROR") {
      const why = reasonIn(r, c.status ?? "");
      throw new Ends(why?.say ?? "Instagram couldn't prepare a photo.", why?.final ?? false);
    }
    await waiting.sleep(2_000);
  }
  throw new GraphError("Instagram didn't prepare the photos in time.", null, null, 502);
}

/** All of them at once, in their order. Ends only when none is still being asked about. */
async function album(r: Row, token: string, images: Parameters<typeof child>[2][]): Promise<string[]> {
  const made = await Promise.allSettled(images.map((i) => child(r, token, i)));
  return made.map((m) => {
    if (m.status === "rejected") throw m.reason;
    return m.value;
  });
}

/** Makes Instagram's container for one photo, or for an album of them. Nothing is on Instagram yet, so a cut-off round starts over. */
async function openPhotos(r: Row, photos: Photo[]): Promise<void> {
  for (const p of photos) {
    const info = await blobInfo(p.path);
    if (!info) throw new Ends("A stored photo is gone.", true);
    if (info.contentType !== "image/jpeg" || info.size > PHOTO_MAX_BYTES) throw new Ends("A stored photo isn't a JPEG Instagram takes.", true);
  }
  const token = await tokenFor(r);
  if (await limitReached(r, token)) return waitForLimit(r);
  const images = await Promise.all(photos.map(async (p) => ({ image_url: await signedGet(p.path, COVER_LINK_SECONDS), alt_text: p.alt || undefined })));
  const post = { caption: r.caption, is_ai_generated: r.ai_generated ? true : undefined };
  const made = await graphPost<{ id?: string }>(
    `${r.ig_id}/media`,
    token,
    images.length === 1 ? { ...images[0]!, ...post } : { media_type: "CAROUSEL", children: (await album(r, token, images)).join(","), ...post },
  );
  if (!made.id || !/^\d+$/.test(made.id)) throw new GraphError("Instagram didn't name a container.", null, null, 502);
  // The next look, in this same round, publishes it if Instagram is done.
  await save(r, `status = 'processing', container_id = $3, attempts = 0, next_try_at = now(), note = NULL, error = NULL, ${RELEASE}`, [made.id]);
}

/** Sends the whole file to the container. Instagram offers no way to go on with half a file, so a cut-off send starts over. */
async function transfer(r: Row, b: Batch | null, deadline: number): Promise<void> {
  // Too little of this round is left for a whole file: the next round sends it.
  if (deadline - Date.now() < UPLOAD_ROOM_MS) return save(r, `${LATER("1")}, ${RELEASE}`);
  const token = await tokenFor(r);
  // One copy in memory; Instagram's Reels are capped at 300 MB. Read whole in this round, so it is never two versions mixed.
  const bytes = await look(r, b);
  const progress = progressOf(r, bytes);
  try {
    const video = r.source === "facebook" ? await readFacebook(r.page, r.fb_video_id!, 0, bytes - 1, bytes, progress.read) : await readBuffer(storedAt(r, b)!, progress.read);
    await send(r, token, video, progress.sent).catch((e: unknown) => {
      if (!mayHaveArrived(e)) throw e;
      report(r, e); // then on, as after a good answer: the container knows
    });
  } finally {
    await progress.end();
  }
  await save(r, `status = 'processing', attempts = 0, next_try_at = now() + interval '30 seconds', ${RELEASE}`);
}

/**
 * With longer videos Instagram's upload host gives up on its own answer after about 35 s and says "Request processing
 * failed, not retriable", although it has the file and often prepares it all the same. Meta doesn't document it; other
 * developers found it in October to December 2026, and so did we. Sending again only repeats it, so the container is asked instead.
 */
const mayHaveArrived = (e: unknown): e is GraphError => e instanceof GraphError && e.httpStatus === 400 && e.code === null && e.upload?.type === "ProcessingFailedError" && !REASONS[e.message.match(/2207\d{3}/)?.[0] ?? ""];
const nameOf = (r: Row) => r.batch_id ?? r.fb_video_id ?? r.id;
const report = (r: Row, e: GraphError) =>
  console.warn(JSON.stringify({ event: "instagram_post_problem", batch: nameOf(r), at: r.status, status: e.httpStatus, code: e.code, subcode: e.subcode, ...e.upload, said: e.message.slice(0, 200) }));

async function send(r: Row, token: string, video: ArrayBuffer | Blob, onSent: (bytes: number) => void) {
  const size = video instanceof Blob ? video.size : video.byteLength;
  await save(r, `lease_until = now() + ${LEASE}`);
  const answer = await rawPost<{ success?: boolean; message?: string }>(
    `https://rupload.facebook.com/ig-api-upload/${config.facebook.graphVersion}/${r.container_id}`,
    token,
    { offset: "0", file_size: String(size) },
    video,
    UPLOAD_TIMEOUT_MS,
    onSent,
  );
  if (answer?.success !== true) throw new GraphError(answer?.message ?? "Instagram didn't confirm the upload.", null, null, 502);
}

/** Asks how the container is doing, and publishes it once Instagram has prepared it. */
async function followUp(r: Row): Promise<void> {
  const token = await tokenFor(r);
  if (r.media_id) return finish(r, token, r.media_id);
  const c = await graphGet<{ status_code?: string; status?: string }>(r.container_id!, token, { fields: "status_code,status" });
  if (c.status_code === "PUBLISHED") return save(r, `status = 'done', note = 'It''s on Instagram, but Instagram didn''t send its link.', ${RELEASE}`);
  if (c.status_code === "ERROR") {
    const why = reasonIn(r, c.status ?? "");
    throw new Ends(why?.say ?? `Instagram couldn't prepare ${r.photos ? "the photos" : "this video"}.`, why?.final ?? false);
  }
  if (c.status_code === "EXPIRED") throw new Ends(`Instagram didn't finish preparing ${thing(r)} in time.`);
  // About two hours of asking. Nothing was published, so trying again can't post twice.
  if (c.status_code !== "FINISHED" && r.attempts >= MAX_CHECKS) throw new Ends(`Instagram didn't finish preparing ${thing(r)} in time.`);
  if (c.status_code !== "FINISHED") return save(r, `attempts = attempts + 1, next_try_at = now() + LEAST(10, 1 + attempts) * interval '1 minute', ${RELEASE}`);

  // From here on the Reel may be up even if no answer comes, so it is never simply started over.
  await save(r, `publishing = true, lease_until = now() + ${LEASE}`);
  r.publishing = true;
  let media: { id?: string };
  try {
    media = await graphPost<{ id?: string }>(`${r.ig_id}/media_publish`, token, { creation_id: r.container_id! });
  } catch (e) {
    // Instagram said no in so many words: nothing was published.
    if (e instanceof GraphError && e.code !== null && e.httpStatus >= 400 && e.httpStatus < 500) {
      await save(r, "publishing = false");
      r.publishing = false;
      if (e.subcode === 2207042) return waitForLimit(r);
      if (e.subcode === 2207027) return save(r, `${LATER("1")}, ${RELEASE}`);
    }
    throw e;
  }
  if (!media.id) throw new GraphError("Instagram didn't confirm the post.", null, null, 502);
  await save(r, "media_id = $3", [media.id]);
  await finish(r, token, media.id);
}

/** The Reel is up. Its link is asked for a few times; without one it still counts as done. */
async function finish(r: Row, token: string, mediaId: string): Promise<void> {
  const link = await graphGet<{ permalink?: string }>(mediaId, token, { fields: "permalink" }).then(
    (m) => (m.permalink && /^https:\/\/(www\.)?instagram\.com\//.test(m.permalink) ? m.permalink : null),
    () => null,
  );
  if (!link && r.attempts < 3) return save(r, `attempts = attempts + 1, ${LATER("1")}, ${RELEASE}`);
  await save(r, `status = 'done', permalink = $3, note = COALESCE(note, $4), ${RELEASE}`, [link, link ? null : "It's on Instagram, but Instagram didn't send its link."]);
}

async function step(r: Row, deadline: number) {
  const b = r.batch_id ? await getBatch(r.batch_id) : null;
  try {
    if (r.batch_id && !b) throw new Stopped();
    if (r.status === "processing") return await followUp(r);
    if (r.photos) return await openPhotos(r, r.photos);
    if (b?.status === "removed" && !r.alone) throw new Ends("The post was removed from Facebook, so it wasn't sent to Instagram.", true);
    if (!r.container_id) await open(r, b);
    if (r.status === "uploading" && r.container_id) await transfer(r, b, deadline);
  } catch (e) {
    if (e instanceof Stopped) return;
    await settle(r, e).catch((s: unknown) => {
      if (!(s instanceof Stopped)) throw s;
    });
  } finally {
    if (r.batch_id) await releaseCopy(r.batch_id);
  }
}

async function saidByContainer(r: Row): Promise<{ say: string; final: boolean } | null> {
  const token = r.container_id ? await getPageToken(r.page) : null;
  if (!token) return null;
  const c = await graphGet<{ status?: string }>(r.container_id!, token, { fields: "status_code,status" }).catch(() => null);
  const known = reasonIn(r, c?.status ?? "");
  return known ? { say: known.say, final: known.final ?? false } : null;
}

/** Why the file didn't get there, in words for the person. The container sometimes knows more than the upload's answer. */
async function whyNot(r: Row, e: unknown): Promise<{ say: string; final: boolean }> {
  const plain = (say: string) => ({ say, final: false });
  if (e instanceof ThumbError) return plain(e.message);
  // Instagram may have said no and hung up before its answer could be read.
  if (!(e instanceof GraphError)) return (await saidByContainer(r)) ?? plain(e instanceof Error && e.name === "TimeoutError" ? "Sending it took too long." : "Sending it was interrupted.");
  if (e.isRateLimit) return plain("Instagram asked to wait before sending more.");
  if (e.httpStatus < 400 || e.httpStatus >= 500 || e.code === 1 || e.code === 2) return plain("Instagram had a problem on its side.");
  const known = reasonIn(r, `${e.subcode ?? ""} ${e.message}`);
  if (known) return { say: known.say, final: known.final ?? false };
  return (await saidByContainer(r)) ?? plain(`Instagram refused ${r.photos ? "the photos" : "the file"}: ${e.message.replace(/[\s.]+$/, "")}.`);
}

/** Decides what a problem means for the copy: wait, try again later, or end. */
async function settle(r: Row, problem: unknown): Promise<void> {
  // Facebook refused the token while its own copy was read: as good as Instagram refusing it.
  const why = problem instanceof ThumbError ? problem.cause : null;
  const e = why instanceof GraphError && (why.isTokenProblem || why.isPermission) ? why : problem;
  if (e instanceof Ends) return save(r, `status = $3, error = $4, note = NULL, ${RELEASE}`, [e.final ? "refused" : "failed", e.message]);
  if (e instanceof GraphError) {
    report(r, e);
    // Settings and the movie ask for a reconnect; the claim skips the account until a check finds it again.
    if (e.isTokenProblem || e.isPermission) {
      await q("UPDATE instagram_accounts SET lost_at = COALESCE(lost_at, now()), lost_reason = $2 WHERE page_id = $1", [r.page, e.isTokenProblem ? "Facebook refused the Page's token." : "The Page's token can no longer post to Instagram."]);
      return save(r, `note = NULL, error = NULL, ${RELEASE}`);
    }
    if (e.subcode === 2207042) return waitForLimit(r);
    const reason = reasonIn(r, `${e.subcode ?? ""} ${e.message}`);
    // Instagram said no to this very request, and nothing may be published: the person decides what happens next.
    if (!r.publishing && !e.isRateLimit && e.code !== null && e.httpStatus >= 400 && e.httpStatus < 500 && e.code > 2)
      return save(r, `status = $3, error = $4, container_id = NULL, note = NULL, ${RELEASE}`, [reason?.final ? "refused" : "failed", reason?.say ?? `Instagram refused it: ${e.message}`]);
  } else console.warn(`Instagram copy of ${nameOf(r)}:`, e instanceof Error ? e.message : e);
  // Once Instagram was asked to publish, it is only asked how it stands, so that never turns into "try again".
  if (r.publishing || r.media_id) return save(r, `attempts = attempts + 1, next_try_at = now() + LEAST(30, 1 + attempts) * interval '1 minute', ${RELEASE}`);
  const reason = r.status === "processing" ? null : await whyNot(r, e);
  if (reason?.final) return save(r, `status = 'refused', error = $3, container_id = NULL, note = NULL, ${RELEASE}`, [reason.say]);
  // Meta doesn't say how far "not retriable" can be trusted, so it gets one more try before the person is asked.
  const hopeless = e instanceof GraphError && e.upload?.retriable === false && r.attempts > 0;
  if (hopeless || r.attempts + 1 >= MAX_TRIES)
    return save(r, `status = 'failed', error = $3, container_id = NULL, note = NULL, ${RELEASE}`, [hopeless ? reason!.say : `It couldn't be sent after several tries.${reason ? ` ${reason.say}` : ""}`]);
  // A send that was cut off needs a new container; a check that failed only waits.
  if (r.status === "processing") return save(r, `attempts = attempts + 1, next_try_at = now() + LEAST(30, 1 + attempts) * interval '1 minute', ${RELEASE}`);
  await save(r, `status = 'waiting', container_id = NULL, attempts = attempts + 1, next_try_at = now() + LEAST(120, 5 * power(2, LEAST(attempts, 5))) * interval '1 minute', error = $3, note = NULL, ${RELEASE}`, [reason!.say]);
}

/** Deletes the stored video if Instagram was the last to need it. */
export async function releaseCopy(batchId: string) {
  const b = await getBatch(batchId);
  if (b) await releaseVideo(b);
}

/** Copies whose days are over: said so, and their files deleted. Runs also while Instagram is switched off. */
async function expire() {
  const over = await q<{ batch_id: string | null; workspace_id: string }>(
    `UPDATE instagram_posts SET status = CASE WHEN publishing OR media_id IS NOT NULL THEN 'done' ELSE 'refused' END, container_id = NULL, ${RELEASE}, updated_at = now(),
       note = CASE WHEN publishing OR media_id IS NOT NULL THEN 'Instagram never confirmed the post. Look on Instagram: it may be there.' END,
       error = CASE WHEN NOT (publishing OR media_id IS NOT NULL) THEN COALESCE(error || ' ', '') || 'It wasn''t sent in time' || CASE WHEN source = 'facebook' OR alone THEN '.' ELSE ', so the stored video was deleted.' END END
     WHERE status IN ('waiting','uploading','processing','failed') AND keep_until <= now() AND (lease_until IS NULL OR lease_until < now())
       AND NOT EXISTS (SELECT 1 FROM batches b WHERE b.id = batch_id AND b.status = 'uploading') RETURNING batch_id, workspace_id`,
  );
  for (const o of over) await inWorkspace(o.workspace_id, async () => o.batch_id && (await releaseCopy(o.batch_id)));
  return over.length;
}

/**
 * Deletes originals, covers and photos sent for Instagram alone once nothing needs them: Instagram has it, the copy ended or is gone, or
 * nobody pressed Post within a day. One that can't be deleted now keeps its row, and the next pass tries again.
 */
export async function sweepFiles(limit = 20) {
  const loose = await q<{ path: string; multipart_id: string | null }>(
    `SELECT path, multipart_id FROM instagram_files f WHERE (used_at IS NOT NULL OR created_at < now() - interval '1 day')
       AND NOT EXISTS (SELECT 1 FROM instagram_posts i WHERE (f.path IN (i.file_path, i.cover_path) OR i.photos @> jsonb_build_array(jsonb_build_object('path', f.path))) AND (i.status NOT IN ('done','refused','cancelled') OR i.lease_until > now())) ORDER BY created_at LIMIT $1`,
    [limit],
  );
  for (const f of loose) {
    try {
      if (f.multipart_id) await abortMultipart(f.path, f.multipart_id);
      await deleteBlobs([f.path], { throwOnError: true });
      await q("DELETE FROM instagram_files WHERE path = $1", [f.path]);
    } catch (e) {
      console.warn("A file sent for Instagram couldn't be deleted yet:", e instanceof Error ? e.message : e);
    }
  }
}

/** How a round waits for Instagram to prepare a Reel, instead of leaving it for the next one 5 minutes on. Tests replace it. */
export const waiting = { on: true, sleep: (ms: number) => new Promise<void>((done) => setTimeout(done, ms)) };

/** Milliseconds until a Reel that Instagram already has should be asked about again. Null when there is none. */
async function untilNextCheck(): Promise<number | null> {
  const r = await one<{ ms: string | null }>(
    `SELECT extract(epoch FROM min(i.next_try_at) - now()) * 1000 AS ms FROM instagram_posts i JOIN instagram_accounts a ON a.id = i.account_ref
     WHERE i.status = 'processing' AND i.next_try_at > now() AND i.keep_until > now() AND a.lost_at IS NULL AND ($1::uuid[] IS NULL OR i.workspace_id = ANY($1))`,
    [config.instagram.workspaces === "all" ? null : config.instagram.workspaces],
  );
  return r?.ms == null ? null : Math.max(0, Number(r.ms));
}

/** One pass of the cron job: works through what is due until its time is up. */
export async function runPosts(budgetMs = ROUND_BUDGET_MS) {
  const deadline = Date.now() + budgetMs;
  const expired = await expire();
  let rounds = 0;
  while (config.instagram.on && Date.now() < deadline) {
    const r = await claim();
    if (!r) {
      const ms = waiting.on ? await untilNextCheck() : null;
      if (ms === null || Date.now() + ms >= deadline) break;
      await waiting.sleep(ms + 250);
      continue;
    }
    rounds++;
    await inWorkspace(r.workspace_id, () => step(r, deadline));
  }
  await sweepFiles();
  return { rounds, expired };
}

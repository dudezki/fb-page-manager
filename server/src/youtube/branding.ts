import { GoogleError, channelBranding, putBanner, updateBranding, YouTubeError, type BrandingSettings, type HeldBranding } from "./google.js";
import { youtubeOpen } from "./access.js";
import { accessFor, getTwin } from "./channels.js";

/** How the Page's channel presents itself. Read from YouTube each time and passed on; nothing of it is stored. */

/** YouTube's own limits. */
export const DESCRIPTION_MAX = 1000;
export const KEYWORDS_MAX = 500;
export const BANNER = { bytes: 6 * 1024 ** 2, width: 2048, height: 1152 };

export type ChannelSettings = Partial<Record<"description" | "keywords" | "country" | "defaultLanguage", string>>;

/** YouTube keeps keywords as one line, with quotation marks around those of several words. */
export const joinKeywords = (words: string[]) => words.map((w) => w.replaceAll('"', "").trim()).filter(Boolean).map((w) => (/\s/.test(w) ? `"${w}"` : w)).join(" ");
export const splitKeywords = (line: string) => [...line.matchAll(/"([^"]*)"|(\S+)/g)].map((m) => (m[1] ?? m[2]!).trim()).filter(Boolean);

/** Google's refusal in words for the person. */
function inWords(e: unknown, what: "read" | "settings" | "banner"): never {
  if (!(e instanceof GoogleError)) throw e;
  if (e.lostAccess) throw new YouTubeError("YouTube is disconnected.", 409);
  if (e.outOfQuota) throw new YouTubeError("YouTube’s daily limit for this app is used up. Try again tomorrow.", 503);
  console.warn(JSON.stringify({ event: "youtube_branding_failed", what, status: e.status, reason: e.reason }));
  if (e.reason === "insufficientPermissions" || e.reason === "ACCESS_TOKEN_SCOPE_INSUFFICIENT") throw new YouTubeError(NO_ACCESS, 409);
  if (e.reason === "bannerValidationError") throw new YouTubeError("YouTube didn't accept this banner. It has to be a JPEG or PNG, 16:9, at least 2048 x 1152 pixels and up to 6 MB.", 400);
  if (e.reason === "bannerAlbumFull") throw new YouTubeError("The channel's album of banners on Google Photos is full. Remove some pictures there first.", 400);
  if (e.status === 403) throw new YouTubeError("YouTube didn't allow this change.", 403);
  if (e.status >= 400 && e.status < 500 && what !== "read") throw new YouTubeError(what === "banner" ? "YouTube didn't accept this banner." : "YouTube didn't accept these settings. Check the country and the language.", 400);
  // Kept as it is for a change: it may have gone through, which the caller has to know.
  if (what !== "read") throw e;
  // Not 502: that stands for a change that may have gone through, and here nothing was sent yet.
  throw new YouTubeError("Couldn’t reach YouTube. Nothing was changed. Try again.", 503);
}
const NO_ACCESS = "This channel was connected for uploading only. Reconnect it in Page Manager's Settings to change the channel.";

/** `channelId`: the channel a change was approved for. Another one connected since is left alone. */
async function held(pageId: string, toChange: boolean, channelId?: string): Promise<{ access: string; now: HeldBranding }> {
  const twin = await getTwin(pageId);
  if (!twin || !youtubeOpen()) throw new YouTubeError("This Page has no YouTube channel.", 409);
  if (twin.needsReconnect) throw new YouTubeError("YouTube is disconnected.", 409);
  if (channelId && twin.id !== channelId) throw new YouTubeError("Another channel is connected to this Page now, so nothing was changed.", 409);
  if (toChange && !twin.access.manage) throw new YouTubeError(NO_ACCESS, 409);
  try {
    const access = await accessFor(twin.ref);
    const now = await channelBranding(access);
    // The permission may be for another channel by now: that one is never read or changed.
    if (now?.id !== twin.id) throw new YouTubeError("The connection is now for another channel. Reconnect YouTube in Page Manager's Settings.", 409);
    return { access, now };
  } catch (e) {
    return inWords(e, "read");
  }
}

export const readChannelBranding = async (pageId: string, toChange = false): Promise<HeldBranding> => (await held(pageId, toChange)).now;

/**
 * Changes some of the channel's settings. YouTube clears every setting an update leaves out, so all of them are read just
 * before and go back with the change, those this app doesn't show too.
 */
export async function changeChannelSettings(pageId: string, channelId: string, to: ChannelSettings): Promise<void> {
  const { access, now } = await held(pageId, true, channelId);
  const settings: BrandingSettings = { ...now.settings, ...to };
  try {
    await updateBranding(access, now.id, settings);
  } catch (e) {
    return inWords(e, "settings");
  }
}

/** Puts a banner on the channel. Tells whether YouTube already shows another one than before. */
export async function changeBanner(pageId: string, channelId: string, image: Buffer, mime: string): Promise<{ shows: boolean }> {
  const { access, now } = await held(pageId, true, channelId);
  try {
    await putBanner(access, new Blob([new Uint8Array(image)], { type: mime }));
  } catch (e) {
    return inWords(e, "banner");
  }
  const after = await channelBranding(access).catch(() => null);
  return { shows: !!after?.banner && after.banner !== now.banner };
}

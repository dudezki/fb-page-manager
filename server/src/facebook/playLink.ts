/**
 * A link Facebook gave for playing a video, or null unless it is an https link on Facebook's or Instagram's own media servers.
 * The site only lets videos load from there (media-src in vercel.json), and nothing else is passed to the browser.
 */
export function playLink(source: unknown): string | null {
  if (typeof source !== "string") return null;
  try {
    const u = new URL(source);
    return u.protocol === "https:" && /(^|\.)(fbcdn\.net|cdninstagram\.com)$/.test(u.hostname) ? u.href : null;
  } catch {
    return null;
  }
}

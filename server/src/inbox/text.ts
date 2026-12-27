/** Pure helpers for Inbox replies: limits, unfilled gaps, and Messenger's 24-hour reply window. */

/** Messenger accepts up to 2000 characters per text message; comments allow more, but replies stay short. */
export const LIMITS = { message: 2000, comment: 8000, notes: 2000, instruction: 400 } as const;
/** Instagram's own limit isn't in Meta's documentation; this is the one its app is known to hold comments to. */
export const INSTAGRAM_REPLY_MAX = 2200;
/** The longest reply a thread takes. */
export const replyMax = (t: { kind: string; source: string }) => (t.kind === "message" ? LIMITS.message : t.source === "instagram" ? INSTAGRAM_REPLY_MAX : LIMITS.comment);

/** Meta's standard messaging window: a Page may answer within 24 hours of the person's last message. */
export const REPLY_WINDOW_MS = 24 * 60 * 60 * 1000;

/**
 * A short bracketed gap the AI leaves when it doesn't know a fact, e.g. "[café name]" or "[price]".
 * Links in markdown style ("[text](url)") and long bracketed asides are not gaps.
 */
const GAP = /\[([^[\]\n]{1,40})\](?!\()/gu;

/** The unfilled gaps in a reply, without brackets, in order. */
export function findGaps(text: string): string[] {
  return [...text.matchAll(GAP)].map((m) => m[1]!.trim()).filter((g) => g.length > 0);
}

export const hasGap = (text: string) => findGaps(text).length > 0;

/**
 * After 24 hours a person (not an automation) may still answer for 7 days with Meta's HUMAN_AGENT message tag.
 * The app must have Meta's Human Agent permission for Facebook to accept it.
 */
export const HUMAN_AGENT_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

function since(lastFanAt: string | Date | null): number | null {
  if (!lastFanAt) return null;
  const t = typeof lastFanAt === "string" ? Date.parse(lastFanAt) : lastFanAt.getTime();
  return Number.isFinite(t) ? t : null;
}

/** Milliseconds left in the standard 24-hour window, 0 when it closed or the person never wrote. */
export function windowLeftMs(lastFanAt: string | Date | null, now = Date.now()): number {
  const t = since(lastFanAt);
  return t === null ? 0 : Math.max(0, t + REPLY_WINDOW_MS - now);
}

/** Milliseconds left in the 7-day human agent window, 0 when it closed or the person never wrote. */
export function agentWindowLeftMs(lastFanAt: string | Date | null, now = Date.now()): number {
  const t = since(lastFanAt);
  return t === null ? 0 : Math.max(0, t + HUMAN_AGENT_WINDOW_MS - now);
}

/**
 * Fills [name], [full name] and [page]. When Facebook hides the name, it goes together with the comma before it:
 * "Hi, [name]!" becomes "Hi!". Any other [words] stay as blanks for the person to fill in.
 */
export function fillReply(text: string, who: { person: string; page: string }): string {
  const full = who.person.trim();
  const named = full
    ? text.replace(/\[(full )?name\]/gi, (_, f: string | undefined) => (f ? full : full.split(/\s+/)[0]!))
    : text.replace(/,?[ \t]*\[(?:full )?name\]/gi, "").replace(/^[\s,]+/, "");
  return named.replace(/\[page\]/gi, () => who.page);
}

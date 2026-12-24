import type { KindResult, ThumbnailChange, ThumbnailKind } from "../api";

/** Words for thumbnail results (Figma 73), shared by the marks, the list and the drawer. */
export const KIND_LABEL: Record<ThumbnailKind, string> = {
  artwork: "AI artwork",
  frame_text: "Frame with text",
  frame: "Plain frame",
  upload: "Uploaded image",
  earlier: "Put back",
};
/** Changes a kind needs before it is judged (MIN_RESULTS on the server). */
export const MIN_RESULTS = 3;

export const dayOf = (iso: string) => new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" });
export const timeOf = (iso: string) => new Date(iso).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
export const changes = (n: number) => `${n} ${n === 1 ? "change" : "changes"}`;
export const signed = (n: number) => `${n > 0 ? "+" : n < 0 ? "−" : ""}${Math.abs(n)}%`;
/** Green and amber only: a lower result is worth knowing, not an error. */
export const toneOf = (percent: number | null) => (percent === null ? "text-fg-3" : percent >= 15 ? "text-ok" : percent <= -15 ? "text-warn" : "text-fg-2");

/** The Result column. */
export function resultLabel(c: ThumbnailChange): string {
  switch (c.outcome) {
    case "better":
      return `${c.percent}% better`;
    case "worse":
      return `${Math.abs(c.percent!)}% worse`;
    case "same":
      return "No clear change";
    case "few_views":
      return "Too few views";
    case "no_before":
      return "No earlier views";
    case "no_peers":
      return "Too few videos";
    case "too_short":
      return "Changed again";
    case "no_views":
      return "No views given";
    default:
      return `Day ${c.day} of ${c.days}`;
  }
}

/** The answer on top of the drawer, and the sentence under it. */
export function answer(c: ThumbnailChange): { title: string; text: string } {
  const n = (v: number | null) => Math.round(v ?? 0).toLocaleString();
  const over = c.cutShort ? ` The thumbnail changed again after ${c.days} ${c.days === 1 ? "day" : "days"}, so only those count.` : "";
  const compared = `${n(c.after)} views a day since the change. Without it, about ${n(c.expected)} were expected.${over}`;
  switch (c.outcome) {
    case "better":
      return { title: `${c.percent}% more views than expected`, text: compared };
    case "worse":
      return { title: `${Math.abs(c.percent!)}% fewer views than expected`, text: compared };
    case "same":
      return { title: "No clear change", text: compared };
    case "few_views":
      return { title: "Too few views", text: `${n(c.before)} views a day before and ${n(c.after)} after. A result needs at least 20 a day.` };
    case "no_before":
      return { title: "No earlier views to compare", text: "The app needs 7 days of saved views from before the change." };
    case "no_peers":
      return { title: "Too few videos to compare with", text: `${n(c.before)} views a day before and ${n(c.after)} after. Saying what was expected takes 3 other videos of a similar age.` };
    case "too_short":
      return { title: "Changed again within a day", text: "This thumbnail wasn't up long enough to measure." };
    case "no_views":
      return { title: "No views to compare", text: "Facebook stopped giving this video's views after the change." };
    default:
      return { title: `Day ${c.day} of ${c.days}`, text: c.readyAt && Date.parse(c.readyAt) > Date.now() ? `The result is ready on ${dayOf(c.readyAt)}.` : "The result is ready after the next daily sync." };
  }
}

/** Only a finished comparison is marked beside a video's views. */
export const hasMark = (c: ThumbnailChange) => c.percent !== null;

/** One line for the thumbnail tools: the kind that does clearly best here, or null while nothing does. */
export function bestKind(kinds: KindResult[]): string | null {
  const judged = kinds.filter((k) => k.percent !== null).sort((a, b) => b.percent! - a.percent!);
  const top = judged[0];
  if (!top || top.percent! < 15) return null;
  const gain = `${top.percent}% better over ${changes(top.results)}`;
  return judged.length > 1 ? `${KIND_LABEL[top.kind]} does best on this Page · ${gain}` : `${KIND_LABEL[top.kind]} on this Page: ${gain}`;
}

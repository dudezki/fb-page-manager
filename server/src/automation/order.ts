import type { Item } from "../inbox/store.js";

/** The team's own writing since a moment: null when nobody did. The assistant's replies don't count. */
export function whoAnswered(items: Pick<Item, "fromPage" | "automated" | "createdAt" | "sentByName">[], since: Date): string | null {
  const i = items.find((x) => x.fromPage && !x.automated && Date.parse(x.createdAt) >= since.getTime());
  return i ? i.sentByName || "a person" : null;
}

/**
 * The chat as it was meant: each automatic reply right after the message it answers. Someone who writes while a reply
 * is on its way has their message stored before it, and would otherwise look answered. `answers`: which message each
 * automatic reply (by its Facebook id) was for. A photo goes out just before its text, so it moves with it.
 */
export function inReplyOrder<T extends Pick<Item, "fbId" | "fromPage" | "automated">>(items: T[], answers: Map<string, string>): T[] {
  const after = new Map<string, T[]>();
  const rest: T[] = [];
  let group: T[] = [];
  for (const i of items) {
    if (!i.automated) {
      // A customer's message between a photo and its text doesn't part the two.
      if (i.fromPage) rest.push(...group.splice(0));
      rest.push(i);
      continue;
    }
    group.push(i);
    const to = answers.get(i.fbId);
    if (to === undefined) continue;
    if (items.some((x) => x.fbId === to)) after.set(to, [...(after.get(to) ?? []), ...group]);
    else rest.push(...group);
    group = [];
  }
  return [...rest.flatMap((i) => [i, ...(after.get(i.fbId) ?? [])]), ...group];
}

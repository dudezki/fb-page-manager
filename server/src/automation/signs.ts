import { senderAction } from "../inbox/send.js";
import type { AutomationSettings } from "./settings.js";

/**
 * What the customer sees before a reply: "Seen" and "typing…", each a switch in the Page's limits. Only a Page that is
 * On shows them; in Test nothing is called and the log says what would have been. They are best effort: Facebook
 * refusing one is written to the server log and never stops the reply.
 */
export function customerSigns(o: { live: boolean; pageId: string; personId: string; settings: AutomationSettings }) {
  let queue: Promise<unknown> = Promise.resolve();
  let typing = false;
  /** In order and one at a time, so "typing…" never comes before "Seen" or after the reply. */
  const show = (action: "mark_seen" | "typing_on" | "typing_off") => {
    if (o.live) queue = queue.then(() => senderAction(o.pageId, o.personId, action)).catch((e: unknown) => console.error(`[automation] ${action} not shown:`, e instanceof Error ? e.message : e));
  };
  return {
    seen(): string | undefined {
      if (!o.settings.markSeen) return undefined;
      show("mark_seen");
      return "Seen";
    },
    typing(): string | undefined {
      if (!o.settings.showTyping) return undefined;
      if (!typing) show("typing_on");
      typing = true;
      return "typing…";
    },
    /** No reply is coming after all. */
    stop() {
      if (typing) show("typing_off");
      typing = false;
      return queue;
    },
    /** Waits until everything asked for was sent. */
    settled: () => queue,
  };
}

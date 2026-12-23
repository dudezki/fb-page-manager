import { senderAction } from "../inbox/send.js";
import type { CustomerSigns } from "./graph.js";

/** What became of a sign: Facebook accepted it, Facebook refused it, or the Page is in Test and it was only noted. */
export type SignState = "shown" | "refused" | "test";
export type Signs = Partial<Record<keyof CustomerSigns, SignState>>;

/**
 * What the customer sees while an Agent answers: "Seen" and "typing…", each a capability of that Agent. Only a Page that
 * is On shows them; in Test nothing is called. They are best effort: Facebook refusing one is kept with the run and
 * never stops the reply. `onChange` is told when one was accepted or refused.
 */
export function customerSigns(o: { live: boolean; pageId: string; personId: string; onChange?: () => void }) {
  let queue: Promise<unknown> = Promise.resolve();
  let typing = false;
  const asked = new Set<keyof CustomerSigns>();
  const state: Signs = {};
  /** In order and one at a time, so "typing…" never comes before "Seen" or after the reply. */
  const show = (action: "mark_seen" | "typing_on" | "typing_off", sign?: keyof CustomerSigns) => {
    const became = (s: SignState) => {
      if (!sign) return;
      state[sign] = s;
      o.onChange?.();
    };
    if (!o.live) return became("test");
    queue = queue
      .then(() => senderAction(o.pageId, o.personId, action))
      .then(
        () => became("shown"),
        (e: unknown) => {
          console.error(`[automation] ${action} not shown:`, e instanceof Error ? e.message : e);
          became("refused");
        },
      );
  };
  const once = (sign: keyof CustomerSigns, action: "mark_seen" | "typing_on") => {
    if (asked.has(sign)) return;
    asked.add(sign);
    show(action, sign);
  };
  return {
    /** An Agent takes the message. A second one on the same path has nothing new to show. */
    start(c: CustomerSigns) {
      if (c.seen) once("seen", "mark_seen");
      if (c.typing) {
        once("typing", "typing_on");
        typing = true;
      }
    },
    /** How the signs of an Agent stand. One that Facebook has not answered yet is left out. */
    of: (c: CustomerSigns): Signs => ({ ...(c.seen && state.seen && { seen: state.seen }), ...(c.typing && state.typing && { typing: state.typing }) }),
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

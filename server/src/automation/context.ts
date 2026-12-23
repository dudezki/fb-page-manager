import { listAssets } from "../assets/assets.js";
import { one, q } from "../db.js";
import { getPage } from "../facebook/pages.js";
import { listSavedReplies } from "../inbox/savedReplies.js";
import { fillReply } from "../inbox/text.js";
import { readProfile } from "../pageData/pageData.js";
import { getPageSettings, timezoneFor } from "../pageSettings.js";
import { NOTES_MAX, type ChatEffects, type ChatState } from "./capabilities.js";

/** What a workflow reads about a Page and a chat, shared by real messages and the Playground. */

export async function pageContext(pageId: string, name: string) {
  // People choose their own Facebook name, and saved replies are filled with it: one with a number could pass for a price.
  const personName = /\d/.test(name) ? "" : name;
  const [page, settings, tz, replies] = await Promise.all([getPage(pageId), getPageSettings(pageId), timezoneFor(pageId), listSavedReplies(pageId)]);
  const pageName = page?.name ?? "";
  let profile: Promise<string> | null = null;
  return {
    pageId,
    pageName,
    settings,
    tz,
    personName,
    savedReplies: replies.map((r) => ({ id: r.id, name: r.name, text: fillReply(r.text, { person: personName, page: pageName }) })),
    /** Facebook's own public details of the Page, read once and only when the agent asks. */
    pageData: () =>
      (profile ??= readProfile(pageId).then(({ profile: p }) =>
        [
          `Name: ${pageName}`,
          settings?.category || p?.category ? `Category: ${settings?.category || p?.category}` : "",
          p?.about ? `About: ${p.about}` : "",
          p?.phone ? `Phone: ${p.phone}` : "",
          p?.emails.length ? `Email: ${p.emails.join(", ")}` : "",
          p?.website ? `Website: ${p.website}` : "",
        ]
          .filter(Boolean)
          .join("\n"),
      )),
    async findPhotos(words: string) {
      const { assets } = await listAssets(pageId, { filter: "all", search: words || undefined });
      return assets.filter((a) => a.prompt.trim()).slice(0, 8).map((a) => ({ id: a.id, about: a.prompt.replace(/\s+/g, " ").slice(0, 160) }));
    },
  };
}

export async function chatState(pageId: string, threadId: string, personId: string): Promise<ChatState> {
  const [t, notes] = await Promise.all([
    one<{ quote: Record<string, string>; tags: string[] }>("SELECT quote, tags FROM inbox_threads WHERE id = $1", [threadId]),
    personId ? one<{ notes: string }>("SELECT notes FROM inbox_person_notes WHERE page_id = $1 AND person_id = $2", [pageId, personId]) : null,
  ]);
  return { notes: notes?.notes ?? "", tags: t?.tags ?? [], quote: t?.quote ?? {} };
}

const nothing = async () => {};
/** Test and the Playground change nothing about the chat or the person: what a run saves lasts for that run. */
export const NO_EFFECTS: ChatEffects = { saveQuote: nothing, addNote: nothing, addTag: nothing };

/**
 * On: what a run wants to save is kept until its answer stands, so one a newer message or a person overtook leaves
 * nothing behind. `save` writes it: notes and tags are added to what is stored then, never written over it.
 */
export function heldEffects(pageId: string, threadId: string, personId: string): { effects: ChatEffects; save(): Promise<void> } {
  let quote: Record<string, string> | null = null;
  const lines: string[] = [];
  const tags: string[] = [];
  return {
    effects: {
      saveQuote: async (next) => void (quote = next),
      addNote: async (line) => void lines.push(line),
      addTag: async (tag) => void tags.push(tag),
    },
    async save() {
      if (quote) await q("UPDATE inbox_threads SET quote = $2 WHERE id = $1", [threadId, JSON.stringify(quote)]);
      if (tags.length) {
        await q(
          `UPDATE inbox_threads SET tags = tags || ARRAY(SELECT n FROM unnest($2::text[]) n WHERE lower(n) NOT IN (SELECT lower(o) FROM unnest(tags) o)) WHERE id = $1`,
          [threadId, tags],
        );
      }
      if (lines.length && personId) {
        await q(
          `INSERT INTO inbox_person_notes AS p (page_id, person_id, notes) VALUES ($1, $2, $3)
           ON CONFLICT (page_id, person_id) DO UPDATE SET notes = ltrim(rtrim(p.notes, E'\\n') || E'\\n' || EXCLUDED.notes, E'\\n'), updated_by = NULL, updated_at = now()
           WHERE length(p.notes) + length(EXCLUDED.notes) < $4`,
          [pageId, personId, lines.join("\n"), NOTES_MAX],
        );
      }
    },
  };
}

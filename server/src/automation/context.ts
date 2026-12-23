import { listAssets } from "../assets/assets.js";
import { one, q } from "../db.js";
import { getPage } from "../facebook/pages.js";
import { listSavedReplies } from "../inbox/savedReplies.js";
import { fillReply } from "../inbox/text.js";
import { readProfile } from "../pageData/pageData.js";
import { getPageSettings, timezoneFor } from "../pageSettings.js";
import type { ChatEffects, ChatState } from "./capabilities.js";

/** What a workflow reads about a Page and a chat, shared by real messages and the Playground. */

export async function pageContext(pageId: string, personName: string) {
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

export const chatEffects = (pageId: string, threadId: string, personId: string, saveNotes: (notes: string) => Promise<void>): ChatEffects => ({
  saveQuote: async (quote) => void (await q("UPDATE inbox_threads SET quote = $2 WHERE id = $1", [threadId, JSON.stringify(quote)])),
  saveTags: async (tags) => void (await q("UPDATE inbox_threads SET tags = $2 WHERE id = $1", [threadId, tags])),
  saveNotes: async (notes) => {
    if (personId) await saveNotes(notes);
  },
});

/** A clothes or background photo of your own, for what the outfit and place lookups don't have. One of each. */
export type ReferenceKind = "clothes" | "background";
export type ReferenceIds = Record<ReferenceKind, string | null>;

const list = (words: string[]) => (words.length > 1 ? `${words.slice(0, -1).join(", ")} and ${words.at(-1)}` : (words[0] ?? ""));

/** What goes with the prompt, as the model will get it, and what doesn't because the model takes no photos. */
export function referencePlan(o: { model: { id: string; label: string; references: boolean }; name?: string; images: number; photos: ReferenceIds }) {
  const { clothes, background } = o.photos;
  if (!o.model.references) {
    const lost = [o.images ? `${o.name}'s images` : "", clothes ? "your clothes photo" : "", background ? "your background photo" : ""].filter(Boolean);
    return { total: 0, line: "", warning: o.model.id && lost.length ? `${o.model.label} can't use reference photos, so ${list(lost)} won't be sent. Pick a model that can.` : null };
  }
  const total = o.images + (clothes ? 1 : 0) + (background ? 1 : 0);
  const sent = [o.images ? `${o.name} (${o.images})` : "", clothes ? "the clothes" : "", background ? "the background" : ""].filter(Boolean);
  const leave = [clothes ? "the outfit" : "", background ? "the place" : ""].filter(Boolean);
  const line = total ? `${total} image${total === 1 ? " goes" : "s go"} with your prompt: ${list(sent)}.${leave.length ? ` Leave ${list(leave)} out of your description.` : ""}` : "";
  return { total, line, warning: null };
}

import { computed, ref } from "vue";
import { useWardrobe } from "../lib/wardrobe";
import type { HairPick } from "../lib/wardrobeApi";
import { useWardrobePreview } from "./useWardrobePreview";

/** The hairstyle being picked in the Photo setup drawer, before "Use these". `hasCharacter`: someone whose own hair it replaces. */
export function useHairDraft(hasCharacter: () => boolean) {
  const { hairs } = useWardrobe();
  const hair = ref<string | null>(null);
  /** Kept while looking at other styles; a style that doesn't take one ignores it. */
  const colour = ref<string | null>(null);
  const bangs = ref<string | null>(null);
  const style = computed(() => hairs.value.get(hair.value ?? "") ?? null);
  const takes = (change: "colour" | "bangs") => !style.value || style.value.canChange.includes(change);

  function start(p: HairPick) {
    hair.value = p.hair;
    colour.value = p.hairColour;
    bangs.value = p.hairBangs;
  }
  const pick = (id: string) => (hair.value = hair.value === id ? null : id);
  const clear = () => (hair.value = colour.value = bangs.value = null);
  const result = computed<HairPick>(() => ({
    hair: hair.value,
    hairColour: hair.value && takes("colour") ? colour.value : null,
    hairBangs: hair.value && takes("bangs") ? bangs.value : null,
  }));
  /** Bangs were chosen, but this style has no place for them. */
  const bangsOff = computed(() => {
    if (!style.value || !bangs.value || takes("bangs")) return null;
    return style.value.tags.includes("slicked back") ? `${style.value.name} is slicked back, so bangs are off.` : `${style.value.name} sets its own front, so bangs are off.`;
  });

  const shown = computed(() => (hair.value ? { ...result.value, character: hasCharacter() } : null));
  return { hair, colour, bangs, style, takes, start, pick, clear, result, bangsOff, ...useWardrobePreview(shown, (r) => r.hair) };
}
export type HairDraft = ReturnType<typeof useHairDraft>;

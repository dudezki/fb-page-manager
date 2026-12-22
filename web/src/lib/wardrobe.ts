import { computed, ref, shallowRef } from "vue";
import type { IconName } from "../components/Icon.vue";
import { wardrobeApi, type CustomOutfit, type OutfitPiece, type Wardrobe, type WardrobeAttribute, type WardrobeItem } from "./wardrobeApi";

/** The catalog, loaded once per visit and shared by the picker and Settings. */
const catalog = shallowRef<Wardrobe | null>(null);
const loadError = ref<string | null>(null);
let loading: Promise<void> | null = null;

export function loadWardrobe(force = false) {
  if (force) loading = null;
  loadError.value = null;
  loading ??= wardrobeApi.read().then(
    (r) => void (catalog.value = r),
    (e) => {
      loading = null;
      loadError.value = e instanceof Error ? e.message : String(e);
    },
  );
  return loading;
}
const items = computed(() => new Map(catalog.value?.items.map((i) => [i.id, i]) ?? []));
const outfits = computed(() => new Map(catalog.value?.outfits.map((o) => [o.id, o]) ?? []));
const attributes = computed(() => new Map(catalog.value?.attributes.map((a) => [a.id, a]) ?? []));
export const useWardrobe = () => ({ catalog, loadError, items, outfits, attributes });

/** Puts a saved entry into the shared list, so every open screen shows it. */
export function keepEntry<K extends "items" | "outfits" | "attributes">(type: K, entry: Wardrobe[K][number]) {
  const now = catalog.value;
  if (!now) return;
  const list = now[type] as { id: string }[];
  const next = list.some((x) => x.id === entry.id) ? list.map((x) => (x.id === entry.id ? entry : x)) : [...list, entry];
  catalog.value = { ...now, [type]: next };
}

const CATEGORY_ICON: Record<string, IconName> = { tops: "top", bottoms: "trousers", dresses: "dress", outerwear: "jacket", sets: "set", footwear: "shoe" };
const SPOT_ICON: Record<string, IconName> = { bag: "bag", hat: "cap", glasses: "glasses", hair: "clip", neck: "necklace", ears: "earrings", wrist: "watch", waist: "belt" };
export const itemIcon = (i: Pick<WardrobeItem, "category" | "spot">): IconName => (i.spot ? SPOT_ICON[i.spot] : CATEGORY_ICON[i.category]) ?? "hanger";
export const SPOT_LABELS: Record<string, string> = { bag: "Bag", hat: "Hat", glasses: "Glasses", hair: "In the hair", neck: "Around the neck", ears: "On the ears", wrist: "On the wrist", waist: "At the waist" };

/** Whether a fit, material or pattern makes sense on this piece. The server applies the same rule. */
export const suits = (i: WardrobeItem, a: WardrobeAttribute) =>
  i.canChange.includes(a.kind as never) && (!a.categories.length || a.categories.includes(i.category)) && !a.excludes.some((t) => i.tags.includes(t));

export const listNames = (names: string[]) => (names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : (names[0] ?? ""));

const WHOLE = ["dresses", "sets"];
const HALF = ["tops", "bottoms"];
/** Never worn together, whatever the layering. */
const onlyOne = (a: WardrobeItem, b: WardrobeItem) =>
  (a.category === b.category && !["tops", "accessories"].includes(a.category)) ||
  (WHOLE.includes(a.category) && WHOLE.includes(b.category)) ||
  (a.spot === b.spot && (a.spot === "hat" || a.spot === "glasses"));
/** Worn together only when layered on purpose. */
const needsLayering = (a: WardrobeItem, b: WardrobeItem) =>
  (WHOLE.includes(a.category) && HALF.includes(b.category)) || (HALF.includes(a.category) && WHOLE.includes(b.category)) || (a.category === "tops" && b.category === "tops");

export interface Added {
  next: CustomOutfit;
  /** Pieces the new one took the place of. */
  replaced: WardrobeItem[];
  /** The same pick with both kept, when that can be worn. */
  layered: CustomOutfit | null;
}
/** Adds a piece. The new pick wins: whatever can't be worn with it comes off. */
export function addPiece(now: CustomOutfit, item: WardrobeItem, all: Map<string, WardrobeItem>): Added {
  const piece: OutfitPiece = { id: item.id };
  const others = now.pieces.flatMap((p) => all.get(p.id) ?? []);
  const never = others.filter((o) => onlyOne(o, item));
  // Two tops at most, even layered: the one underneath stays.
  const tops = item.category === "tops" ? others.filter((o) => o.category === "tops") : [];
  if (tops.length > 1) never.push(...tops.slice(1));
  const clash = others.filter((o) => !never.includes(o) && needsLayering(o, item));
  const without = (gone: WardrobeItem[]) => [...now.pieces.filter((p) => !gone.some((g) => g.id === p.id)), piece];
  if (now.layered || !clash.length) return { next: { ...now, pieces: without(never) }, replaced: never, layered: null };
  return { next: { ...now, pieces: without([...never, ...clash]) }, replaced: [...never, ...clash], layered: { pieces: without(never), layered: true } };
}

const wornOf = (o: CustomOutfit, all: Map<string, WardrobeItem>) => {
  const worn = o.pieces.flatMap((p) => all.get(p.id) ?? []);
  const whole = worn.find((i) => WHOLE.includes(i.category));
  const tops = worn.filter((i) => i.category === "tops");
  return { over: whole ?? (tops.length > 1 ? tops.at(-1)! : null), under: whole ? worn.filter((i) => HALF.includes(i.category)) : tops.slice(0, -1) };
};
/** Turns layering on or off. Off: the pieces underneath come off. */
export function setLayered(now: CustomOutfit, on: boolean, all: Map<string, WardrobeItem>): Added {
  const under = on ? [] : wornOf(now, all).under;
  return { next: { layered: on, pieces: now.pieces.filter((p) => !under.some((u) => u.id === p.id)) }, replaced: under, layered: null };
}
/** "Worn on top" / "Worn underneath", when the outfit is layered. */
export function layerOf(id: string, o: CustomOutfit, all: Map<string, WardrobeItem>) {
  const { over, under } = wornOf(o, all);
  if (!over || !under.length) return null;
  return over.id === id ? "Worn on top" : under.some((u) => u.id === id) ? "Worn underneath" : null;
}

/** A small 4:5 JPEG for a card, cropped from the middle. */
export async function cardJpeg(img: HTMLImageElement): Promise<string> {
  const c = document.createElement("canvas");
  [c.width, c.height] = [480, 600];
  const s = Math.max(480 / img.naturalWidth, 600 / img.naturalHeight);
  const [w, h] = [img.naturalWidth * s, img.naturalHeight * s];
  c.getContext("2d")!.drawImage(img, (480 - w) / 2, (600 - h) / 2, w, h);
  return c.toDataURL("image/jpeg", 0.86).split(",")[1]!;
}

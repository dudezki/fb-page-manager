import { defineStore } from "pinia";
import { ref } from "vue";

/**
 * The floating player (Figma 82): one video that keeps playing over every page. A card's player hands its video
 * here when the person leaves the page or presses Pop out, with the second it had reached; "Back to video" hands it
 * back the same way. Nothing here is a secret: the play link is fetched fresh by the player and never stored.
 */
export type Corner = "br" | "bl" | "tr" | "tl";
export interface FloatingVideo {
  pageId: string;
  videoId: string;
  label: string;
  lengthSec: number | null;
  /** Reels float tall (9:16), other videos wide (16:9). */
  tall: boolean;
  thumbnail: string | null;
  /** Where the video was playing, for "Back to video". */
  back: string;
  /** The second to pick up from. */
  startAt: number;
}

const CORNER_KEY = "floatingPlayerCorner";
const corners: Corner[] = ["br", "bl", "tr", "tl"];

export const usePlayerStore = defineStore("player", () => {
  const floating = ref<FloatingVideo | null>(null);
  const saved = localStorage.getItem(CORNER_KEY) as Corner | null;
  const corner = ref<Corner>(saved && corners.includes(saved) ? saved : "br");
  /** A video handed back to its card: the card with this id starts at this second when it shows. */
  const resume = ref<{ videoId: string; startAt: number } | null>(null);

  function float(v: FloatingVideo) {
    resume.value = null;
    floating.value = v;
  }
  function close() {
    floating.value = null;
  }
  function handBack(startAt: number) {
    const v = floating.value;
    if (!v) return null;
    resume.value = { videoId: v.videoId, startAt };
    floating.value = null;
    return v.back;
  }
  function setCorner(c: Corner) {
    corner.value = c;
    localStorage.setItem(CORNER_KEY, c);
  }
  /** Signing out: nothing keeps playing for the next person. */
  function reset() {
    floating.value = null;
    resume.value = null;
  }
  return { floating, corner, resume, float, close, handBack, setCorner, reset };
});

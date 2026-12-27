import { instagramApi } from "../lib/instagramApi";
import { sendingStore } from "./sending";

/** Reels on their way to Instagram. Whoever starts, retries or stops one calls `check`. */
export const useInstagramStore = sendingStore("instagram", instagramApi.uploads);

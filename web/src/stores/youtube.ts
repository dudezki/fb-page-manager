import { youtubeApi } from "../lib/youtubeApi";
import { sendingStore } from "./sending";

/** Videos on their way to YouTube. Whoever starts, retries or stops one calls `check`. */
export const useYouTubeStore = sendingStore("youtube", youtubeApi.uploads);

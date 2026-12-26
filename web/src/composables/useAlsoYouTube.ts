import { computed, reactive, ref } from "vue";
import { youtubeApi, type Posted } from "../lib/youtubeApi";

const KEY = (pageId: string) => `youtubeThumbnail:${pageId}`;

/** Where the video stands on YouTube: `none` shows nothing. */
export type AlsoState = "none" | "ready" | "waiting" | "reconnect";

/**
 * "Also change it on YouTube" (Figma 88), for the video whose thumbnail is being made. Facebook gets the picture first.
 * When YouTube then refuses, Facebook keeps it and only YouTube is tried again. The choice is remembered per Page here.
 */
export function useAlsoYouTube(stateOf: (v: Posted) => AlsoState, onSent: () => void) {
  const video = ref<Posted | null>(null);
  const ticked = ref(false);
  const sending = ref(false);
  const failed = ref<string | null>(null);
  let picture: string | null = null; // what Facebook took and YouTube didn't yet

  const state = computed(() => (video.value ? stateOf(video.value) : "none"));
  const on = computed(() => ticked.value && state.value === "ready");

  /** The picture changed, so there is nothing to try again. */
  function forget() {
    if (sending.value) return;
    failed.value = picture = null;
  }
  function start(v: Posted) {
    video.value = v;
    ticked.value = localStorage.getItem(KEY(v.pageId)) === "1";
    forget();
  }
  function tick(value: boolean) {
    ticked.value = value;
    if (!video.value) return;
    if (value) localStorage.setItem(KEY(video.value.pageId), "1");
    else localStorage.removeItem(KEY(video.value.pageId));
  }
  /** False when YouTube kept its old one; `failed` says why. */
  async function send(jpeg: string): Promise<boolean> {
    if (!video.value) return false;
    picture = jpeg;
    sending.value = true;
    try {
      await youtubeApi.thumbnail(video.value, jpeg);
      failed.value = picture = null;
      return true;
    } catch (e) {
      failed.value = e instanceof Error ? e.message : String(e);
      return false;
    } finally {
      sending.value = false;
    }
  }
  async function retry() {
    if (picture && !sending.value && (await send(picture))) onSent();
  }
  return reactive({ video, state, on, ticked, sending, failed, start, tick, forget, send, retry });
}
export type AlsoYouTube = ReturnType<typeof useAlsoYouTube>;

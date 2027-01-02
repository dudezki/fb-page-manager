import { request, type Batch } from "../api";

/** Content › To do checked against Facebook, YouTube and Instagram, and posting from its rows (Figma 110). Super admin only. */
export type Place = "facebook" | "youtube" | "instagram";
export const PLACES: Place[] = ["facebook", "youtube", "instagram"];
export const PLACE_NAME: Record<Place, string> = { facebook: "Facebook", youtube: "YouTube", instagram: "Instagram" };
/** go: not there. done: there. maybe: looks posted, but not from here. sending: on its way. later: has a time. */
export type Mark = "go" | "done" | "maybe" | "sending" | "later";

export interface Found {
  place: Place;
  id: string | null;
  title: string | null;
  url: string | null;
  durationSec: number | null;
  publishedAt: string | null;
  views: number | null;
}
export interface PlaceState {
  place: Place;
  mark: Mark;
  url: string | null;
  at: string | null;
  found: Found | null;
  /** A person said it is the same video. */
  linked: boolean;
  /** The last try from here failed; it can be sent again. */
  failed: boolean;
}
export interface MovieState {
  /** Only the platforms this movie can go to. Empty while it can't be posted at all. */
  places: PlaceState[];
  note: string | null;
}
export interface TodoStates {
  checkedAt: string | null;
  movies: Record<string, MovieState>;
}
export type Answer =
  | { kind: "clear"; place: Place; line: string; live: boolean }
  | { kind: "there"; place: Place; state: PlaceState; live: boolean }
  | { kind: "same"; place: Place; found: Found; live: boolean }
  | { kind: "similar"; place: Place; found: Found; live: boolean }
  | { kind: "notReady"; place: Place; reason: string; live: boolean };
export interface PostResult {
  place: Place;
  ok: boolean;
  error: string | null;
}

const enc = encodeURIComponent;
export const todoApi = {
  states: (pageId: string) => request<TodoStates>("GET", `/api/pages/${enc(pageId)}/todo`),
  /** Reads all three lists now. `failed`: the platforms that couldn't be read. */
  checkAll: (pageId: string) => request<TodoStates & { failed: Place[] }>("POST", `/api/pages/${enc(pageId)}/todo/check`),
  check: (movieId: string, place: Place, signal?: AbortSignal) => request<{ answer: Answer }>("POST", `/api/batches/${enc(movieId)}/post-check`, { place }, signal).then((r) => r.answer),
  /** Refused with 409 and the answer (ApiError.data.answer) when the check finds something new. */
  post: (movieId: string, places: Place[], anyway: Place[] = []) => request<{ batch: Batch; results: PostResult[] }>("POST", `/api/batches/${enc(movieId)}/post-to`, { places, anyway }),
  same: (movieId: string, place: Place, postId: string) => request<{ ok: true }>("PUT", `/api/batches/${enc(movieId)}/same-video`, { place, postId }),
  notSame: (movieId: string, place: Place) => request<{ ok: true }>("DELETE", `/api/batches/${enc(movieId)}/same-video/${place}`),
};

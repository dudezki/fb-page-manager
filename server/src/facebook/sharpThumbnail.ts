/**
 * A video's `picture` is a small preview, blurry when a card stretches it. Its thumbnail list has the chosen one at
 * full size. Only the one marked as chosen is used: any other could be a different frame from what people see.
 */
export interface RemoteThumbnail {
  uri?: string;
  width?: number;
  height?: number;
  is_preferred?: boolean;
}

export const THUMBNAILS = "thumbnails{uri,width,height,is_preferred}";

/** The chosen thumbnail at its largest, or null when Facebook didn't mark one. */
export function chosenThumbnail(list: { data?: RemoteThumbnail[] } | undefined): (RemoteThumbnail & { uri: string }) | null {
  const chosen = (list?.data ?? []).filter((t): t is RemoteThumbnail & { uri: string } => !!t.is_preferred && !!t.uri?.startsWith("https://"));
  return chosen.sort((a, b) => (b.width ?? 0) * (b.height ?? 0) - (a.width ?? 0) * (a.height ?? 0))[0] ?? null;
}

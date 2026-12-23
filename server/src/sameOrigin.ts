/** True when the Origin header names this very host. */
export function sameOrigin(origin: string, host: string | undefined) {
  try {
    return !!host && new URL(origin).host === host;
  } catch {
    return false;
  }
}

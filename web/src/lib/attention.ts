import { ref } from "vue";

/**
 * Whether anyone is using this tab. Neon bills for every hour the database is awake and it only sleeps after five quiet
 * minutes, so a tab nobody touches must stop asking. Repeating requests check `isAway()` first and catch up in `onBack`.
 */
const IDLE_MS = 15 * 60_000;

/** True after 15 minutes without a move, tap, scroll or key. */
export const idle = ref(false);
/** Touched since the browser last called the tab hidden. Some browsers say so of a tab the person is looking at. */
let inUse = false;
export const isAway = () => idle.value || (document.hidden && !inUse);

const callbacks = new Set<() => void>();
/** Runs `fn` when the tab is shown again, or touched again after being idle. Returns the function that stops it. */
export function onBack(fn: () => void) {
  callbacks.add(fn);
  return () => void callbacks.delete(fn);
}
const back = () => [...callbacks].forEach((fn) => fn());

let last = 0;
function check() {
  const left = last + IDLE_MS - Date.now();
  if (left > 0) window.setTimeout(check, left);
  else idle.value = true;
}
function touched() {
  last = Date.now();
  if (!isAway()) return;
  inUse = true;
  if (idle.value) {
    idle.value = false;
    check();
  }
  back();
}

let x = 0;
let y = 0;
function moved(e: PointerEvent) {
  // Browsers can report a "move" when the page shifts under a still pointer.
  if (e.screenX === x && e.screenY === y) return;
  x = e.screenX;
  y = e.screenY;
  touched();
}

/** Called once, when the app starts. */
export function watchAttention() {
  last = Date.now();
  check();
  const quiet = { passive: true, capture: true };
  window.addEventListener("pointermove", moved, quiet);
  for (const type of ["pointerdown", "keydown", "wheel", "touchstart"]) window.addEventListener(type, touched, quiet);
  document.addEventListener("visibilitychange", () => {
    inUse = false;
    if (document.hidden) return;
    if (idle.value) touched();
    else {
      last = Date.now();
      back();
    }
  });
}

import { ref } from "vue";

/**
 * A reorderable list with one grip handle per row (global UI rule): drag the grip with mouse or touch, or focus it and
 * press Arrow Up/Down. The grabbed row lifts and follows the pointer; rows it passes slide aside; the order changes only
 * once it settles (200 ms, instant with reduced motion). Escape cancels a drag.
 *
 * Wire it up: `ref="listEl"` on the list, `:ref="(el) => (rowEls[i] = el as HTMLElement)"`, `:style="rowStyle(i)"` and
 * `:class="rowMotion(i)"` on each row, and `gripProps(i)` (v-bind) plus the listeners on each grip button.
 */
export function useReorder(o: { count: () => number; move: (from: number, to: number) => void; name: string }) {
  const listEl = ref<HTMLElement | null>(null);
  const rowEls: HTMLElement[] = [];
  type Drag = { from: number; to: number; dy: number; startY: number; tops: number[]; heights: number[]; min: number; max: number; pointerId: number; settling: boolean };
  const drag = ref<Drag | null>(null);
  const instant = ref(false); // no transitions for the frame the new order is committed
  const SETTLE_MS = 200;

  const focusGrip = (i: number) => requestAnimationFrame(() => document.querySelector<HTMLButtonElement>(`[data-grip="${o.name}-${i}"]`)?.focus());
  const relY = (e: PointerEvent) => e.clientY - listEl.value!.getBoundingClientRect().top;
  const move = (from: number, to: number) => {
    if (to < 0 || to >= o.count() || to === from) return;
    o.move(from, to);
  };

  function onGripKey(e: KeyboardEvent, i: number) {
    if (e.key === "Escape" && drag.value && !drag.value.settling) {
      e.preventDefault();
      settle(drag.value.from);
      return;
    }
    if (drag.value || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return;
    e.preventDefault();
    const to = e.key === "ArrowUp" ? i - 1 : i + 1;
    if (to < 0 || to >= o.count()) return;
    move(i, to);
    focusGrip(to);
  }
  function onGripDown(e: PointerEvent, i: number) {
    if (e.button !== 0 || drag.value || !listEl.value) return;
    const top0 = listEl.value.getBoundingClientRect().top;
    const rects = Array.from({ length: o.count() }, (_, k) => rowEls[k]!.getBoundingClientRect());
    const tops = rects.map((r) => r.top - top0);
    const heights = rects.map((r) => r.height);
    const last = tops.length - 1;
    const grip = e.currentTarget as HTMLElement;
    grip.setPointerCapture(e.pointerId);
    grip.focus();
    e.preventDefault(); // no text selection while dragging
    drag.value = {
      from: i,
      to: i,
      dy: 0,
      startY: relY(e),
      tops,
      heights,
      min: tops[0]! - tops[i]!,
      max: tops[last]! + heights[last]! - heights[i]! - tops[i]!,
      pointerId: e.pointerId,
      settling: false,
    };
  }
  function onGripMove(e: PointerEvent) {
    const d = drag.value;
    if (!d || d.settling || e.pointerId !== d.pointerId) return;
    d.dy = Math.min(d.max, Math.max(d.min, relY(e) - d.startY));
    // A row makes way once the grabbed row's leading edge passes its middle.
    const top = d.tops[d.from]! + d.dy;
    const bottom = top + d.heights[d.from]!;
    let to = d.from;
    d.tops.forEach((t, k) => {
      const mid = t + d.heights[k]! / 2;
      if (k < d.from && top < mid) to--;
      if (k > d.from && bottom > mid) to++;
    });
    d.to = to;
  }
  function onGripUp(e: PointerEvent) {
    const d = drag.value;
    if (!d || d.settling || e.pointerId !== d.pointerId) return;
    settle(e.type === "pointercancel" ? d.from : d.to);
  }
  /** Glide the row into slot `to`, then commit the order. */
  function settle(to: number) {
    const d = drag.value!;
    const h = d.heights[d.from]!;
    d.to = to;
    d.settling = true;
    d.dy = (to > d.from ? d.tops[to]! + d.heights[to]! - h : d.tops[to]!) - d.tops[d.from]!;
    const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
    setTimeout(
      () => {
        instant.value = true;
        const from = d.from;
        drag.value = null;
        move(from, to);
        focusGrip(to);
        requestAnimationFrame(() => requestAnimationFrame(() => (instant.value = false)));
      },
      reduce ? 0 : SETTLE_MS,
    );
  }
  function rowStyle(k: number) {
    const d = drag.value;
    if (!d) return undefined;
    if (k === d.from) return { transform: `translateY(${d.dy}px) scale(${d.settling ? 1 : 1.015})`, zIndex: 10 };
    const h = d.heights[d.from]!;
    if (d.from < k && k <= d.to) return { transform: `translateY(${-h}px)` };
    if (d.to <= k && k < d.from) return { transform: `translateY(${h}px)` };
    return undefined;
  }
  function rowMotion(k: number) {
    const d = drag.value;
    if (instant.value || !d) return "";
    if (k === d.from && !d.settling) return ""; // the grabbed row tracks the pointer 1:1 and only animates when it settles
    return "transition-transform duration-200 ease-out motion-reduce:transition-none";
  }
  const gripProps = (i: number) => ({ "data-grip": `${o.name}-${i}` });

  return { listEl, rowEls, drag, onGripKey, onGripDown, onGripMove, onGripUp, rowStyle, rowMotion, gripProps };
}

/**
 * Media skeletons for the whole app, in one place (no per-image markup).
 *
 * Every <img> and <video> (without a poster) that is still loading gets a shimmering skeleton laid exactly over its box (same size,
 * same corner radius), and the media itself waits invisible. When the pixels have landed (decoded, so nothing
 * paints half-done) the media fades in while the skeleton fades out on top of it: a cross-fade with no blank frame
 * and no layout shift. Media that is already cached shows at once, without a skeleton.
 *
 * Media with no size of its own before it loads (width/height from the file) has nothing to cover, so it only
 * fades in. Opt out with `data-no-skeleton`. Reduced motion: still skeleton, no fades.
 */
const FADE_MS = 260;
type Media = HTMLImageElement | HTMLVideoElement;
const active = new WeakMap<Media, () => void>();
const reduce = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

function ready(el: Media) {
  // Videos here preload metadata only, so their first sign of life is the metadata (size and first frame box).
  return el instanceof HTMLImageElement ? el.complete && el.naturalWidth > 0 : el.readyState >= 1;
}
function hasSource(el: Media) {
  return el instanceof HTMLImageElement ? !!(el.currentSrc || el.getAttribute("src")) : !!(el.currentSrc || el.getAttribute("src") || el.querySelector("source"));
}

/**
 * The skeleton is absolute, so a clipping or scrolling ancestor that is not positioned would neither clip nor scroll
 * it. When one sits between the media and its containing block, the parent becomes that block while loading.
 */
function needsAnchor(el: Media) {
  for (let p = el.parentElement; p && p !== el.offsetParent; p = p.parentElement) {
    if (getComputedStyle(p).overflow !== "visible") return true;
  }
  return false;
}

function track(el: Media) {
  active.get(el)?.(); // a new src on a reused element starts over
  // A video with a poster already has a picture to show.
  const skip = el.hasAttribute("data-no-skeleton") || (el instanceof HTMLVideoElement && !!el.getAttribute("poster"));
  if (skip || !hasSource(el) || ready(el)) {
    el.removeAttribute("data-media-wait");
    return;
  }
  el.setAttribute("data-media-wait", "");

  // The skeleton: a sibling laid over the element's box, in the same containing block.
  let skel: HTMLSpanElement | null = null;
  let ro: ResizeObserver | null = null;
  const place = () => {
    if (!skel) return;
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    skel.style.display = w && h ? "" : "none";
    skel.style.left = `${el.offsetLeft}px`;
    skel.style.top = `${el.offsetTop}px`;
    skel.style.width = `${w}px`;
    skel.style.height = `${h}px`;
    skel.style.borderRadius = getComputedStyle(el).borderRadius;
  };
  const parent = el.parentElement;
  if (parent && el.offsetParent) {
    if (needsAnchor(el)) parent.setAttribute("data-media-anchor", "");
    skel = document.createElement("span");
    skel.className = "media-skel";
    skel.setAttribute("aria-hidden", "true");
    el.insertAdjacentElement("afterend", skel);
    place();
    ro = new ResizeObserver(place);
    ro.observe(el);
  }

  const drop = () => {
    skel?.remove();
    if (parent && ![...parent.children].some((c) => c.classList.contains("media-skel"))) parent.removeAttribute("data-media-anchor");
  };
  let cancelled = false;
  const reveal = () => {
    if (cancelled) return; // a newer src took over while this one was decoding
    active.delete(el);
    ro?.disconnect();
    el.removeAttribute("data-media-wait");
    if (!skel || reduce()) return drop();
    skel.classList.add("media-skel-out");
    setTimeout(drop, FADE_MS + 40);
  };
  const evt = el instanceof HTMLImageElement ? "load" : "loadedmetadata";
  const unlisten = () => {
    el.removeEventListener(evt, onLoad);
    el.removeEventListener("error", onError);
  };
  const onLoad = () => {
    unlisten();
    // Wait for the decode so the image appears whole in the frame it fades in.
    if (el instanceof HTMLImageElement) el.decode().then(reveal, reveal);
    else reveal();
  };
  const onError = () => {
    unlisten();
    reveal();
  };
  el.addEventListener(evt, onLoad);
  el.addEventListener("error", onError);
  active.set(el, () => {
    cancelled = true;
    active.delete(el);
    unlisten();
    ro?.disconnect();
    drop();
    el.removeAttribute("data-media-wait");
  });
  // It may have finished between the check and the listeners.
  if (ready(el)) onLoad();
}

function scan(node: Node) {
  if (node instanceof HTMLImageElement || node instanceof HTMLVideoElement) track(node);
  else if (node instanceof Element) node.querySelectorAll<Media>("img, video").forEach(track);
}

export function installMediaLoading(root: HTMLElement = document.body) {
  scan(root);
  new MutationObserver((records) => {
    for (const r of records) {
      if (r.type === "attributes") {
        if (r.target instanceof HTMLImageElement || r.target instanceof HTMLVideoElement) track(r.target);
        continue;
      }
      r.addedNodes.forEach(scan);
      // Removed while loading: drop its skeleton too.
      r.removedNodes.forEach((n) => {
        if (n instanceof HTMLImageElement || n instanceof HTMLVideoElement) active.get(n)?.();
        else if (n instanceof Element) n.querySelectorAll<Media>("img, video").forEach((m) => active.get(m)?.());
      });
    }
  }).observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ["src", "srcset", "poster"] });
}

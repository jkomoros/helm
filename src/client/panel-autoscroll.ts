/**
 * A ready-made part dragging near the edge of what is seen of its panel
 * (`<helm-rank>`, `src/web/panel-kit.ts`) asks helm's page to scroll: an
 * inline panel's frame is as tall as its page, so what scrolls is helm's,
 * which the frame cannot reach. Only a little at a time, only what holds
 * that frame, and only while the pointer is near its visible edge.
 */

/** How near the edge, in pixels, a drag starts to scroll. */
export const EDGE = 56;
/** The most one step scrolls, in pixels. */
export const STEP_MAX = 18;

/**
 * How far to scroll for a pointer at `y`, with `top` and `bottom` the
 * visible edges, all in one coordinate space: negative up, positive down,
 * faster the nearer the edge, 0 away from it.
 */
export function autoscrollStep(y: number, top: number, bottom: number): number {
  if (!Number.isFinite(y) || !(bottom > top)) return 0;
  // A short view has a short edge, so its middle still stands still.
  const edge = Math.min(EDGE, (bottom - top) / 4);
  const speed = (into: number) =>
    Math.max(2, Math.round(STEP_MAX * Math.min(1, into / edge)));
  if (y < top + edge) return -speed(top + edge - y);
  if (y > bottom - edge) return speed(y - (bottom - edge));
  return 0;
}

/** Whether an element scrolls vertically, by its style and its content. */
function scrolls(element: Element): boolean {
  const overflow = getComputedStyle(element).overflowY;
  return (overflow === "auto" || overflow === "scroll") &&
    element.scrollHeight > element.clientHeight + 1;
}

/**
 * Scrolls what holds `frame` for a pointer at `y` in the frame's viewport,
 * and says how far it went, in pixels: 0 if it did not.
 */
export function scrollAround(frame: HTMLIFrameElement, y: number): number {
  const box = frame.getBoundingClientRect();
  const at = box.top + y;
  // The nearest box that scrolls, else the document.
  let holder: Element | null = frame.parentElement;
  while (holder && !scrolls(holder)) holder = holder.parentElement;
  const root = document.scrollingElement ?? document.documentElement;
  const target = holder ?? root;
  const viewTop = visualViewport?.offsetTop ?? 0;
  const viewBottom = viewTop + (visualViewport?.height ?? innerHeight);
  let top = viewTop;
  let bottom = viewBottom;
  if (holder) {
    const held = holder.getBoundingClientRect();
    top = Math.max(top, held.top);
    bottom = Math.min(bottom, held.bottom);
  }
  const step = autoscrollStep(at, top, bottom);
  // The frame's own edge in sight: past it is nothing to drag to.
  if (
    step === 0 || (step < 0 && box.top >= top) ||
    (step > 0 && box.bottom <= bottom)
  ) {
    return 0;
  }
  const before = target.scrollTop;
  target.scrollTop = before + step;
  return target.scrollTop - before;
}

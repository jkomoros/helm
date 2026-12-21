/**
 * Zooming and panning the picture of helm's browser, in the page only
 * (`docs/design/browser-remote.md`, layer 3). The canvas is scaled with a
 * CSS transform on the user's own device; Chrome's window, viewport and
 * device scale factor never change, so a page sees nothing of it.
 *
 * A zoom is `translate(x, y) scale(scale)` from the canvas's top left corner,
 * in CSS pixels of its untransformed box. The picture always covers that
 * box: it is never smaller than it fits, and never pulled off its edges.
 */

export interface Zoom {
  scale: number;
  x: number;
  y: number;
}

/** The picture as it fits, unzoomed. */
export const FIT: Zoom = { scale: 1, x: 0, y: 0 };

/** The furthest in a pinch goes. */
export const ZOOM_MAX = 5;

/** How far a double tap zooms in. */
export const DOUBLE_TAP_SCALE = 2;

/** A box on screen: an element's `getBoundingClientRect()`. */
export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** `zoom` kept to the box (`width` by `height`) it scales within. */
export function clampZoom(zoom: Zoom, width: number, height: number): Zoom {
  const scale = Math.min(ZOOM_MAX, Math.max(1, zoom.scale));
  const keep = (at: number, size: number) =>
    Math.min(0, Math.max(size - size * scale, at));
  return { scale, x: keep(zoom.x, width), y: keep(zoom.y, height) };
}

/**
 * `zoom` scaled by `factor` about the point (`px`, `py`), measured from the
 * untransformed box's top left: what is under that point stays under it.
 */
export function zoomAt(
  zoom: Zoom,
  factor: number,
  px: number,
  py: number,
): Zoom {
  const scale = Math.min(ZOOM_MAX, Math.max(1, zoom.scale * factor));
  const ratio = scale / zoom.scale;
  return {
    scale,
    x: px - (px - zoom.x) * ratio,
    y: py - (py - zoom.y) * ratio,
  };
}

/** `zoom` moved by (`dx`, `dy`) screen pixels. */
export function panBy(zoom: Zoom, dx: number, dy: number): Zoom {
  return { scale: zoom.scale, x: zoom.x + dx, y: zoom.y + dy };
}

/**
 * Where a pinch that began at `start` (two fingers `startDistance` apart,
 * their midpoint at (`sx`, `sy`)) has got to, with the fingers now
 * `distance` apart about (`mx`, `my`): zoomed about where it began, and
 * moved with the midpoint. Kept to the box.
 */
export function pinch(
  start: Zoom,
  startDistance: number,
  sx: number,
  sy: number,
  distance: number,
  mx: number,
  my: number,
  width: number,
  height: number,
): Zoom {
  const factor = startDistance > 0 ? distance / startDistance : 1;
  return clampZoom(
    panBy(zoomAt(start, factor, sx, sy), mx - sx, my - sy),
    width,
    height,
  );
}

/**
 * A double tap at (`px`, `py`): in to `DOUBLE_TAP_SCALE` about the point,
 * or back to fit if zoomed in already.
 */
export function doubleTap(
  zoom: Zoom,
  px: number,
  py: number,
  width: number,
  height: number,
): Zoom {
  if (zoom.scale > 1.01) return FIT;
  return clampZoom(zoomAt(FIT, DOUBLE_TAP_SCALE, px, py), width, height);
}

/** The CSS transform that draws `zoom`. */
export function zoomTransform(zoom: Zoom): string {
  return zoom.scale === 1 && zoom.x === 0 && zoom.y === 0
    ? ""
    : `translate(${zoom.x}px, ${zoom.y}px) scale(${zoom.scale})`;
}

/**
 * A point on screen as a point in the tab, in its CSS pixels (`size`).
 * `box` is the canvas as drawn, transform and all, as
 * `getBoundingClientRect()` gives it: so it is the one formula, zoomed or
 * not.
 */
export function toTab(
  clientX: number,
  clientY: number,
  box: Box,
  size: { width: number; height: number },
): [number, number] {
  return [
    (clientX - box.left) * size.width / box.width,
    (clientY - box.top) * size.height / box.height,
  ];
}

/**
 * The box the canvas is drawn in under `zoom`, from its untransformed box:
 * what `getBoundingClientRect()` gives for a transform from the top left.
 */
export function zoomedBox(base: Box, zoom: Zoom): Box {
  return {
    left: base.left + zoom.x,
    top: base.top + zoom.y,
    width: base.width * zoom.scale,
    height: base.height * zoom.scale,
  };
}

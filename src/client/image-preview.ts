/**
 * A thumbnail seen large. helm draws screenshots small (a message's
 * attachments, the composer's clips, the images a message names), so small
 * that what one shows can be hard to tell without opening it in a tab. Every
 * thumbnail that carries `PREVIEW` gets the same answer here, so the places
 * cannot drift apart:
 *
 * - with a pointer that hovers, resting on it for a moment shows the image
 *   large beside it, fitted to the window and clear of the pointer, until the
 *   pointer leaves it (a scroll that carries it away too) or Escape is
 *   pressed;
 * - on touch, a long press (a tap where the thumbnail does nothing else, as a
 *   clip in the composer) shows it full-screen, and a tap closes it.
 *
 * A click that already did something (a link that opens the image in a tab)
 * still does it. One set of listeners on the document answers for every
 * thumbnail, drawn now or later, so a render site only adds the attribute.
 */

/** The attribute that asks for a preview: on the `<img>` itself. */
export const PREVIEW = "data-preview";

/** How long the pointer rests on a thumbnail before it is shown large. */
const HOVER_DELAY = 250;
/** How long a press lasts before it is a long press. */
const LONG_PRESS = 450;
/** How far a press may move and still be a press, not a scroll. */
const SLOP = 10;
/** The gap kept between the preview and the thumbnail, and the window. */
const MARGIN = 12;

export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * Where the hover preview of an image of `natural` size goes, beside the
 * thumbnail at `thumb` in a window of `view` size: on whichever side of the
 * thumbnail shows it largest, so it never covers the thumbnail (and the
 * pointer on it), fitted to that side with its shape kept, and no larger than
 * the image itself. Centred on the thumbnail along that side where it can be,
 * and kept on the screen.
 */
export function placePreview(
  thumb: Box,
  natural: { width: number; height: number },
  view: { width: number; height: number },
  margin = MARGIN,
): Box {
  const right = thumb.left + thumb.width;
  const bottom = thumb.top + thumb.height;
  const tall = view.height - 2 * margin;
  const wide = view.width - 2 * margin;
  const sides = [
    { side: "right", w: view.width - right - 2 * margin, h: tall },
    { side: "left", w: thumb.left - 2 * margin, h: tall },
    { side: "below", w: wide, h: view.height - bottom - 2 * margin },
    { side: "above", w: wide, h: thumb.top - 2 * margin },
  ] as const;
  let best: (typeof sides)[number] = sides[0];
  let bestScale = -1;
  for (const side of sides) {
    const scale = Math.min(
      Math.max(side.w, 0) / natural.width,
      Math.max(side.h, 0) / natural.height,
      1,
    );
    if (scale > bestScale) [best, bestScale] = [side, scale];
  }
  const width = Math.round(natural.width * bestScale);
  const height = Math.round(natural.height * bestScale);
  const clamp = (value: number, size: number, room: number) =>
    Math.max(margin, Math.min(value, room - size - margin));
  const centreY = clamp(
    thumb.top + thumb.height / 2 - height / 2,
    height,
    view.height,
  );
  const centreX = clamp(
    thumb.left + thumb.width / 2 - width / 2,
    width,
    view.width,
  );
  switch (best.side) {
    case "right":
      return { left: right + margin, top: centreY, width, height };
    case "left":
      return { left: thumb.left - margin - width, top: centreY, width, height };
    case "below":
      return { left: centreX, top: bottom + margin, width, height };
    case "above":
      return { left: centreX, top: thumb.top - margin - height, width, height };
  }
}

/** The thumbnail an event is on, if it asks for a preview. */
function thumbOf(target: EventTarget | null): HTMLImageElement | null {
  if (!(target instanceof Element)) return null;
  const img = target.closest(`img[${PREVIEW}]`);
  return img instanceof HTMLImageElement ? img : null;
}

/** The source to show large: the attribute's, else the thumbnail's own. */
function sourceOf(img: HTMLImageElement): string {
  return img.getAttribute(PREVIEW) || img.currentSrc || img.src;
}

let installed = false;

/** Listens on the document for every thumbnail. Once is enough. */
export function installImagePreview(doc: Document = document): void {
  if (installed) return;
  installed = true;
  const view = doc.defaultView!;

  // The hover preview: never the target of the pointer, so it cannot steal
  // the hover from the thumbnail under it.
  const floating = doc.createElement("div");
  floating.className = "image-preview";
  floating.setAttribute("aria-hidden", "true");
  const floatingImg = doc.createElement("img");
  floatingImg.alt = "";
  floating.append(floatingImg);

  // The full-screen preview: a tap anywhere on it closes it.
  const sheet = doc.createElement("div");
  sheet.className = "image-preview-sheet";
  sheet.setAttribute("role", "dialog");
  sheet.setAttribute("aria-modal", "true");
  sheet.setAttribute("aria-label", "Image, large");
  sheet.tabIndex = -1;
  const sheetImg = doc.createElement("img");
  const sheetCaption = doc.createElement("div");
  sheetCaption.className = "image-preview-caption";
  sheet.append(sheetImg, sheetCaption);

  let hoverTimer: ReturnType<typeof setTimeout> | undefined;
  let hovered: HTMLImageElement | null = null;
  // The hovered image's size, once known, to place it again after a scroll.
  let natural: { width: number; height: number } | null = null;
  // Where the pointer last was, to tell a scroll that carried the thumbnail
  // away from one that only moved something else (a transcript growing).
  const pointer = { x: -1, y: -1 };

  const hideFloating = () => {
    clearTimeout(hoverTimer);
    hoverTimer = undefined;
    hovered = null;
    natural = null;
    floating.remove();
    floatingImg.removeAttribute("src");
  };

  const placeFloating = () => {
    if (!hovered?.isConnected || !natural) return;
    const box = placePreview(
      hovered.getBoundingClientRect(),
      natural,
      { width: view.innerWidth, height: view.innerHeight },
    );
    if (box.width < 2 || box.height < 2) return;
    Object.assign(floating.style, {
      left: `${box.left}px`,
      top: `${box.top}px`,
      width: `${box.width}px`,
      height: `${box.height}px`,
    });
    if (!floating.isConnected) doc.body.append(floating);
  };

  const showFloating = (thumb: HTMLImageElement) => {
    if (!thumb.isConnected || sheet.isConnected) return;
    const place = (width: number, height: number) => {
      if (hovered !== thumb) return;
      natural = { width, height };
      placeFloating();
    };
    const src = sourceOf(thumb);
    floatingImg.src = src;
    // Usually the thumbnail is the file itself, scaled down, and is loaded:
    // its size is known at once. Otherwise the preview waits for its own.
    if (src === thumb.currentSrc && thumb.complete && thumb.naturalWidth) {
      place(thumb.naturalWidth, thumb.naturalHeight);
    } else {
      floatingImg.decode().then(
        () => place(floatingImg.naturalWidth, floatingImg.naturalHeight),
        () => {},
      );
    }
  };

  // What had the keyboard before the sheet took it, to give it back.
  let before: Element | null = null;
  const openSheet = (thumb: HTMLImageElement) => {
    hideFloating();
    sheetImg.src = sourceOf(thumb);
    sheetImg.alt = thumb.alt;
    const name = thumb.alt || thumb.closest("[title]")?.getAttribute("title");
    sheetCaption.textContent = name ?? "";
    sheetCaption.hidden = !name;
    doc.body.append(sheet);
    // So that Enter or typing does not reach the box behind it.
    before = doc.activeElement;
    sheet.focus({ preventScroll: true });
  };

  const closeSheet = () => {
    if (!sheet.isConnected) return;
    sheet.remove();
    sheetImg.removeAttribute("src");
    if (before instanceof HTMLElement && before.isConnected) {
      before.focus({ preventScroll: true });
    }
    before = null;
  };
  // Only the sheet takes keys while it shows; Escape closes it.
  sheet.addEventListener("keydown", (event) => {
    if (event.key === "Escape" || event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      closeSheet();
    }
    event.stopPropagation();
  });
  sheet.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    closeSheet();
  });

  doc.addEventListener("pointerover", (event) => {
    if (event.pointerType === "touch") return;
    const thumb = thumbOf(event.target);
    if (thumb === hovered && thumb?.isConnected) return;
    // Anything else under the pointer: the thumbnail was left, even if its
    // node was replaced (a message streaming in) and so never said so.
    hideFloating();
    if (!thumb) return;
    hovered = thumb;
    hoverTimer = setTimeout(() => showFloating(thumb), HOVER_DELAY);
  });
  doc.addEventListener("pointerout", (event) => {
    if (!hovered) return;
    const to = event.relatedTarget;
    if (to instanceof Node && hovered.contains(to)) return;
    if (thumbOf(event.target) === hovered) hideFloating();
  });
  // A click on a thumbnail opens what it opened before; the preview goes.
  doc.addEventListener("pointerdown", hideFloating, true);
  doc.addEventListener("pointermove", (event) => {
    if (event.pointerType === "touch") return;
    pointer.x = event.clientX;
    pointer.y = event.clientY;
  }, { passive: true });
  // A scroll that leaves the thumbnail under the pointer keeps the preview
  // beside it; one that carries it away (a wheel) hides it.
  view.addEventListener("scroll", () => {
    if (!hovered) return;
    const under = thumbOf(doc.elementFromPoint(pointer.x, pointer.y));
    if (under === hovered) placeFloating();
    else hideFloating();
  }, { capture: true, passive: true });
  view.addEventListener("blur", hideFloating);
  view.addEventListener("resize", hideFloating);
  doc.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    if (sheet.isConnected) {
      event.preventDefault();
      event.stopPropagation();
      closeSheet();
    } else if (hovered) {
      hideFloating();
    }
  }, true);

  // Touch: a long press shows the thumbnail full-screen; the click that
  // follows is swallowed, so a thumbnail that is a link does not also open.
  let press: { thumb: HTMLImageElement; x: number; y: number } | null = null;
  let pressTimer: ReturnType<typeof setTimeout> | undefined;
  let swallowClick = false;
  const endPress = () => {
    clearTimeout(pressTimer);
    press = null;
  };
  doc.addEventListener("pointerdown", (event) => {
    if (event.pointerType !== "touch") return;
    const thumb = thumbOf(event.target);
    if (!thumb) return;
    press = { thumb, x: event.clientX, y: event.clientY };
    swallowClick = false;
    pressTimer = setTimeout(() => {
      if (!press) return;
      swallowClick = true;
      openSheet(press.thumb);
      press = null;
    }, LONG_PRESS);
  });
  doc.addEventListener("pointermove", (event) => {
    if (!press) return;
    if (Math.hypot(event.clientX - press.x, event.clientY - press.y) > SLOP) {
      endPress();
    }
  });
  doc.addEventListener("pointerup", () => {
    endPress();
    // A long press may end with no click at all; the next tap is the
    // user's own, to close the preview.
    if (swallowClick) setTimeout(() => swallowClick = false, 400);
  });
  // A press the browser took over (a drag lifting the image) ends here
  // instead of in a pointerup, and no click follows.
  doc.addEventListener("pointercancel", () => {
    endPress();
    if (swallowClick) setTimeout(() => swallowClick = false, 400);
  });
  doc.addEventListener("dragstart", (event) => {
    if ((press || swallowClick) && thumbOf(event.target)) {
      event.preventDefault();
    }
  });
  // The long press's own menu (save, copy, open) would cover the preview.
  doc.addEventListener("contextmenu", (event) => {
    if (swallowClick || (press && thumbOf(event.target))) {
      event.preventDefault();
    }
  });
  doc.addEventListener("click", (event) => {
    if (swallowClick) {
      swallowClick = false;
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    // A thumbnail that does nothing on a click, as a clip in the composer,
    // shows itself on one, with a mouse as well as a finger.
    const thumb = thumbOf(event.target);
    if (!thumb || thumb.closest("a[href], button")) return;
    event.preventDefault();
    openSheet(thumb);
  }, true);
}

/**
 * Grows a textarea to fit what is in it, so a long want or a pasted brief is
 * read whole rather than through a slot with its own scroll bar. Past `max`
 * pixels it stops growing and scrolls inside. It shrinks with its text, but
 * never below the height its `rows` give it, since height "auto" is measured
 * from those.
 *
 * Call it on input, and after setting a value in code (a template, a
 * restored draft). A box not laid out (inside a closed <details>) is left
 * alone: it has no height to measure, and is sized when it is shown.
 */
export function autosize(box: HTMLTextAreaElement, max: number): void {
  if (box.getClientRects().length === 0) return;
  // A width left by an old drag of the resize handle goes: the box is as
  // wide as its column.
  box.style.width = "";
  box.style.height = "auto";
  // The height is the border box's, and scrollHeight leaves the borders
  // out: without them the text overflows by a pixel or two, and a browser
  // that always shows scroll bars shows one for a single line.
  const borders = box.offsetHeight - box.clientHeight;
  box.style.height = `${Math.min(box.scrollHeight + borders, max)}px`;
}

/** The cap for a form's fields: about 70% of the window's height. */
export function formFieldMax(): number {
  return Math.round(globalThis.innerHeight * 0.7);
}

/** Sizes every textarea of a form to its text. */
export function autosizeAll(root: ParentNode): void {
  const max = formFieldMax();
  for (const box of root.querySelectorAll("textarea")) autosize(box, max);
}

/**
 * The cap for a composer: 240px, but with the iOS keyboard up as tall as the
 * window, since there its CSS caps it to the room above the keyboard.
 */
export function composerMax(): number {
  return document.documentElement.dataset.softKeyboard === undefined
    ? 240
    : globalThis.innerHeight;
}

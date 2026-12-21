/**
 * A tap on the message box's buttons (Send, Stop, attach, the bell) while the
 * iOS keyboard is up keeps the focus in the box. Without this the press blurs
 * the box first, and the blur takes away the layout that only holds while it
 * has the focus (styles.css, "Typing above the iOS keyboard": the box on a
 * row of its own, the buttons under it): the buttons move out from under the
 * finger between press and release, the click lands on whatever is there
 * now, and the user has to tap Send a second time. Kept focused, nothing
 * moves and the tap is a plain click; the send then lets go of the box, so
 * the keyboard goes away (src/client/dismiss-keyboard.ts). Off the soft
 * keyboard (any desktop, a phone not typing) the press is left alone.
 */
export function keepTyping(
  event: Event,
  doc: Pick<Document, "activeElement" | "documentElement"> = document,
): void {
  if (doc.documentElement.dataset.softKeyboard === undefined) return;
  const composer = event.currentTarget as Element | null;
  const box = composer?.querySelector("textarea");
  if (!box || doc.activeElement !== box) return;
  const target = event.target as Element | null;
  if (!target?.closest?.("button")) return;
  // Stops the press from moving the focus; the click still comes.
  event.preventDefault();
}

/**
 * Take over, from a step an agent handed the user (`browser_hand_over`):
 * opens the Browser view and takes the browser over in one tap. The tap is
 * the user's own, and only it asks: the wish is kept in this page's memory,
 * not in its address, so no link can take the browser over.
 */

/** How long a tap's wish waits for the Browser view to open. */
const WISH_MS = 30_000;

let wished = 0;

/** The user tapped Take over on a hand-over's card. */
export function takeOverFromCard(): void {
  wished = Date.now();
  location.hash = "#/browser";
}

/** Whether the Browser view, as it opens, is to take over; asked once. */
export function takeOverWished(): boolean {
  const fresh = wished > 0 && Date.now() - wished < WISH_MS;
  wished = 0;
  return fresh;
}

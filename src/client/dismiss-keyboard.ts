/**
 * After a send on a touch screen, the field lets go of focus, so the
 * on-screen keyboard closes and the user can see and tap the rest of the
 * page. With a keyboard and a mouse the field keeps focus, for the next
 * message.
 */

/** Something that can let go of focus: an element, or a test's stand-in. */
export interface Blurrable {
  blur(): void;
}

/** Whether this page is on a touch screen, whose keyboard is on screen. */
export const touchScreen: boolean =
  globalThis.matchMedia?.("(pointer: coarse)").matches ?? false;

/**
 * Lets go of `field`, and of whatever has focus (a Send button that took it
 * on the tap), on a touch screen only. Says whether it did. Called as a send
 * starts, not when it ends: a send that fails puts its words back in the
 * field, which the user taps again to change.
 */
export function dismissKeyboard(
  field?: Blurrable | null,
  options: { touch?: boolean; active?: Blurrable | null } = {},
): boolean {
  const touch = options.touch ?? touchScreen;
  if (!touch) return false;
  const active = "active" in options
    ? options.active
    : globalThis.document?.activeElement as Blurrable | null | undefined;
  for (const each of new Set([field, active])) {
    if (each && typeof each.blur === "function") each.blur();
  }
  return true;
}

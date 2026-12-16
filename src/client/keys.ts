/**
 * Cmd-Return (Ctrl-Return off a Mac) sends from any box a message is typed
 * in. One listener on the page does it for every box: a box in a form submits
 * the form, and a box outside one, inside an element marked `data-chord`,
 * presses the button marked `data-sends` in that element. A box in neither
 * is left alone, so the chord never presses some unrelated button. A box that sends on its own (the composer) handles
 * the key first and prevents its default, and is left alone here.
 */

/** The fields of a keydown this reads, so a test can pass a plain object. */
export interface ChordEvent {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  isComposing: boolean;
  /** Safari reports Return that ends an IME composition as 229. */
  keyCode?: number;
}

/** Whether a keydown is Cmd- or Ctrl-Return, and not the end of composing. */
export function isSendChord(event: ChordEvent): boolean {
  return event.key === "Enter" && (event.metaKey || event.ctrlKey) &&
    !event.isComposing && event.keyCode !== 229;
}

/** Fields a message is typed in: a textarea, or a text-like input. */
const TEXT_INPUTS = new Set(["text", "search", "url", "email", ""]);

/** The part of an element the chord needs, so a test can fake one. */
export interface ChordNode {
  tagName: string;
  type?: string;
  form?: { requestSubmit(): void } | null;
  closest(selector: string): {
    querySelector(
      selector: string,
    ): { click(): void; disabled?: boolean } | null;
  } | null;
}

/**
 * What the chord does from `target`: submit its form, press the enabled
 * `data-sends` button of the `data-chord` element it is in, or nothing
 * (undefined).
 */
export function chordAction(
  target: ChordNode | null,
): (() => void) | undefined {
  if (!target) return undefined;
  const tag = target.tagName.toLowerCase();
  const typed = tag === "textarea" ||
    (tag === "input" && TEXT_INPUTS.has((target.type ?? "").toLowerCase()));
  if (!typed) return undefined;
  const form = target.form;
  if (form) return () => form.requestSubmit();
  const button = target.closest("[data-chord]")?.querySelector(
    "button[data-sends]",
  );
  return button && !button.disabled ? () => button.click() : undefined;
}

/** The page's one keydown listener for the chord. */
export function sendOnChord(event: KeyboardEvent): void {
  if (event.defaultPrevented || !isSendChord(event)) return;
  const action = chordAction(event.target as unknown as ChordNode | null);
  if (!action) return;
  event.preventDefault();
  action();
}

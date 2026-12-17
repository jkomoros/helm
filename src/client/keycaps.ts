/**
 * Keycaps and tooltips drawn from the shortcuts table (`shortcuts.ts`), so
 * a hint on a button, in a menu or in a title cannot drift from the key
 * that works. No `<kbd>` is written by hand anywhere else.
 */

import { html, nothing, type TemplateResult } from "lit";
import {
  type AnyShortcutId,
  isMacPlatform,
  keyGlyph,
  SHORTCUTS,
  tipText,
} from "./shortcuts.ts";

export const MAC = isMacPlatform(navigator.platform);

/** One key as a keycap. */
export function key(name: string, chord = false): TemplateResult {
  return html`<kbd class="key">${keyGlyph(name, MAC, chord)}</kbd>`;
}

/**
 * A shortcut's keys as keycaps: a chord (⌘↵) side by side, a sequence
 * (`g` `c`) with a small gap, or with "then" between when `then` is set,
 * as help lists them.
 */
export function keycap(
  id: AnyShortcutId,
  options: { then?: boolean; class?: string } = {},
): TemplateResult | typeof nothing {
  const entry = SHORTCUTS.find((each) => each.id === id);
  if (!entry) return nothing;
  const chord = entry.keys[0] === "Mod";
  return html`
    <span class="key-seq ${chord ? "chord" : ""} ${options.class ??
      ""}"
      aria-hidden="true">${entry.keys.map((name, at) =>
        html`${
          at > 0 && options.then && !chord
            ? html`<span class="then">then</span>`
            : nothing
        }${key(name, chord)}`
      )}</span>
  `;
}

/** A control's tooltip with its key: `Archive (e)`. */
export function tip(label: string, id: AnyShortcutId): string {
  return tipText(label, id, MAC);
}

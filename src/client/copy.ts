/**
 * A copy button on every block of code. Markdown is rendered to an HTML
 * string, out of Lit's reach, so the buttons carry no listeners of their own:
 * one listener on the document answers a click on any of them, and copies the
 * text of the `<pre>` beside it.
 */

import { html, type TemplateResult } from "lit";

/** The class of a block's button, and of the box holding button and block. */
export const COPY_BUTTON = "copy-code";
export const CODE_BLOCK = "code-block";

const LABEL = "Copy";
const DONE = "Copied";
const FAILED = "Failed";

/**
 * The text a block's button copies: what the block shows, less the one
 * newline a fenced block ends with.
 */
export function copyText(shown: string): string {
  return shown.endsWith("\n") ? shown.slice(0, -1) : shown;
}

/** The button, as markup for a string of HTML helm wrote itself. */
export const COPY_BUTTON_HTML =
  `<button type="button" class="${COPY_BUTTON}" title="Copy to clipboard" aria-label="Copy to clipboard">${LABEL}</button>`;

/** Wraps each `<pre>` in a fragment with a box holding its copy button. */
export function addCopyButtons(root: DocumentFragment | Element): void {
  for (const pre of root.querySelectorAll("pre")) {
    if (pre.parentElement?.classList.contains(CODE_BLOCK)) continue;
    const box = pre.ownerDocument.createElement("div");
    box.className = CODE_BLOCK;
    box.innerHTML = COPY_BUTTON_HTML;
    pre.replaceWith(box);
    box.append(pre);
  }
}

/** A Lit template's `<pre>`, with its copy button. */
export function copyable(pre: TemplateResult): TemplateResult {
  return html`<div class="${CODE_BLOCK}"><button
    type="button"
    class="${COPY_BUTTON}"
    title="Copy to clipboard"
    aria-label="Copy to clipboard"
  >${LABEL}</button>${pre}</div>`;
}

/**
 * Puts text on the clipboard. The clipboard API needs a secure context, which
 * loopback and the tailnet's https address both are; anywhere else, the old
 * way of copying a selection still works.
 */
export async function writeClipboard(text: string): Promise<void> {
  if (globalThis.isSecureContext && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return;
    } catch {
      // Refused, as when the page is not focused: try the old way.
    }
  }
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.style.position = "fixed";
  area.style.opacity = "0";
  area.style.pointerEvents = "none";
  document.body.append(area);
  const focused = document.activeElement as HTMLElement | null;
  area.select();
  try {
    if (!document.execCommand("copy")) throw new Error("copy refused");
  } finally {
    area.remove();
    focused?.focus?.({ preventScroll: true });
  }
}

const timers = new WeakMap<Element, ReturnType<typeof setTimeout>>();

function flash(button: HTMLElement, label: string): void {
  button.textContent = label;
  button.classList.add("done");
  clearTimeout(timers.get(button));
  timers.set(
    button,
    setTimeout(() => {
      button.textContent = LABEL;
      button.classList.remove("done");
    }, 1400),
  );
}

if (typeof document !== "undefined") {
  document.addEventListener("click", (event) => {
    const button = (event.target as Element | null)?.closest?.(
      `.${COPY_BUTTON}`,
    ) as HTMLElement | null;
    if (!button) return;
    const pre = button.closest(`.${CODE_BLOCK}`)?.querySelector("pre");
    if (!pre) return;
    // Inside a <summary> or a link, a click would also toggle or follow it.
    event.preventDefault();
    event.stopPropagation();
    writeClipboard(copyText(pre.textContent ?? "")).then(
      () => flash(button, DONE),
      () => flash(button, FAILED),
    );
  });
}

/**
 * A tool call's input, with a shell command taken out to show on its own,
 * where it can be copied whole. `rest` is what is left, or undefined when
 * nothing is.
 */
export function splitCommand(
  input: unknown,
): { command: string | undefined; rest: unknown } {
  if (
    !input || typeof input !== "object" || Array.isArray(input) ||
    typeof (input as Record<string, unknown>).command !== "string"
  ) {
    return { command: undefined, rest: input };
  }
  const { command, ...rest } = input as Record<string, unknown>;
  return {
    command: command as string,
    rest: Object.keys(rest).length > 0 ? rest : undefined,
  };
}

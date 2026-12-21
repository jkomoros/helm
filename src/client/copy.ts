/**
 * A copy button on every block of code. Markdown is rendered to an HTML
 * string, out of Lit's reach, so the buttons carry no listeners of their own:
 * one listener on the document answers a click on any of them, and copies the
 * text of the `<pre>` beside it.
 */

import { html, type TemplateResult } from "lit";
import { unsafeHTML } from "lit/directives/unsafe-html.js";

/** The class of a block's button, and of the box holding button and block. */
export const COPY_BUTTON = "copy-code";
export const CODE_BLOCK = "code-block";
/** The class of a message's button, which copies the text it was given. */
export const COPY_MESSAGE = "copy-msg";
/**
 * Beside `COPY_MESSAGE`: the text goes as it is, with no rich flavour, as an
 * id does, which no editor should paste as a paragraph.
 */
export const COPY_PLAIN = "copy-plain";

const LABEL = "Copy";
const DONE = "Copied";
const FAILED = "Could not copy";

/**
 * The button's face: a clipboard, a check once copied, a cross if copying
 * failed. All three are always there and CSS shows one, so flashing a state
 * changes a class and never the button's children, which Lit may own.
 */
const svg = (kind: string, body: string) =>
  `<svg class="copy-icon ${kind}" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;
export const COPY_ICONS = svg(
  "clip",
  '<rect x="5.5" y="5.5" width="8" height="9" rx="1.6"/><path d="M10.5 3.5v-.4A1.6 1.6 0 0 0 8.9 1.5H4.1A1.6 1.6 0 0 0 2.5 3.1v6.8a1.6 1.6 0 0 0 1.6 1.6h.4"/>',
) + svg("check", '<path d="M3 8.5l3.2 3.2L13 4.8"/>') +
  svg("cross", '<path d="M4 4l8 8M12 4l-8 8"/>');

/**
 * The text a block's button copies: what the block shows, less the one
 * newline a fenced block ends with.
 */
export function copyText(shown: string): string {
  return shown.endsWith("\n") ? shown.slice(0, -1) : shown;
}

/**
 * The text a message's button copies: its markdown as written, less the
 * blank lines and spaces around it.
 */
export function messageCopyText(text: string): string {
  return text.replace(/^(?:[ \t]*\n)+/, "").trimEnd();
}

/** The button, as markup for a string of HTML helm wrote itself. */
export const COPY_BUTTON_HTML =
  `<button type="button" class="${COPY_BUTTON}" title="${LABEL}" aria-label="${LABEL}">${COPY_ICONS}</button>`;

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
    title="${LABEL}"
    aria-label="${LABEL}"
  >${unsafeHTML(COPY_ICONS)}</button>${pre}</div>`;
}

/**
 * A quiet clipboard icon that copies `text`: a message's markdown, or a
 * command. `extra` adds classes saying where it sits.
 */
export function copyButton(text: string, extra = ""): TemplateResult {
  return html`
    <button
      type="button"
      class="${COPY_MESSAGE} ${extra}"
      title="${LABEL}"
      aria-label="${LABEL}"
      .copyText="${text}"
    >${unsafeHTML(COPY_ICONS)}</button>
  `;
}

/** A quiet clipboard icon that copies an id, or other bare text, as it is. */
export function plainCopyButton(text: string, extra = ""): TemplateResult {
  return copyButton(text, `${COPY_PLAIN} ${extra}`.trim());
}

/**
 * Whether a button's copy carries a rich flavour beside the plain one: a
 * message's does, an id's does not.
 */
export function copiesRich(classes: Pick<DOMTokenList, "contains">): boolean {
  return classes.contains(COPY_MESSAGE) && !classes.contains(COPY_PLAIN);
}

/**
 * The rich flavour as it goes on the clipboard. WebKit (Safari, and helm's
 * Mac app) does not put HTML there as given: it draws it in a page of its
 * own and writes it back with every computed style inlined, and that page
 * takes the system's appearance, so in dark mode bare `<p>` comes out as
 * `<p style="color: rgb(255, 255, 255)">` and pastes into a mail client as
 * white text. A rule that the page is light makes the colour WebKit inlines
 * black, a mail client's own; Chrome writes the HTML as given, and the rule
 * styles nothing anywhere else. Exported for tests.
 */
export const LIGHT_SCHEME = "<style>:root{color-scheme:only light}</style>";
export function clipboardHtml(html: string): string {
  return LIGHT_SCHEME + html;
}

/**
 * Puts text on the clipboard, and with `html` a rich flavour beside it. The
 * clipboard API needs a secure context, which loopback and the tailnet's
 * https address both are; anywhere else, the old way of copying a selection
 * still works.
 */
export async function writeClipboard(
  text: string,
  html?: string,
): Promise<void> {
  if (globalThis.isSecureContext && navigator.clipboard) {
    try {
      if (
        html !== undefined && navigator.clipboard.write &&
        globalThis.ClipboardItem
      ) {
        await navigator.clipboard.write([
          new ClipboardItem({
            "text/plain": new Blob([text], { type: "text/plain" }),
            "text/html": new Blob([clipboardHtml(html)], {
              type: "text/html",
            }),
          }),
        ]);
        return;
      }
      if (navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
        return;
      }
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
  // The copy this fires carries both flavours, set here first.
  const both = (event: ClipboardEvent) => {
    if (html === undefined || !event.clipboardData) return;
    event.clipboardData.setData("text/plain", text);
    event.clipboardData.setData("text/html", clipboardHtml(html));
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  document.addEventListener("copy", both, true);
  area.select();
  try {
    if (!document.execCommand("copy")) throw new Error("copy refused");
  } finally {
    document.removeEventListener("copy", both, true);
    area.remove();
    focused?.focus?.({ preventScroll: true });
  }
}

const timers = new WeakMap<Element, ReturnType<typeof setTimeout>>();

function flash(button: HTMLElement, done: boolean): void {
  button.classList.remove("done", "failed");
  button.classList.add(done ? "done" : "failed");
  button.setAttribute("aria-label", done ? DONE : FAILED);
  button.title = done ? DONE : FAILED;
  clearTimeout(timers.get(button));
  timers.set(
    button,
    setTimeout(() => {
      button.classList.remove("done", "failed");
      button.setAttribute("aria-label", LABEL);
      button.title = LABEL;
    }, 1200),
  );
}

/**
 * Draws a message's markdown as bare HTML, for the rich flavour a message's
 * button puts beside its markdown. Set by markdown.ts, which copy.ts cannot
 * import without a cycle.
 */
let messageHtml: ((text: string) => string) | undefined;
export function setMessageHtml(draw: (text: string) => string): void {
  messageHtml = draw;
}

/**
 * A message's markdown drawn as bare HTML, for the rich flavour beside it;
 * undefined if drawing it fails, so that the markdown alone still copies.
 */
export function richFor(text: string): string | undefined {
  if (!messageHtml) return undefined;
  try {
    return messageHtml(text);
  } catch {
    return undefined;
  }
}

/** What a button copies: its block's text, or the text it was given. */
function textFor(button: HTMLElement): string | undefined {
  if (button.classList.contains(COPY_MESSAGE)) {
    const text = (button as HTMLElement & { copyText?: string }).copyText;
    return text === undefined ? undefined : messageCopyText(text);
  }
  const pre = button.closest(`.${CODE_BLOCK}`)?.querySelector("pre");
  return pre ? copyText(pre.textContent ?? "") : undefined;
}

if (typeof document !== "undefined") {
  document.addEventListener("click", (event) => {
    const button = (event.target as Element | null)?.closest?.(
      `.${COPY_BUTTON}, .${COPY_MESSAGE}`,
    ) as HTMLElement | null;
    if (!button) return;
    const text = textFor(button);
    if (text === undefined) return;
    // Inside a <summary> or a link, a click would also toggle or follow it.
    event.preventDefault();
    event.stopPropagation();
    // A message goes as its markdown, with the same drawn as bare HTML
    // beside it for an editor that pastes formatting (see clean-copy.ts).
    const rich = copiesRich(button.classList) ? richFor(text) : undefined;
    writeClipboard(text, rich).then(
      () => flash(button, true),
      () => flash(button, false),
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

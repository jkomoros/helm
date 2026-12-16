/**
 * A small ⓘ button with a bubble of more words. The bubble shows while the
 * pointer is over it where there is a pointer that hovers, and a press (or a
 * tap, or Enter) pins it open until a press outside, Escape or another press.
 * A plain `title` would not do: touch screens never show one.
 *
 * The bubble is placed against the nearest positioned ancestor, under it and
 * as wide as it, so give the box it explains `position: relative`. Set
 * `content` to what it says, and `label` to the button's accessible name.
 */

import { html, LitElement, nothing, type TemplateResult } from "lit";

let ids = 0;

export class InfoBubble extends LitElement {
  #content: TemplateResult | string | typeof nothing = nothing;
  label = "More about this";
  #open = false;
  #id = `info-bubble-${++ids}`;

  get content(): TemplateResult | string | typeof nothing {
    return this.#content;
  }

  /** Set anew on each render of the owner, so it shows what is current. */
  set content(value: TemplateResult | string | typeof nothing) {
    this.#content = value;
    this.requestUpdate();
  }

  protected override createRenderRoot() {
    return this;
  }

  override connectedCallback(): void {
    super.connectedCallback();
    document.addEventListener("pointerdown", this.#onOutside, true);
    document.addEventListener("keydown", this.#onKey);
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    document.removeEventListener("pointerdown", this.#onOutside, true);
    document.removeEventListener("keydown", this.#onKey);
  }

  #set(open: boolean): void {
    if (open === this.#open) return;
    this.#open = open;
    this.toggleAttribute("open", open);
    this.requestUpdate();
  }

  #onOutside = (event: PointerEvent): void => {
    if (this.#open && !event.composedPath().includes(this)) this.#set(false);
  };

  #onKey = (event: KeyboardEvent): void => {
    if (this.#open && event.key === "Escape") {
      // Taken: the page's own Escape leaves the rest open.
      event.preventDefault();
      this.#set(false);
    }
  };

  protected override render(): TemplateResult {
    return html`
      <button
        type="button"
        class="info-button"
        aria-label="${this.label}"
        aria-expanded="${this.#open}"
        aria-controls="${this.#id}"
        @click="${(event: Event) => {
          event.stopPropagation();
          this.#set(!this.#open);
        }}"
      >i</button>
      <div class="info-bubble" id="${this.#id}" role="note">${this
        .#content}</div>
    `;
  }
}

customElements.define("helm-info", InfoBubble);

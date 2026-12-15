/**
 * The scrolling transcript of one scope of one session. It renders a window
 * of the newest items and grows the window as the reader scrolls back, so a
 * session of thousands of events costs what its last screenfuls cost.
 */

import { html, LitElement, nothing, type TemplateResult } from "lit";
import { guard } from "lit/directives/guard.js";
import { repeat } from "lit/directives/repeat.js";
import { unsafeHTML } from "lit/directives/unsafe-html.js";
import { renderMarkdown } from "./markdown.ts";
import {
  type DraftBlock,
  isSubagentTool,
  type Item,
  toolSummary,
  type Transcript,
} from "./model.ts";

/** Items rendered at first, and added per step back. */
const WINDOW = 120;
/** Pixels from the bottom within which new output keeps the view pinned. */
const STICK_DISTANCE = 120;
const OUTPUT_LIMIT = 20_000;

function clip(text: string): string {
  return text.length > OUTPUT_LIMIT
    ? `${text.slice(0, OUTPUT_LIMIT)}\n… ${
      text.length - OUTPUT_LIMIT
    } more characters`
    : text;
}

/** Where a reader was, in terms that survive a reload of the page. */
export interface ReadingPlace {
  /** The first item in view, and how far its top was from the view's. */
  key: string;
  offset: number;
  /** Items unfolded. */
  open: string[];
  /** Reading the newest output, so the view follows it. */
  stuck: boolean;
}

export class TranscriptView extends LitElement {
  transcript: Transcript | null = null;
  scope = "";
  /** Shown under the last item while the session is working. */
  working = false;
  /**
   * Sub-agent calls still running, by the session's own account. A call
   * that started one in the background has its result at once, so the call
   * alone cannot say.
   */
  runningCalls: ReadonlySet<string> = new Set();
  #limit = WINDOW;
  #stuck = true;
  #open = new Set<string>();
  #frame = 0;
  #observer: IntersectionObserver | null = null;
  #restoreFromBottom: number | null = null;
  #restorePlace: ReadingPlace | null = null;

  protected override createRenderRoot() {
    return this;
  }

  override connectedCallback(): void {
    super.connectedCallback();
    this.addEventListener("scroll", this.#onScroll, { passive: true });
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.removeEventListener("scroll", this.#onScroll);
    this.#observer?.disconnect();
    this.#observer = null;
    cancelAnimationFrame(this.#frame);
  }

  #onScroll = () => {
    this.#stuck =
      this.scrollHeight - this.scrollTop - this.clientHeight < STICK_DISTANCE;
  };

  /** Shows a different transcript or scope from its end. */
  show(transcript: Transcript | null, scope: string): void {
    this.transcript = transcript;
    this.scope = scope;
    this.#limit = WINDOW;
    this.#stuck = true;
    this.#open.clear();
    this.requestUpdate();
  }

  place(): ReadingPlace {
    const top = this.getBoundingClientRect().top;
    const first = [...this.querySelectorAll<HTMLElement>("[data-key]")]
      .find((item) => item.getBoundingClientRect().bottom > top);
    return {
      key: first?.dataset.key ?? "",
      offset: first ? first.getBoundingClientRect().top - top : 0,
      open: [...this.#open],
      stuck: this.#stuck,
    };
  }

  /** Goes back to a place, if the transcript still holds it. */
  restore(place: ReadingPlace): void {
    this.#open = new Set(place.open);
    const items = this.transcript?.items(this.scope) ?? [];
    const index = items.findIndex((item) => item.key === place.key);
    if (!place.stuck && index >= 0) {
      this.#stuck = false;
      this.#limit = Math.max(WINDOW, items.length - index + 20);
      this.#restorePlace = place;
    }
    this.requestUpdate();
  }

  /** Redraws on the next frame; many calls in one frame draw once. */
  refresh(): void {
    if (this.#frame) return;
    this.#frame = requestAnimationFrame(() => {
      this.#frame = 0;
      this.requestUpdate();
    });
  }

  /** Older events arrived: keep the reader's place and show them. */
  olderArrived(): void {
    this.#growWindow();
  }

  scrollToEnd(): void {
    this.#stuck = true;
    this.scrollTop = this.scrollHeight;
  }

  #growWindow(): void {
    this.#restoreFromBottom = this.scrollHeight - this.scrollTop;
    this.#limit += WINDOW;
    this.requestUpdate();
  }

  #earlier = () => {
    const transcript = this.transcript;
    if (!transcript) return;
    if (this.#limit < transcript.items(this.scope).length) {
      this.#growWindow();
    } else if (transcript.hasMoreBefore) {
      this.dispatchEvent(new CustomEvent("need-older", { bubbles: true }));
    }
  };

  protected override updated(): void {
    const place = this.#restorePlace;
    if (place) {
      this.#restorePlace = null;
      const item = this.querySelector(`[data-key="${CSS.escape(place.key)}"]`);
      if (item) {
        this.scrollTop += item.getBoundingClientRect().top -
          this.getBoundingClientRect().top - place.offset;
      }
    } else if (this.#restoreFromBottom !== null) {
      this.scrollTop = this.scrollHeight - this.#restoreFromBottom;
      this.#restoreFromBottom = null;
    } else if (this.#stuck) {
      this.scrollTop = this.scrollHeight;
    }
    const sentinel = this.querySelector(".earlier");
    this.#observer?.disconnect();
    if (sentinel) {
      this.#observer ??= new IntersectionObserver((entries) => {
        if (entries.some((entry) => entry.isIntersecting)) this.#earlier();
      }, { root: this, rootMargin: "400px 0px 0px 0px" });
      this.#observer.observe(sentinel);
    }
  }

  #toggle(key: string, event: Event): void {
    const open = (event.currentTarget as HTMLDetailsElement).open;
    if (open === this.#open.has(key)) return;
    if (open) this.#open.add(key);
    else this.#open.delete(key);
    this.requestUpdate();
  }

  #item(item: Item): TemplateResult {
    switch (item.type) {
      case "user":
        return html`
          <div class="item user" data-key="${item.key}">
            <div class="bubble">${item.text}</div>
          </div>
        `;
      case "text":
        return html`
          <div class="item md" data-key="${item.key}">${unsafeHTML(
            renderMarkdown(item.text),
          )}</div>
        `;
      case "note":
        return html`
          <div class="item note ${item.tone}"
            data-key="${item.key}">${item
              .text}${item.link
              ? html`
                <a href="${item.link.href}">${item.link.label}</a>
              `
              : nothing}</div>
        `;
      case "thinking": {
        const open = this.#open.has(item.key);
        return html`
          <details
            class="item fold thinking"
            data-key="${item.key}"
            .open="${open}"
            @toggle="${(event: Event) => this.#toggle(item.key, event)}"
          >
            <summary><span class="tool-name">Thinking</span></summary>
            ${open
              ? html`<div class="fold-body pre">${item.text}</div>`
              : nothing}
          </details>
        `;
      }
      case "tool": {
        const open = this.#open.has(item.key);
        const state = item.result
          ? item.result.isError ? "failed" : "done"
          // A call with no result in a session that is not working was cut
          // off: by an interruption, or by its process ending.
          : this.working || this.scope !== ""
          ? "running"
          : "stopped";
        const subagent = isSubagentTool(item.name) || item.childCount > 0;
        const agentRunning = state === "running" ||
          this.runningCalls.has(item.id);
        return html`
          <details
            class="item fold tool ${state}"
            data-key="${item.key}"
            .open="${open}"
            @toggle="${(event: Event) => this.#toggle(item.key, event)}"
          >
            <summary>
              <span class="tool-state" title="${state}"></span>
              <span class="tool-name">${item.name}</span>
              <span class="tool-summary">${toolSummary(
                item.name,
                item.input,
              )}</span>
            </summary>
            ${open
              ? html`
                <div class="fold-body">
                  <div class="label">Input</div>
                  <pre>${JSON.stringify(item.input, null, 2)}</pre>
                  ${item.result
                    ? html`
                      <div class="label">
                        ${item.result.isError ? "Error" : "Output"}
                      </div>
                      <pre>${clip(item.result.text) || "(empty)"}</pre>
                    `
                    : html`<div class="label">${
                      state === "running" ? "Running…" : "No result"
                    }</div>`}
                </div>
              `
              : nothing}
          </details>
          ${subagent
            ? html`
              <button
                class="item chip"
                @click="${() =>
                  this.dispatchEvent(
                    new CustomEvent("open-subagent", {
                      bubbles: true,
                      detail: {
                        id: item.id,
                        title: toolSummary(item.name, item.input),
                      },
                    }),
                  )}"
              >
                Sub-agent · ${item.childCount}
                ${item.childCount === 1 ? "message" : "messages"}
                ${agentRunning ? " · running" : ""} · view
              </button>
            `
            : nothing}
        `;
      }
    }
  }

  #draft(block: DraftBlock): TemplateResult {
    if (block.type === "text") {
      return html`
        <div class="item md draft">
          ${unsafeHTML(renderMarkdown(block.text, false))}
        </div>
      `;
    }
    return html`
      <div class="item fold-line">
        <span class="tool-state running"></span>
        <span class="tool-name">
          ${block.type === "thinking" ? "Thinking" : block.name || "Tool"}
        </span>
        <span class="tool-summary">…</span>
      </div>
    `;
  }

  protected override render() {
    const transcript = this.transcript;
    if (!transcript) return nothing;
    const items = transcript.items(this.scope);
    // Pinned to the end, the window does not need to stay grown.
    if (this.#stuck && this.#restoreFromBottom === null) this.#limit = WINDOW;
    const shown = items.length > this.#limit
      ? items.slice(-this.#limit)
      : items;
    const more = items.length > shown.length || transcript.hasMoreBefore;
    const draft = transcript.draft(this.scope);
    return html`
      ${more && this.scope === "" || items.length > shown.length
        ? html`
          <button class="earlier" @click="${this.#earlier}">
            Show earlier
          </button>
        `
        : nothing}
      ${repeat(
        shown,
        (item) => item.key,
        (item) =>
          guard(
            [
              item,
              this.#open.has(item.key),
              this.working,
              item.type === "tool" && this.runningCalls.has(item.id),
            ],
            () => this.#item(item),
          ),
      )}
      ${draft.map((block) => this.#draft(block))}
      ${this.working && draft.length === 0
        ? html`<div class="item working-line"><span></span><span></span><span></span></div>`
        : nothing}
    `;
  }
}

customElements.define("helm-transcript", TranscriptView);

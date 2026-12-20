/**
 * The scrolling transcript of one scope of one session. It renders a window
 * of the newest items and grows the window as the reader scrolls back, so a
 * session of thousands of events costs what its last screenfuls cost.
 */

import { proposalTerms, proposalWhere } from "../host/proposal.ts";
import { html, LitElement, nothing, type TemplateResult } from "lit";
import { guard } from "lit/directives/guard.js";
import { repeat } from "lit/directives/repeat.js";
import { unsafeHTML } from "lit/directives/unsafe-html.js";
import { renderMarkdown } from "./markdown.ts";

/** Labels the menu offers; any other can be typed. */
const MARK_CHOICES = ["pitch", "plan", "report"] as const;
/** The menu's choice that keeps a message, not a label. */
const KEEP = "\u0000keep";

/**
 * A small "⋯" menu to mark a message with a label: one the page knows, or
 * one typed.
 */
function markMenu(
  choose: (label: string) => void,
  labels: readonly string[] = MARK_CHOICES,
  /** In a notes session: keeps the whole message on Keepers. */
  keep?: () => void,
): TemplateResult {
  return html`
    <select
      class="mark-menu"
      title="Mark this message as…"
      aria-label="Mark this message as"
      @click="${(event: Event) => event.stopPropagation()}"
      @change="${(event: Event) => {
        const select = event.currentTarget as HTMLSelectElement;
        let label = select.value;
        select.value = "";
        if (label === KEEP) return keep?.();
        if (label === "other") label = prompt("Mark it as:")?.trim() ?? "";
        if (label) choose(label);
      }}"
    >
      <option value="" selected>⋯</option>
      ${keep ? html`<option value="${KEEP}">keep</option>` : nothing}
      ${labels.map((label) =>
        html`<option value="${label}">mark as ${label}</option>`
      )}
      <option value="other">mark as…</option>
    </select>
  `;
}
import { copyable, copyButton, splitCommand } from "./copy.ts";
import {
  busGist,
  type DraftBlock,
  isSubagentTool,
  type Item,
  toolSummary,
  type Transcript,
} from "../shared/model.ts";
import { sentFilesView } from "./sent-files.ts";
import { quoteRange } from "./overview-view.ts";

/**
 * Where a quote the user sent lies in the chat: in the message it was
 * selected in, or, for one helm placed by a mark of a turn's end, the
 * nearest few messages before it. Null when it is not on the page.
 */
function quotedAt(
  root: Element,
  seq: number,
  quote: string,
): { element: HTMLElement; range: Range } | null {
  const candidates = [
    ...root.querySelectorAll<HTMLElement>("[data-quote-seq]"),
  ].filter((element) => Number(element.dataset.quoteSeq) <= seq)
    .sort((a, b) => Number(b.dataset.quoteSeq) - Number(a.dataset.quoteSeq))
    .slice(0, 4);
  for (const element of candidates) {
    const range = quoteRange(element, quote);
    if (range) return { element, range };
  }
  return null;
}

/** Items rendered at first, and added per step back. */
const WINDOW = 120;
/** Pixels from the bottom within which new output keeps the view pinned. */
const STICK_DISTANCE = 120;
const OUTPUT_LIMIT = 20_000;

/**
 * The user's words helm carried, whole, with the lines the sender pointed
 * to set apart from the rest of the same message.
 */
function relayLines(
  relay: { text: string; chosen: { from: number; to: number } | null },
) {
  const { chosen } = relay;
  if (!chosen) return relay.text;
  return relay.text.split("\n").map((line, at) =>
    html`
      <div
        class="${at + 1 >= chosen.from && at + 1 <= chosen.to
          ? "bus-chosen"
          : "bus-unchosen"}"
      >${line || " "}</div>
    `
  );
}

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
  /** A notes session: the agent's messages offer Keep. */
  notes = false;
  /**
   * Sub-agent calls still running, by the session's own account. A call
   * that started one in the background has its result at once, so the call
   * alone cannot say.
   */
  runningCalls: ReadonlySet<string> = new Set();
  /**
   * Drawn under the last item of the session's own scope while it is not
   * working: the page's offer to archive it, right under its closing words.
   */
  tail: unknown = nothing;
  /** What `tail` was drawn for, so the page redraws it only on a change. */
  tailKey = "";
  #limit = WINDOW;
  #stuck = true;
  #open = new Set<string>();
  #frame = 0;
  #observer: IntersectionObserver | null = null;
  #restoreFromBottom: number | null = null;
  #restorePlace: ReadingPlace | null = null;
  /** What the quotes were last lit up against: redone when it changes. */
  #paintedFor: unknown[] = [];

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

  /**
   * The menu that marks a message (the pitch, the plan, what done means),
   * on the session's own messages only: a sub-agent's are not the session's.
   * The agent marks its own pitches; this is the user's quiet override, a
   * "⋯" shown on hover, and faintly on touch.
   */
  #markMenu(seq: number, labels?: readonly string[], keep?: string) {
    if (this.scope !== "") return nothing;
    return markMenu(
      (label) =>
        this.dispatchEvent(
          new CustomEvent("mark-message", {
            bubbles: true,
            detail: { seq, label },
          }),
        ),
      labels,
      keep !== undefined && this.notes
        ? () =>
          this.dispatchEvent(
            new CustomEvent("keep-message", {
              bubbles: true,
              detail: { seq, text: keep },
            }),
          )
        : undefined,
    );
  }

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

  /** Scrolls to where a quote the user sent was said, and flashes it. */
  #goToQuote(seq: number, quote: string): void {
    const found = quotedAt(this, seq, quote);
    if (!found) return;
    this.#stuck = false;
    found.element.scrollIntoView({ block: "center", behavior: "smooth" });
    found.element.classList.remove("quote-flash");
    // Read layout so the animation starts again on a second click.
    void found.element.offsetWidth;
    found.element.classList.add("quote-flash");
  }

  /**
   * Lights up, in the messages they came from, the words the user quoted
   * in what they sent: the CSS Custom Highlight API, where the browser has
   * it. Only the session's own chat: one registry serves the page.
   */
  #paintQuotes(): void {
    const registry = (globalThis.CSS as unknown as {
      highlights?: Map<string, unknown>;
    })?.highlights;
    const Highlight = (globalThis as unknown as {
      Highlight?: new (...ranges: Range[]) => unknown;
    }).Highlight;
    if (!registry || !Highlight || this.scope !== "" || !this.transcript) {
      return;
    }
    const items = this.transcript.items(this.scope);
    // Streaming text changes no message a quote is in: only a new or
    // changed item, or more of them drawn, needs the ranges again.
    const now = [items, items.length, this.#limit, this.#open.size];
    if (now.every((each, index) => each === this.#paintedFor[index])) return;
    this.#paintedFor = now;
    const ranges: Range[] = [];
    for (const item of items) {
      if (item.type !== "user" || !item.comments) continue;
      for (const comment of item.comments) {
        if (comment.seq === undefined) continue;
        const found = quotedAt(this, comment.seq, comment.quote);
        if (found) ranges.push(found.range);
      }
    }
    if (ranges.length === 0) registry.delete("helm-quoted");
    else registry.set("helm-quoted", new Highlight(...ranges));
  }

  protected override updated(): void {
    this.#paintQuotes();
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

  /** A bus message unfolded: how it came, the user's words, the text. */
  #busOpen(item: Extract<Item, { type: "bus" }>, how: string): TemplateResult {
    return html`
      ${how ? html`<div class="bus-head">${how}</div>` : nothing}
      ${item.relay
        ? html`
          <div
            class="bus-relay"
            title="helm copied these words from its own record of what you typed. The agent chose them and could not change them."
          >
            <div class="bus-head">
              <span class="bus-mark verified">your words</span>
              What you
              (${item.relay.saidBy}) typed to
              <a href="#/s/${item.relay.saidTo}">${item.relay
                .saidToTitle || item.relay.saidTo}</a>
              · ${item.relay.saidAt.slice(0, 16).replace("T", " ")} ·
              passed on by ${item.relay.via.join(", then ")}
            </div>
            <div class="bus-body">${relayLines(item.relay)}</div>
          </div>
          <div class="bus-head">The agent's own words:</div>
        `
        : nothing}
      <div class="bus-body" data-quote-seq="${item.seq}"
        data-quote-who="${item.direction === "in"
          ? item.peerTitle || item.peer
          : this.scope
          ? "sub-agent"
          : "agent"}">${item.text}</div>
    `;
  }

  #item(item: Item): TemplateResult {
    switch (item.type) {
      case "user":
        return html`
          <div class="item user" data-key="${item.key}">
            ${item.by?.startsWith("session:") || item.by === "helm"
              ? nothing
              : this.#markMenu(item.seq, ["done-when", ...MARK_CHOICES])}
            ${item.text ? copyButton(item.text, "msg-side") : nothing}
            <div class="bubble">${item.files
              ? sentFilesView(item.files)
              : nothing}${item.comments
              ? html`<ul class="sent-comments">${
                item.comments.map((comment, index) =>
                  html`<li><span class="sent-number">[${
                    index + 1
                  }]</span><q class="agent-quote ${
                    comment.seq === undefined ? "" : "jumps"
                  }" title="${quotedWho(comment.by)}${
                    comment
                        .seq === undefined
                      ? ""
                      : " · click to see it where it was said"
                  }"
                    tabindex="${comment.seq === undefined ? "-1" : "0"}"
                    @click="${() =>
                    comment.seq !== undefined &&
                    this.#goToQuote(comment.seq, comment.quote)}"
                    @keydown="${(event: KeyboardEvent) => {
                    if (event.key !== "Enter" || comment.seq === undefined) {
                      return;
                    }
                    this.#goToQuote(comment.seq, comment.quote);
                  }}"
                  >${comment.quote}</q>${
                    comment.text ? html`<div>${comment.text}</div>` : nothing
                  }</li>`
                )
              }</ul>`
              : nothing}${item.text
              ? html`
                <span
                  data-quote-seq="${item.seq}"
                  data-quote-who="${item.by?.startsWith("session:")
                    ? "another session"
                    : item.by === "helm"
                    ? "helm"
                    : "you"}"
                >${item.text}</span>
              `
              : nothing}</div>
          </div>
        `;
      case "bus": {
        const incoming = item.direction === "in";
        // A word for what it was, then the session at the other end.
        const [arrow, what] = item.message === "spawn"
          ? incoming ? ["↓", "brief from"] : ["↓", "started"]
          : item.message === "report"
          ? incoming ? ["↑", "report from"] : ["↑", "report to"]
          : incoming
          ? ["←", "from"]
          : ["→", "to"];
        const how = item.delivery === "wait"
          ? "Taken by its wait."
          : item.delivery === "logged"
          ? "Not delivered: this session is archived."
          : item.withheld
          ? "Not given to this agent."
          : "";
        const open = this.#open.has(item.key);
        return html`
          <details
            class="item bus ${item.direction}"
            data-key="${item.key}"
            .open="${open}"
            @toggle="${(event: Event) => this.#toggle(item.key, event)}"
          >
            <summary
              title="Sent by an agent over the helm bus, not by you.${how
                ? ` ${how}`
                : ""} ${open ? "Click to fold." : "Click to read it all."}"
            >
              <span class="bus-mark">bus</span>
              <span class="bus-who"><span class="bus-arrow">${arrow}</span>
                ${what} <a href="#/s/${item.peer}">${item.peerTitle ||
                  item.peer}</a></span>
              ${item.relay
                ? html`<span class="bus-mark verified">your words</span>`
                : nothing}
              <span class="bus-gist">${busGist(item.text)}</span>
            </summary>
            ${open ? this.#busOpen(item, how) : nothing}
          </details>
        `;
      }
      case "helm": {
        const open = this.#open.has(item.key);
        return html`
          <details
            class="item bus helm"
            data-key="${item.key}"
            .open="${open}"
            @toggle="${(event: Event) => this.#toggle(item.key, event)}"
          >
            <summary title="${item.external
              ? `Sent by a program outside helm through its API, with the token ${
                item.external.name || item.external.token
              }: not by you`
              : "Written by helm itself, not by you"}">
              <span class="bus-mark">${item.external ? "api" : "helm"}</span>
              <span class="bus-who">${item.external
                ? `${item.external.name || item.external.token} told the agent`
                : "told the agent"}</span>
              <span class="bus-gist">${busGist(item.text)}</span>
            </summary>
            ${open
              ? html`
                <div class="bus-body" data-quote-seq="${item.seq}"
                  data-quote-who="${item.external
                    ? "an outside program"
                    : "helm"}">${item.text}</div>
              `
              : nothing}
          </details>
        `;
      }
      case "bus-parked": {
        return html`
          <div class="item bus parked" data-key="${item.key}">
            <div class="bus-head">
              <span class="bus-mark">bus</span>
              Sub-agents paused
            </div>
            <div class="bus-body">
              This session and the ones it started have used the
              ${item.allowance} turns they may start among themselves
              without you. Messages between them are held.
              ${item.open
                ? html`
                  <div>
                    <button
                      @click="${() =>
                        this.dispatchEvent(
                          new CustomEvent("refill-bus", { bubbles: true }),
                        )}"
                    >
                      Let them go on
                    </button>
                  </div>
                `
                : nothing}
            </div>
          </div>
        `;
      }
      case "bus-vet": {
        const answer = (allow: boolean) => () =>
          this.dispatchEvent(
            new CustomEvent("vet-bus", {
              bubbles: true,
              detail: { messageId: item.messageId, allow },
            }),
          );
        return html`
          <div class="item bus parked" data-key="${item.key}">
            <div class="bus-head">
              <span class="bus-mark">bus</span>
              ${item.open ? "Held for your yes" : "Was held for your yes"}
            </div>
            <div class="bus-body bus-ask">
              ${item.proposed
                ? html`
                  <a href="#/s/${item.from}">${item.fromTitle ||
                    item.from}</a>
                  proposes this session, ${proposalWhere(
                    item.proposal,
                    item.proposed,
                  )}. Its brief is above. ${proposalTerms(item.proposal)}${item
                      .paused
                    ? html`
                      It would run on ${item.paused}, an account you
                                          paused.
                    `
                    : nothing}
                `
                : item.paused
                ? html`
                  <a href="#/s/${item.from}">${item.fromTitle ||
                    item.from}</a>
                  asked for this session on ${item.paused}, an account you
                  paused. It starts only if you say so; if not, it is
                  archived and its parent is told.
                `
                : html`
                  The message above is from
                  <a href="#/s/${item.from}">${item.fromTitle ||
                    item.from}</a>, a session that is neither this one's
                  parent nor its child, and that may do less unasked
                  (${item.sender}) than this one (${item.receiver}). This
                  agent is given it only if you say so.
                `}
              ${item.open
                ? html`
                  <div>
                    <button @click="${answer(true)}">${item.paused ||
                        item.proposed
                      ? "Start it"
                      : "Pass it on"}</button>
                    <button @click="${answer(false)}">${item.paused ||
                        item.proposed
                      ? "Don't start"
                      : "Discard"}</button>
                  </div>
                `
                : nothing}
            </div>
          </div>
        `;
      }
      case "text":
        return html`
          <div class="item md markable"
            data-quote-seq="${item.seq}"
            data-quote-who="${this.scope ? "sub-agent" : "agent"}"
            data-key="${item.key}">${this
              .#markMenu(item.seq, undefined, item.text)}${copyButton(
                item.text,
                "msg-corner",
              )}${unsafeHTML(
                renderMarkdown(
                  item.text,
                  true,
                  this.transcript?.sessionId || undefined,
                ),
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
        const split = open
          ? splitCommand(item.input)
          : { rest: undefined, command: undefined };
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
                  ${split.command !== undefined
                    ? html`
                      <div class="label">Command</div>
                      ${copyable(html`<pre>${split.command}</pre>`)}
                    `
                    : nothing}
                  ${split.rest !== undefined
                    ? html`
                      <div class="label">Input</div>
                      ${copyable(
                        html`<pre>${JSON.stringify(split.rest, null, 2)}</pre>`,
                      )}
                    `
                    : nothing}
                  ${item.result
                    ? html`
                      <div class="label">
                        ${item.result.isError ? "Error" : "Output"}
                      </div>
                      ${copyable(
                        html`<pre>${clip(item.result.text) || "(empty)"}</pre>`,
                      )}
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
                class="pill item chip"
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
          <button class="small earlier" @click="${this.#earlier}">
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
      ${this.scope === "" && !this.working && draft.length === 0
        ? this.tail
        : nothing}
    `;
  }
}

customElements.define("helm-transcript", TranscriptView);

/** Who said a quoted passage, as the transcript's tooltip says it. */
function quotedWho(by: string | undefined): string {
  switch (by) {
    case "user":
      return "Your own earlier words";
    case "subagent":
      return "A sub-agent's words";
    case "peer":
      return "Another session's words";
    case "tool":
      return "A tool's output";
    case "helm":
      return "helm's words";
    case "external":
      return "Words an outside program sent through helm's API";
    case undefined:
    case "agent":
      return "The agent's words";
    default:
      return "Words from this session";
  }
}

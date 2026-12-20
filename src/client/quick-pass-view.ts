/**
 * Quick pass on the page (quick-pass.ts, docs/quick-pass.md): the dialog it
 * starts from, the strip that counts down under the sidebar's header, and
 * the "Time's up" card over a dimmed page.
 */

import { html, LitElement, nothing, type TemplateResult } from "lit";
import {
  QUICK_PASS_MINUTES,
  type QuickPass,
  type QuickPassOptions,
  remaining,
  tally,
  tallyLine,
  timeUp,
} from "./quick-pass.ts";
import { icon } from "./icons.ts";

export interface QuickPassSheetActions {
  close(): void;
  start(options: QuickPassOptions): void;
}

/** The dialog a pass starts from. */
export function quickPassSheet(
  needing: number,
  actions: QuickPassSheetActions,
): TemplateResult {
  return html`
    <div class="overlay feedback-overlay" @click="${(event: Event) => {
      if (event.target === event.currentTarget) actions.close();
    }}">
      <form class="feedback quick-pass-sheet" role="dialog"
        aria-label="Quick pass"
        @submit="${(event: Event) => {
          event.preventDefault();
          const form = event.currentTarget as HTMLFormElement;
          const field = (name: string) =>
            form.elements.namedItem(name) as HTMLInputElement | null;
          const picked = form.querySelector<HTMLInputElement>(
            'input[name="minutes"]:checked',
          )?.value;
          const minutes = picked === "custom"
            ? Number(field("custom")?.value)
            : Number(picked);
          actions.start({
            minutes,
            oneAnswer: field("one-answer")?.checked ?? true,
            freeze: field("freeze")?.checked ?? true,
          });
        }}">
        <h1>Quick pass</h1>
        <p>A few minutes on Needs you${needing > 0
          ? html`: ${needing} waiting now`
          : nothing}. When time is up, helm says so.</p>
        <fieldset class="quick-pass-minutes">
          <legend>How long</legend>
          ${QUICK_PASS_MINUTES.map((minutes, at) =>
            html`
              <label class="chip-choice">
                <input type="radio" name="minutes" value="${minutes}"
                  ?checked="${at === 0}">
                ${minutes} min
              </label>
            `
          )}
          <label class="chip-choice">
            <input type="radio" name="minutes" value="custom">
            <input type="number" name="custom" min="1" max="240" step="1"
              placeholder="Other" aria-label="Other, in minutes"
              @focus="${(event: Event) => {
                const radio = (event.currentTarget as HTMLElement)
                  .previousElementSibling as HTMLInputElement;
                radio.checked = true;
              }}"> min
          </label>
        </fieldset>
        <label class="quick-pass-toggle">
          <input type="checkbox" name="one-answer" checked>
          <span><strong>One answer each.</strong> Once you answer a session,
            it is done until the pass ends.</span>
        </label>
        <label class="quick-pass-toggle">
          <input type="checkbox" name="freeze" checked>
          <span><strong>Freeze Needs you.</strong> Only what waits now shows;
            anything new waits, quietly, for after the pass.</span>
        </label>
        <div class="quiet-actions">
          <button type="button" class="plain" @click="${actions.close}">
            Cancel</button>
          <button class="primary">Start</button>
        </div>
      </form>
    </div>
  `;
}

export interface QuickPassStripState {
  pass: QuickPass | null;
  /** Ends the pass, once confirmed. */
  end(): void;
  /** Time ran out: the page shows its card. */
  expired(): void;
}

/**
 * The countdown under the sidebar's header, as an element of its own so it
 * can tick each second without the page rendering again. Hidden with no
 * pass.
 */
export class QuickPassStrip extends LitElement {
  #state: QuickPassStripState = {
    pass: null,
    end: () => {},
    expired: () => {},
  };
  #confirming = false;
  #timer: ReturnType<typeof setInterval> | undefined;
  #told = false;

  set state(value: QuickPassStripState) {
    if (value.pass?.endsAt !== this.#state.pass?.endsAt) this.#told = false;
    if (!value.pass) this.#confirming = false;
    this.#state = value;
    this.requestUpdate();
  }

  protected override createRenderRoot() {
    return this;
  }

  /** Asks "End the pass?" here, as the End button does. */
  askEnd(): void {
    this.#confirming = true;
    this.requestUpdate();
  }

  override connectedCallback(): void {
    super.connectedCallback();
    this.#timer = setInterval(() => {
      const pass = this.#state.pass;
      if (!pass) return;
      if (timeUp(pass, Date.now()) && !this.#told) {
        this.#told = true;
        this.#state.expired();
      }
      this.requestUpdate();
    }, 1000);
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    clearInterval(this.#timer);
  }

  protected override render(): TemplateResult | typeof nothing {
    const pass = this.#state.pass;
    this.hidden = pass === null;
    if (!pass) return nothing;
    const { answered, of } = tally(pass);
    const left = pass.endsAt - Date.now();
    return html`
      <div class="quick-pass-strip ${left <= 60_000 ? "near" : ""}"
        role="timer" aria-label="Quick pass">
        ${icon("clock")}
        <span class="quick-pass-name">Quick pass</span>
        <span class="quick-pass-left">${remaining(pass, Date.now())}</span>
        <span class="quick-pass-tally muted">${answered} of ${of}
          answered</span>
        ${this.#confirming
          ? html`
            <span class="quick-pass-confirm">End the pass?
              <button class="plain small" @click="${() => {
                this.#confirming = false;
                this.#state.end();
              }}">Yes</button>
              <button class="plain small" @click="${() => {
                this.#confirming = false;
                this.requestUpdate();
              }}">No</button>
            </span>
          `
          : html`
            <button class="plain small quick-pass-end" title="End the pass early"
              @click="${() => {
                this.#confirming = true;
                this.requestUpdate();
              }}">End</button>
          `}
      </div>
    `;
  }
}

customElements.define("helm-quick-pass-strip", QuickPassStrip);

export interface TimesUpActions {
  /** Keep going is asking "Sure?". */
  confirming: boolean;
  done(): void;
  ask(): void;
  cancel(): void;
  keepGoing(): void;
}

/** The card over the dimmed page once time is up. */
export function timesUpCard(
  pass: QuickPass,
  heldBack: number,
  actions: TimesUpActions,
): TemplateResult {
  return html`
    <div class="quick-pass-overlay">
      <div class="quick-pass-card" role="alertdialog" aria-modal="true"
        aria-labelledby="quick-pass-title">
        <h1 id="quick-pass-title">Time's up</h1>
        <p>You ${tallyLine(pass)}.${heldBack > 0
          ? html`
            ${heldBack} new came in while you were on it.
          `
          : nothing}</p>
        ${actions.confirming
          ? html`
            <p class="quick-pass-sure">Sure? +5 minutes.</p>
            <div class="quiet-actions">
              <button class="plain" @click="${actions.cancel}">No</button>
              <button class="primary" @click="${actions.keepGoing}">
                Yes, 5 more minutes</button>
            </div>
          `
          : html`
            <div class="quiet-actions">
              <button class="plain" @click="${actions.ask}">Keep going</button>
              <button class="primary quick-pass-done" autofocus
                @click="${actions.done}">Done</button>
            </div>
          `}
      </div>
    </div>
  `;
}

/** The line in a locked session's pane, over its greyed cards and composer. */
export function answeredLine(): TemplateResult {
  return html`
    <p class="quick-pass-answered">${icon("check")} Answered this pass. Back to
      it when the pass ends.</p>
  `;
}

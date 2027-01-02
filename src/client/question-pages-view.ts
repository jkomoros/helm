/**
 * The paged question panel, drawn (the model is `question-pages.ts`): one
 * question a page, "2 of 3", Back and Next, each option in full with what
 * it means and the recommended one marked, a line of the user's own, and
 * a last page summing up every answer, each with Edit. One Send.
 *
 * Its fields are the page's drafts (`data-draft`), so a page not on show
 * keeps what was entered on it, through redraws and reloads, and the Send
 * reads them all. Keys act only inside the panel: 1 to 9 pick an option,
 * the arrows go back and on, Enter on an option or the own-words line goes
 * on. On a phone, a swipe goes back or on, and the buttons are large.
 */

import { html, nothing, type TemplateResult } from "lit";
import { markdown } from "./markdown.ts";
import {
  type PageAnswer,
  pageState,
  type QuestionPage,
} from "./question-pages.ts";

export interface PagesSpec {
  /** Unique to this panel: names its radio groups. */
  key: string;
  pages: QuestionPage[];
  /** What was entered on each page, read from the drafts. */
  answers: (PageAnswer | undefined)[];
  /** The page on show; `pages.length` is the summary. */
  step: number;
  go(step: number): void;
  /** Draws again, after a field changed. */
  refresh(): void;
  draftKey: {
    option(index: number, page: QuestionPage, label: string): string;
    other(index: number, page: QuestionPage): string;
  };
  /** The own-words line's placeholder. */
  otherPlaceholder: string;
  /** What a page left open is called on the summary: "Skipped", "Left open". */
  openWord: string;
  /** More on a page, under its own-words line. */
  extra?(page: QuestionPage, index: number): TemplateResult | typeof nothing;
  /** The answer to show on the summary, when more than picked and words. */
  summaryOf?(page: QuestionPage, answer: PageAnswer | undefined): string;
  /** helm's Send for them all; left out, the card around it sends. */
  send?: { label: string; title: string; busy: boolean; run(): void };
  /** What the summary says where the card around it sends. */
  sendHint?: string;
}

const SWIPE = 60;

/** The touch a swipe started at, by panel. */
const touches = new WeakMap<HTMLElement, { x: number; y: number }>();

function typing(target: EventTarget | null): boolean {
  const field = target as HTMLElement | null;
  return !!field?.matches?.(
    "textarea, input:not([type=radio]):not([type=checkbox])",
  );
}

export function questionPages(spec: PagesSpec): TemplateResult {
  const { pages, step } = spec;
  const count = pages.length;
  const summary = step >= count;
  const next = () => spec.go(Math.min(step + 1, count));
  const back = () => spec.go(Math.max(step - 1, 0));
  const keydown = (event: KeyboardEvent) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const panel = event.currentTarget as HTMLElement;
    if (event.key === "Enter") {
      // On an option or the own-words line: on to the next page. A button
      // is left to do what Enter does to it.
      const target = event.target as HTMLElement;
      if (target.matches("input")) {
        event.preventDefault();
        event.stopPropagation();
        next();
      }
      return;
    }
    if (typing(event.target)) return;
    if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
      event.preventDefault();
      event.stopPropagation();
      if (event.key === "ArrowRight") next();
      else back();
      return;
    }
    if (/^[1-9]$/.test(event.key) && !summary) {
      const inputs = panel.querySelectorAll<HTMLInputElement>(
        `.qpage[data-step="${step}"] .choice input`,
      );
      const input = inputs[Number(event.key) - 1];
      if (!input) return;
      event.preventDefault();
      event.stopPropagation();
      input.focus();
      input.click();
    }
  };
  const changed = (event: Event) => {
    const field = event.target as HTMLInputElement;
    // Picking the one answer to a page moves on to the next one.
    if (event.type === "change" && field.type === "radio") next();
    else spec.refresh();
  };
  const touchstart = (event: TouchEvent) => {
    const touch = event.touches[0];
    if (touch) {
      touches.set(event.currentTarget as HTMLElement, {
        x: touch.clientX,
        y: touch.clientY,
      });
    }
  };
  const touchend = (event: TouchEvent) => {
    const panel = event.currentTarget as HTMLElement;
    const start = touches.get(panel);
    touches.delete(panel);
    const touch = event.changedTouches[0];
    if (!start || !touch || typing(event.target)) return;
    const dx = touch.clientX - start.x;
    const dy = touch.clientY - start.y;
    if (Math.abs(dx) < SWIPE || Math.abs(dx) < 2 * Math.abs(dy)) return;
    if (dx < 0) next();
    else back();
  };
  return html`
    <div
      class="qpages"
      tabindex="-1"
      aria-label="${count} questions"
      @keydown="${keydown}"
      @input="${changed}"
      @change="${changed}"
      @touchstart="${touchstart}"
      @touchend="${touchend}"
    >
      <div class="qpages-progress">
        ${pages.map((_, index) =>
          html`<span class="qpages-dot ${pageState(spec.answers[index])} ${
            index ===
                step
              ? "current"
              : ""
          }" aria-hidden="true"></span>`
        )}
        <span class="qpages-count">${summary
          ? "Your answers"
          : `${step + 1} of ${count}`}</span>
      </div>
      ${pages.map((page, index) => pageView(spec, page, index, index !== step))}
      ${summary ? summaryView(spec) : nothing}
      <div class="qpages-nav">
        <button
          class="large qpages-back"
          ?disabled="${step === 0}"
          @click="${back}"
        >Back</button>
        ${summary ? nothing : html`
          <button class="large qpages-next" @click="${next}">${step ===
              count - 1
            ? "Review"
            : "Next"}</button>
        `}
        ${spec.send
          ? html`
            <button
              class="large qpages-send ${summary ? "primary" : ""}"
              title="${spec.send.title}"
              ?disabled="${spec.send.busy ||
                spec.answers.every((each) => pageState(each) === "open")}"
              @click="${spec.send.run}"
            >${spec.send.label}</button>
          `
          : nothing}
      </div>
    </div>
  `;
}

function pageView(
  spec: PagesSpec,
  page: QuestionPage,
  index: number,
  hidden: boolean,
): TemplateResult {
  return html`
    <fieldset
      class="qpage question"
      data-step="${index}"
      data-question="${page.question}"
      ?hidden="${hidden}"
    >
      <legend class="qpage-question">
        ${page.header
          ? html`<span class="badge">${page.header}</span>`
          : nothing}
        ${page.question}
      </legend>
      ${page.detail
        ? html`<div class="qpage-detail">${markdown(page.detail)}</div>`
        : nothing}
      <div class="qpage-choices">
        ${page.options.map((option, n) =>
          html`
            <label class="choice qpage-choice">
              <input
                type="${page.multi ? "checkbox" : "radio"}"
                name="${spec.key}-${index}"
                data-draft="${spec.draftKey.option(index, page, option.label)}"
                value="${option.label}"
              >
              <span class="choice-label">${n < 9
                ? html`<span class="qpage-key">${n + 1}</span>`
                : nothing}${option.label}${option.recommended
                ? html`<b class="decision-recommended">Recommended</b>`
                : nothing}</span>
              ${option.means
                ? html`<span class="choice-description">${option.means}</span>`
                : nothing}
            </label>
          `
        )}
      </div>
      <input
        class="other qpage-other"
        data-draft="${spec.draftKey.other(index, page)}"
        placeholder="${spec.otherPlaceholder}"
        aria-label="${spec.otherPlaceholder}"
        autocomplete="off"
      >
      ${spec.extra ? spec.extra(page, index) : nothing}
    </fieldset>
  `;
}

function answerText(
  spec: PagesSpec,
  page: QuestionPage,
  answer: PageAnswer | undefined,
): string {
  if (spec.summaryOf) return spec.summaryOf(page, answer);
  if (!answer) return "";
  return [...answer.picked, ...(answer.other ? [answer.other] : [])]
    .join("; ");
}

function summaryView(spec: PagesSpec): TemplateResult {
  return html`
    <div class="qpages-summary">
      <ol class="qpages-answers">
        ${spec.pages.map((page, index) => {
          const answer = spec.answers[index];
          const text = answerText(spec, page, answer);
          const open = pageState(answer) === "open";
          return html`
            <li class="${open ? "open" : ""}">
              <span class="qpages-asked">${page.question}</span>
              <span class="qpages-answer">${open ? spec.openWord : text}</span>
              <button
                class="plain small flush"
                aria-label="Edit the answer to ${page.question}"
                @click="${() => spec.go(index)}"
              >Edit</button>
            </li>
          `;
        })}
      </ol>
      ${spec.sendHint
        ? html`<div class="held-hint">${spec.sendHint}</div>`
        : nothing}
    </div>
  `;
}

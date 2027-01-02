/**
 * The decision card: one roomy card for each thing a session waits on the
 * user for. A question it asked, something to do outside helm, a pitch or
 * plan to approve, a wait that ran out, a request to be archived all draw
 * through here, so they look and work alike: a label, what it asks in full,
 * a little context that opens on "more", big answers (the main one primary
 * and on `y`, the other on `x`), and a box, always there, to tell it
 * something else, which Cmd-Enter sends. On the overview it sits under the
 * goal; in the chat, above the composer. This only draws: the page sends.
 */

import { html, nothing, type TemplateResult } from "lit";
import { keyed } from "lit/directives/keyed.js";
import {
  attachButton,
  attachedList,
  type AttachTarget,
  dropped,
  dropTarget,
  pasted,
  sendAttached,
} from "./attach-view.ts";
import type { Attachment } from "./attachments.ts";
import { keycap, MAC } from "./keycaps.ts";
import { inlineMarkdown, markdown } from "./markdown.ts";

/** One answer on the card. */
export interface DecisionAnswer {
  label: string;
  title: string;
  primary?: boolean;
  /** `y` for the main answer, `x` for the other. */
  key?: "y" | "x";
  /**
   * What choosing it means, in a line beside its button: an option of a
   * decision. Answers with one are drawn as a list, one to a row.
   */
  means?: string;
  /** The one the agent recommends. */
  recommended?: boolean;
  /**
   * "approve": with words or files in the card's box, pressing it sends
   * them by the box's `approve` instead, so it never drops them.
   */
  draft?: "approve";
  run: () => void;
}

export interface Decision {
  /** Unique to this decision: keys its box and its "more". */
  key: string;
  /** Colours the card: what kind of thing waits. */
  tone: "asks" | "action" | "pitch" | "wait" | "archive";
  label: string;
  /**
   * helm's own facts of the ask, in one quiet line beside the label: when
   * it was asked, how often. Never the agent's words.
   */
  meta?: string;
  /** What leads into the ask, drawn above it, never folded. */
  lead?: string;
  /** What it asks, drawn. */
  ask: unknown;
  /** Long asks (a whole pitch) are clamped until "more". */
  long?: boolean;
  /** What came before, in markdown: its last paragraph shows. */
  context?: string;
  /** The context is background, all of it behind "more". */
  contextBehind?: boolean;
  answers: DecisionAnswer[];
  /**
   * Drawn in place of the answers: several questions as pages
   * (`question-pages-view.ts`), which answer themselves.
   */
  body?: unknown;
  /** Adds "Something else…", which focuses the box. */
  other?: boolean;
  /** Left out where words could not reach it yet (a session not started). */
  box?: SteerBox;
  /** Quiet ways out, last. */
  quiet?: { label: string; title: string; run: () => void }[];
  busy: boolean;
}

export interface DecisionUi {
  open: ReadonlySet<string>;
  toggle: (key: string) => void;
}

/** A context this long or longer, or of more paragraphs, opens on "more". */
const SHORT_CONTEXT = 280;

function contextPart(
  decision: Decision,
  ui: DecisionUi,
): TemplateResult | typeof nothing {
  const context = decision.context?.trim();
  if (!context) return nothing;
  const key = `${decision.key}:context`;
  const open = ui.open.has(key);
  const paragraphs = context.split(/\n\s*\n/);
  const last = paragraphs[paragraphs.length - 1];
  const folds = decision.contextBehind || paragraphs.length > 1 ||
    context.length > SHORT_CONTEXT;
  return html`
    <div class="decision-context ${folds && !open ? "folded" : ""}">
      ${open || !folds
        ? markdown(context)
        : decision.contextBehind
        ? nothing
        : markdown(last)}
      ${folds
        ? html`
          <button class="plain small flush decision-more" aria-expanded="${open}"
            @click="${() => ui.toggle(key)}">${open ? "less" : "more"}</button>
        `
        : nothing}
    </div>
  `;
}

/** The box on a card, for words of the user's own. */
export interface SteerBox {
  placeholder: string;
  /** The box is the answer (an open question): its Send is primary. */
  main?: boolean;
  send: string;
  title: string;
  /**
   * Where files attached to the words wait, pasted, dropped or picked with
   * the paperclip: they go with the words, as the composer's go with its.
   */
  attach?: AttachTarget;
  /** Sends the words and files; true once they have gone. */
  run: (text: string, files: Attachment[]) => Promise<boolean>;
  /**
   * A second send, before the first: the same words as the notes of an
   * approval (a pitch or plan's card). A card's answer with `draft` sends
   * through it when the box holds anything.
   */
  approve?: {
    send: string;
    title: string;
    run: (text: string, files: Attachment[]) => Promise<boolean>;
  };
}

/** The class a card or overview article carries while its box holds words. */
export const HAS_DRAFT = "has-draft";

/** Whether the box holds words or files, which an Approve must not drop. */
export function boxHolds(
  area: HTMLTextAreaElement | null | undefined,
  box: SteerBox | undefined,
): boolean {
  return !!area?.value.trim() || (box?.attach?.into.files.length ?? 0) > 0;
}

/**
 * Presses an Approve beside a box: with words or files in it, they go as
 * the approval's notes; with none, the bare Approve runs.
 */
export function approveWithDraft(
  event: Event,
  box: SteerBox | undefined,
  bare: () => void,
): void {
  const area = (event.currentTarget as HTMLElement)
    .closest(".decision-card, .ov-card.mark")
    ?.querySelector<HTMLTextAreaElement>(".decision-box");
  if (area && box?.approve && boxHolds(area, box)) {
    const approve = box.approve;
    void sendBox(area, { ...box, run: approve.run });
    return;
  }
  bare();
}

/** Keeps the card's `has-draft` class in step with its box. */
function markDraft(area: HTMLTextAreaElement, box: SteerBox): void {
  area.closest(".decision-card, .ov-card.mark")?.classList.toggle(
    HAS_DRAFT,
    boxHolds(area, box),
  );
}

/** Sends what the box holds: its words, its files, or both. */
async function sendBox(area: HTMLTextAreaElement, box: SteerBox) {
  const text = area.value.trim();
  const sent = await sendAttached(
    text,
    box.attach?.into,
    (files) => box.run(text, files),
  );
  if (sent === "sent") area.value = "";
  else if (sent === "nothing") area.focus();
  markDraft(area, box);
}

function send(event: Event, box: SteerBox): void {
  const area = (event.currentTarget as HTMLElement).closest(".decision-reply")
    ?.querySelector<HTMLTextAreaElement>(".decision-box");
  if (area) sendBox(area, box);
}

function focusBox(event: Event): void {
  (event.currentTarget as HTMLElement).closest(".decision-card")
    ?.querySelector<HTMLTextAreaElement>(".decision-box")?.focus();
}

/**
 * A box always there to tell it something, which Cmd-Enter sends; with
 * `attach`, files pasted or dropped on it, or picked, go too.
 */
export function steerBox(box: SteerBox, busy: boolean): TemplateResult {
  const target = box.attach;
  return html`
    <div
      class="decision-reply"
      @dragover="${target ? dropTarget : nothing}"
      @drop="${target ? (event: DragEvent) => dropped(event, target) : nothing}"
    >
      ${target ? attachedList(target.into) : nothing}
      <textarea
        class="decision-box"
        rows="${box.main ? 3 : 1}"
        placeholder="${box.placeholder}"
        aria-label="${box.placeholder}"
        @keydown="${(event: KeyboardEvent) => {
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            send(event, box);
          }
        }}"
        @paste="${target
          ? (event: ClipboardEvent) => pasted(event, target)
          : nothing}"
        @input="${box.approve
          ? (event: Event) =>
            markDraft(event.currentTarget as HTMLTextAreaElement, box)
          : nothing}"
      ></textarea>
      ${target ? attachButton(target) : nothing}
      ${box.approve
        ? html`
          <button
            class="large"
            ?disabled="${busy}"
            title="${box.approve.title}"
            @click="${(event: Event) =>
              send(event, { ...box, run: box.approve!.run })}"
          >${box.approve.send}</button>
        `
        : nothing}
      <button
        class="large ${box.main ? "primary" : ""}"
        ?disabled="${busy}"
        title="${box.title} (${MAC ? "⌘" : "Ctrl"}-Enter)"
        @click="${(event: Event) => send(event, box)}"
      >${box.send}</button>
    </div>
  `;
}

export function decisionCard(
  decision: Decision,
  ui: DecisionUi,
): unknown {
  const longKey = `${decision.key}:long`;
  const clamped = decision.long && !ui.open.has(longKey);
  const box = decision.box;
  return keyed(
    decision.key,
    html`
      <section
        class="decision-card ${decision.tone}"
        aria-label="${decision.label}"
        @dragover="${box?.attach ? dropTarget : nothing}"
        @drop="${box?.attach
          ? (event: DragEvent) => dropped(event, box.attach!)
          : nothing}"
      >
        <header class="decision-label">${decision.label}${decision.meta
          ? html`<span class="decision-meta">${decision.meta}</span>`
          : nothing}</header>
        ${decision.lead?.trim()
          ? html`<div class="decision-lead">${markdown(decision.lead)}</div>`
          : nothing}
        <div class="decision-ask ${clamped ? "clamped" : ""}">
          ${decision.ask}
        </div>
        ${decision.long
          ? html`
            <button class="plain small flush decision-more"
              @click="${() => ui.toggle(longKey)}">${clamped
                ? "Read it all"
                : "less"}</button>
          `
          : nothing}
        ${contextPart(decision, ui)}
        ${decision.body ?? nothing}
        ${decision.answers.length > 0 || decision.other
          ? html`
            <div class="decision-answers ${decision.answers.some((each) =>
                each.means
              )
              ? "options"
              : ""}">
              ${decision.answers.map((answer) =>
                html`
                  <button
                    class="large ${answer.primary ? "primary" : ""}"
                    data-key="${answer.key ?? ""}"
                    ?disabled="${decision.busy}"
                    title="${answer.title}${answer.key
                      ? ` (${answer.key})`
                      : ""}"
                    @click="${answer.draft
                      ? (event: Event) =>
                        approveWithDraft(event, box, answer.run)
                      : answer.run}"
                  >${answer.label}${answer.key
                    ? keycap(answer.key === "y" ? "answer-yes" : "answer-no")
                    : nothing}</button>
                  ${answer.means
                    ? html`<span class="decision-means">${
                      answer.recommended
                        ? html`
                          <b class="decision-recommended"
                          >Recommended</b>
                        `
                        : nothing
                    }${inlineMarkdown(answer.means)}</span>`
                    : nothing}
                `
              )}
              ${decision.other
                ? html`
                  <button class="large" title="Write another answer"
                    @click="${focusBox}"
                  >Something else…</button>
                `
                : nothing}
            </div>
          `
          : nothing}
        ${box ? steerBox(box, decision.busy) : nothing}
        ${decision.quiet?.length
          ? html`<div class="decision-quiet">${
            decision.quiet.map((quiet) =>
              html`
                <button class="plain small flush" title="${quiet.title}"
                  @click="${quiet.run}">${quiet.label}</button>
              `
            )
          }</div>`
          : nothing}
      </section>
    `,
  );
}

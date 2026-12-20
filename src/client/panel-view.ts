/**
 * A panel the agent left open for steering: its page in a sandboxed frame
 * (`src/web/panel-page.ts`), what it has given to send, what was sent, and
 * helm's own box and buttons. Each send is a message to the agent. The same
 * card, headed otherwise, is the Needs you card of a panel the session
 * parked on (`panel-question.ts`): one drawing of a panel, one frame. See
 * `docs/agent-panels.md`.
 */

import { html, nothing, type TemplateResult } from "lit";
import type { OpenPanel } from "../host/types.ts";
import { valueTree } from "./held-model.ts";
import {
  fullScreenButton,
  fullScreenKey,
  panelDraft,
  tree,
} from "./held-view.ts";
import {
  drawsFrame,
  type QuestionFacts,
  sheetOpenedKey,
} from "./panel-question.ts";

export { panelState } from "./panel-question.ts";

export interface OpenPanelContext {
  /** A send or a close of this panel is on its way. */
  busy: boolean;
  draft(key: string): string | boolean | undefined;
  /** Which collapsed parts the human opened, by key. */
  expanded: ReadonlySet<string>;
  toggle(key: string): void;
  send(card: HTMLElement): void;
  close(): void;
  /**
   * The panel is the session's question (it parked on `panel-sent`), and
   * this is its Needs you card: what to say of it, and whether the screen
   * is a phone's, where the page opens over the card as a sheet.
   */
  question?: { facts: QuestionFacts; compact: boolean };
  /** Drawn as its repository's home, on the home's own page. */
  home?: boolean;
}

/** The draft key of the words the human writes beside an open panel. */
export const openPanelNote = (panelId: string) => `panel:${panelId}:note`;

/** A panel's JSON text as a tree, or nothing if it is not JSON. */
function dataTree(data: string | undefined): TemplateResult | null {
  if (data === undefined) return null;
  try {
    return tree([valueTree("data", JSON.parse(data))]);
  } catch {
    return null;
  }
}

export function openPanelCard(
  panel: OpenPanel,
  context: OpenPanelContext,
): TemplateResult {
  const ready = context.draft(panelDraft(panel.id));
  const readyTree = typeof ready === "string" ? dataTree(ready) : null;
  const sendsKey = `panel:${panel.id}:sends`;
  const showSends = context.expanded.has(sendsKey);
  const card = (event: Event) =>
    (event.currentTarget as HTMLElement).closest<HTMLElement>(".open-panel")!;
  const question = context.question;
  const fullScreen = context.expanded.has(fullScreenKey(panel.id));
  const frame = drawsFrame({
    compact: question?.compact ?? false,
    fullScreen,
    opened: context.expanded.has(sheetOpenedKey(panel.id)),
  });
  // The sheet opens over the card, and goes back with what was done kept:
  // the frame stays, hidden, once it has been made.
  const sheet = () => {
    if (!context.expanded.has(sheetOpenedKey(panel.id))) {
      context.toggle(sheetOpenedKey(panel.id));
    }
    context.toggle(fullScreenKey(panel.id));
  };
  return html`
    <section
      class="held open-panel ${question ? "panel-question" : ""} ${question
          ?.compact
        ? "compact"
        : ""} ${fullScreen ? "panel-fullscreen" : ""}"
      data-open-panel="${panel.id}"
      aria-label="${panel.title}"
    >
      ${question
        ? html`
          <div class="held-head">
            <strong>${panel.title}</strong>
            <span class="badge">asks you</span>
            <button
              class="${question.compact && !fullScreen
                ? "primary"
                : "plain"} panel-question-open"
              title="${fullScreen
                ? "Back to the card: what you did here is kept"
                : "Answer on the page, full screen"}"
              @click="${sheet}"
            >${fullScreen
              ? "Back"
              : question.compact
              ? "Answer"
              : "Full screen"}</button>
          </div>
          <div class="panel-question-facts">
            <span class="panel-question-session">${question.facts
              .session}</span>
            <span title="Waiting since ${new Date(question.facts.since)
              .toLocaleString()}">waiting ${question.facts.waited}</span>
            ${question.facts.summary
              ? html`<span class="panel-question-summary">${question.facts.summary}</span>`
              : nothing}
          </div>
          <div class="held-hint panel-question-hint">
            A page made by the agent. What you send from it, or write in the
            box, answers it and closes the page.
          </div>
        `
        : html`
          <div class="held-head">
            <strong>${panel.title}</strong>
            <span class="badge">${context.home ? "home" : "open panel"}</span>
            ${fullScreenButton(panel.id, context.expanded, context.toggle)}
            <button
              class="plain open-panel-close"
              ?disabled="${context.busy}"
              @click="${() => context.close()}"
            >Close</button>
          </div>
          <div class="held-hint">
            ${context.home
              ? "Made by the agent and kept as this project's home."
              : "Made by the agent and left open, so you can steer it while it works."}
            Each send goes to it as a message.
          </div>
        `}
      ${frame
        ? html`
          <iframe
            class="panel-frame"
            src="/panel/${encodeURIComponent(panel.id)}?r=${panel.revision}"
            sandbox="allow-scripts"
            data-panel="${panel.id}"
            title="Panel made by the agent"
          ></iframe>
        `
        : nothing}
      <div class="held-label">Ready to send</div>
      ${readyTree ??
        html`<div class="held-hint">
          Nothing from the panel yet. Use it, or write to the agent below.
        </div>`}
      ${panel.sends.length > 0
        ? html`
          <button
            class="plain small clamp-toggle"
            @click="${() => context.toggle(sendsKey)}"
          >
            ${showSends ? "Hide" : "Show"} what you sent (${panel.sends.length})
          </button>
          ${showSends
            ? html`<ol class="panel-sends">
              ${
              [...panel.sends].reverse().map((send) =>
                html`<li>
                  <span class="muted">${
                  new Date(send.sentAt)
                    .toLocaleTimeString()
                }</span>
                  ${dataTree(send.data) ?? nothing}
                  ${
                  send.note
                    ? html`<div class="panel-send-note">“${send.note}”</div>`
                    : nothing
                }
                </li>`
              )
            }
            </ol>`
            : nothing}
        `
        : nothing}
      <div class="held-actions">
        <input
          class="held-note"
          data-draft="${openPanelNote(panel.id)}"
          placeholder="${question
            ? "Or answer in words…"
            : "Say something to the agent about this…"}"
          autocomplete="off"
        >
        <button
          class="primary open-panel-send"
          ?disabled="${context.busy}"
          @click="${(event: Event) => context.send(card(event))}"
        >${question ? "Send answer" : "Send"}</button>
      </div>
      ${question
        ? html`
          <button
            class="plain small panel-question-close"
            title="Close the page with nothing sent: the agent is told"
            ?disabled="${context.busy}"
            @click="${() => context.close()}"
          >Close without answering</button>
        `
        : nothing}
    </section>
  `;
}

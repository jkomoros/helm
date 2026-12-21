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
  panelOffer,
  tree,
} from "./held-view.ts";
import {
  currentPage,
  navStack,
  pageStateKey,
  panelFrameSrc,
  panelNav,
} from "./panel-nav.ts";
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
  /** The pointer went down on Send (`sendPlan`'s `pressedAt`). */
  press(): void;
  close(): void;
  /**
   * The panel is the session's question (it parked on `panel-sent`), and
   * this is its Needs you card: what to say of it, and whether the screen
   * is a phone's, where the page opens over the card as a sheet.
   */
  question?: { facts: QuestionFacts; compact: boolean };
  /** Drawn as its repository's home, on the home's own page. */
  home?: boolean;
  /**
   * Shows the pages of a live panel gone to (`panel-nav.ts`): the list
   * that replaces the one kept, empty for the entry page.
   */
  go(stack: string[]): void;
  /** How many times helm's page loaded this panel's frame again. */
  reloads: number;
  /**
   * The file of the page shown has changed, and helm left the page as it
   * is, since the user is in the middle of something in it
   * (`panel-refresh.ts`).
   */
  updated: boolean;
  /** Loads the page shown again. */
  reload(): void;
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
  const question = context.question;
  // A repository's home is closed only on purpose: no Close in its head,
  // beside Full screen, but a quieter one at its foot, which asks first.
  const home = context.home || panel.home !== undefined;
  // What the page offers, and what helm's one Send would send.
  const offer = panelOffer(
    panel.id,
    context,
    String(context.draft(openPanelNote(panel.id)) ?? ""),
    question ? "Send answer" : "Send",
  );
  const sendsKey = `panel:${panel.id}:sends`;
  const showSends = context.expanded.has(sendsKey);
  const card = (event: Event) =>
    (event.currentTarget as HTMLElement).closest<HTMLElement>(".open-panel")!;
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
  // Where the human has gone in a live panel, and helm's own way back.
  const stack = navStack(context.draft(panelNav(panel.id)));
  const page = currentPage(panel, stack);
  const stateKey = pageStateKey(panel, page);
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
            A page made by the agent. Your answer on it is shown below the
            page; sending it, or words in the box, answers it and closes the
            page.
          </div>
        `
        : html`
          <div class="held-head">
            <strong>${panel.title}</strong>
            <span class="badge">${home ? "home" : "open panel"}</span>
            ${fullScreenButton(panel.id, context.expanded, context.toggle)}
            ${home ? nothing : html`
              <button
                class="plain open-panel-close"
                ?disabled="${context.busy}"
                @click="${() => context.close()}"
              >Close</button>
            `}
          </div>
          <div class="held-hint">
            ${home
              ? "Made by the agent and kept as this project's home."
              : "Made by the agent and left open, so you can steer it while it works."}
            What it would send is shown below the page; each send goes to the
            agent as a message.
          </div>
        `}
      ${panel.live?.stale
        ? html`
          <div class="held-hint panel-stale" role="status">
            <strong>Not current.</strong> helm could not read this panel's
            file again, and shows what it last read. ${panel.live.stale}
          </div>
        `
        : nothing}
      ${context.updated
        ? html`
          <div class="held-hint panel-updated" role="status">
            <span><strong>Updated.</strong> This page's file has changed.
              Reload shows the new one; what you typed in the page may not
              be kept.</span>
            <button
              class="plain small panel-reload"
              @click="${() => context.reload()}"
            >Reload</button>
          </div>
        `
        : nothing}
      ${stack.length > 0
        ? html`
          <div class="panel-nav">
            <button
              class="plain small panel-nav-back"
              title="The page you came from"
              @click="${() => context.go(stack.slice(0, -1))}"
            >← Back</button>
            <button
              class="plain small panel-nav-home"
              title="The panel's first page"
              @click="${() => context.go([])}"
            >First page</button>
            <span class="panel-nav-page" title="The file this page is">${page}</span>
          </div>
        `
        : nothing}
      ${frame
        ? html`
          <iframe
            class="panel-frame"
            src="${panelFrameSrc(panel, page, context.reloads)}"
            sandbox="allow-scripts"
            data-panel="${panel.id}"
            data-page="${stateKey || nothing}"
            title="Panel made by the agent"
          ></iframe>
        `
        : nothing}
      ${offer.preview}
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
      ${offer.says}
      <div class="held-actions">
        <input
          class="held-note"
          data-draft="${openPanelNote(panel.id)}"
          placeholder="${question
            ? "Or answer in words…"
            : "Or say it in words…"}"
          autocomplete="off"
        >
        <button
          class="primary open-panel-send"
          ?disabled="${context.busy || !offer.state.enabled}"
          title="Sends what is shown here to the agent"
          @pointerdown="${() => context.press()}"
          @click="${(event: Event) => context.send(card(event))}"
        >${offer.state.label}</button>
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
        : home
        ? html`
          <button
            class="plain small home-close"
            title="Take this home off the repository: its agent is told"
            ?disabled="${context.busy}"
            @click="${() => context.close()}"
          >Close this home…</button>
        `
        : nothing}
    </section>
  `;
}

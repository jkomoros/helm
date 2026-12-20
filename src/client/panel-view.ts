/**
 * A panel the agent left open for steering: its page in a sandboxed frame
 * (`src/web/panel-page.ts`), what it has given to send, what was sent, and
 * helm's own box and buttons. Each send is a message to the agent. See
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

export interface OpenPanelContext {
  /** A send or a close of this panel is on its way. */
  busy: boolean;
  draft(key: string): string | boolean | undefined;
  /** Which collapsed parts the human opened, by key. */
  expanded: ReadonlySet<string>;
  toggle(key: string): void;
  send(card: HTMLElement): void;
  close(): void;
}

/** The draft key of the words the human writes beside an open panel. */
export const openPanelNote = (panelId: string) => `panel:${panelId}:note`;

/**
 * The draft key a panel's page saves its own state under (`helm.save`),
 * kept by the tab like any unsent input, so a reload gives it back. Under
 * the held act's prefix for a waiting panel, so an answer clears it.
 */
export function panelState(frame: HTMLElement): string {
  const id = frame.dataset.panel!;
  return frame.closest(".open-panel")
    ? `panel:${id}:state`
    : `held:${id}:state`;
}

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
  return html`
    <section
      class="held open-panel ${context.expanded.has(fullScreenKey(panel.id))
        ? "panel-fullscreen"
        : ""}"
      data-open-panel="${panel.id}"
      aria-label="${panel.title}"
    >
      <div class="held-head">
        <strong>${panel.title}</strong>
        <span class="badge">open panel</span>
        ${fullScreenButton(panel.id, context.expanded, context.toggle)}
        <button
          class="plain open-panel-close"
          ?disabled="${context.busy}"
          @click="${() => context.close()}"
        >Close</button>
      </div>
      <div class="held-hint">
        Made by the agent and left open, so you can steer it while it works.
        Each send goes to it as a message.
      </div>
      <iframe
        class="panel-frame"
        src="/panel/${encodeURIComponent(panel.id)}?r=${panel.revision}"
        sandbox="allow-scripts"
        data-panel="${panel.id}"
        title="Panel made by the agent"
      ></iframe>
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
          placeholder="Say something to the agent about this…"
          autocomplete="off"
        >
        <button
          class="primary open-panel-send"
          ?disabled="${context.busy}"
          @click="${(event: Event) => context.send(card(event))}"
        >Send</button>
      </div>
    </section>
  `;
}

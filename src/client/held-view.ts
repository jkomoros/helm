/**
 * A held act's card: the request drawn as what it is (a command, a diff, a
 * plan, a question), every key of its input shown, the raw input a click
 * away, and buttons that say what they do. How an answer is sent is the
 * page's: this only draws.
 */

import { html, nothing, type TemplateResult } from "lit";
import { icon } from "./icons.ts";
import type { HeldAct } from "../host/types.ts";
import type { RuleSuggestion } from "../host/allow-rules.ts";
import {
  COLLAPSE_LINES,
  type DiffLine,
  type FileDiff,
  heldButtons,
  heldTitle,
  type HeldView,
  heldView,
  lineCount,
  type NeedsLabel,
  otherInput,
  type PatchLine,
  type Question,
  questionDrafts,
  questionKey,
  questionState,
  questionSummary,
  type TreeNode,
} from "./held-model.ts";
import { markdown } from "./markdown.ts";
import {
  autoSays,
  folds,
  offerLines,
  parseShown,
  type SendState,
  sendState,
} from "./panel-offer.ts";
import { copyable } from "./copy.ts";

export interface HeldCardContext {
  /** An answer to this act is on its way. */
  busy: boolean;
  /** Which collapsed parts the human opened, by key. */
  expanded: ReadonlySet<string>;
  toggle(key: string): void;
  /**
   * With `always`, the allow saves the rule the card's "Always allow…" form
   * holds.
   */
  answer(
    decision: "allow" | "deny",
    card: HTMLElement,
    always?: boolean,
  ): void;
  /**
   * The rule "Always allow…" offers, for a Codex or Antigravity shell
   * command a rule could cover; left out, it is not offered.
   */
  alwaysAllow?: RuleSuggestion;
  /** What the human has entered and not sent, by `data-draft` key. */
  draft(key: string): string | boolean | undefined;
  setDraft(key: string, value: string | boolean): void;
  /** Draws the page again, as what the human entered changed. */
  refresh(): void;
  /** The pointer went down on a panel's Send (`sendPlan`'s `pressedAt`). */
  press?(panelId: string): void;
}

/**
 * "Needs you: run `npm test`", for the rail and the session header; under
 * Needs you's own heading, without the words it already says.
 */
export function needsView(
  needs: NeedsLabel & { more?: number },
  prefix = true,
): TemplateResult {
  if (needs.lifecycle) {
    return html`<span class="lifecycle-notice ${needs.lifecycle}">${needs.text}</span>`;
  }
  return html`${prefix ? "Needs you: " : ""}${needs.text}${
    needs.code
      ? html`
        <code>${needs.code}</code>
      `
      : nothing
  }${needs.more ? ` (+${needs.more})` : ""}`;
}

export function heldCard(
  act: HeldAct,
  context: HeldCardContext,
): TemplateResult {
  const view = heldView(act);
  const buttons = heldButtons(act);
  // The reason over the card is the provider's; the same text in the input
  // is shown by it.
  const others = otherInput(act.input, [
    ...view.shown,
    ...(act.reason && act.input.reason === act.reason ? ["reason"] : []),
  ]);
  const card = (event: Event) =>
    (event.currentTarget as HTMLElement).closest<HTMLElement>(".held")!;
  // A panel: what its page offers, and what helm's Send would send.
  const offer = view.kind === "panel"
    ? panelOffer(
      act.id,
      context,
      String(context.draft(`held:${act.id}:note`) ?? ""),
      buttons.allow,
    )
    : null;
  const keydown = (event: KeyboardEvent) => {
    const element = event.currentTarget as HTMLElement;
    // Only while the card itself has focus, never from a field in it.
    if (
      event.key === "Enter" && event.target === element && !event.isComposing
    ) {
      event.preventDefault();
      if (!context.busy) context.answer("allow", element);
    } else if (event.key === "Escape") {
      event.preventDefault();
      element.querySelector<HTMLElement>(".held-deny")?.focus();
    }
  };
  const said = view.kind === "command"
    ? view.description
    : view.kind === "elicitation"
    ? view.message
    : undefined;
  return html`
    <section
      class="held kind-${view.kind} ${view.kind === "panel" &&
          context.expanded.has(fullScreenKey(act.id))
        ? "panel-fullscreen"
        : ""}"
      tabindex="0"
      data-held="${act.id}"
      data-chord
      aria-label="${heldTitle(act)}"
      @keydown="${keydown}"
    >
      <div class="held-head">
        <strong>${heldTitle(act)}</strong>
        ${act.agentId ? html`<span class="badge">sub-agent</span>` : nothing}
        ${offer
          ? html`
            <span class="badge"
              title="The agent waits on this page: sending answers it and closes it">asks you</span>
            ${fullScreenButton(act.id, context.expanded, context.toggle)}
          `
          : html`<span class="held-tool" title="Tool">${act.toolName}</span>`}
      </div>
      ${act.reason && act.reason !== said
        ? html`<div class="held-reason">${act.reason}</div>`
        : nothing}
      ${offer ? panelView(act, offer) : body(act, view, context)}
      ${others.length > 0
        ? html`
          <div class="held-label">
            ${view.kind === "tool" ? "Input" : "Other input"}
          </div>
          ${tree(others)}
        `
        : nothing}
      <details class="held-raw">
        <summary>Show raw input</summary>
        ${copyable(
          html`<pre class="held-input">${
            JSON.stringify(act.input, null, 2)
          }</pre>`,
        )}
      </details>
      ${view.kind === "questions"
        ? html`<div class="held-hint question-summary">${
          questionSummary(questionDrafts(act.id, view.questions, context.draft))
        }</div>`
        : nothing}
      <div class="held-actions">
        <input
          class="held-note"
          data-draft="held:${act.id}:note"
          placeholder="${view.kind === "panel"
            ? "Or answer in words…"
            : "Note to the agent (optional)"}"
          autocomplete="off"
        >
        <button
          class="held-deny"
          ?disabled="${context.busy}"
          @click="${(event: Event) => context.answer("deny", card(event))}"
        >${buttons.deny}</button>
        ${context.alwaysAllow
          ? html`
            <button
              class="held-always"
              aria-expanded="${context.expanded.has(alwaysKey(act.id))}"
              ?disabled="${context.busy}"
              title="Allow this, and from now on every command that begins the same way"
              @click="${() => context.toggle(alwaysKey(act.id))}"
            >Always allow…</button>
          `
          : nothing}
        <button
          class="primary held-allow"
          data-sends
          ?disabled="${context.busy ||
            (offer !== null && !offer.state.enabled)}"
          title="${offer ? "Sends what is shown here to the agent" : ""}"
          @pointerdown="${() => offer && context.press?.(act.id)}"
          @click="${(event: Event) => context.answer("allow", card(event))}"
        >${offer?.state.label ?? buttons.allow}</button>
      </div>
      ${context.alwaysAllow && context.expanded.has(alwaysKey(act.id))
        ? alwaysForm(act, context.alwaysAllow, context, card)
        : nothing}
    </section>
  `;
}

function alwaysKey(id: string): string {
  return `${id}:always`;
}

/**
 * "Always allow…": the words a command must begin with, which the user can
 * edit, and the directory it must run in, which they can drop.
 */
function alwaysForm(
  act: HeldAct,
  suggestion: RuleSuggestion,
  context: HeldCardContext,
  card: (event: Event) => HTMLElement,
): TemplateResult {
  return html`
    <div class="held-always-form">
      <label class="held-label" for="always-${act.id}">
        Always allow commands that begin with
      </label>
      <input
        id="always-${act.id}"
        class="held-rule-prefix"
        data-draft="held:${act.id}:rule-prefix"
        .defaultValue="${suggestion.prefix}"
        autocomplete="off"
        spellcheck="false"
        @keydown="${(event: KeyboardEvent) => {
          if (event.key !== "Enter" || event.isComposing) return;
          event.preventDefault();
          if (!context.busy) context.answer("allow", card(event), true);
        }}"
      >
      ${suggestion.directory
        ? html`<label class="held-rule-scope">
          <input
            type="checkbox"
            class="held-rule-dir"
            data-draft="held:${act.id}:rule-dir"
            .defaultChecked="${true}"
            data-directory="${suggestion.directory}"
          >
          only in <code>${suggestion.directory}</code> and below
        </label>`
        : nothing}
      <div class="held-hint">
        Each part of a command joined by <code>&&</code>, <code>;</code> or
        <code>|</code> must begin so, or be a <code>cd</code>. One with
        <code>$(…)</code>, a variable or a redirection to a file is still asked
        about. You can remove the rule under More → Allowed commands.
      </div>
      <div class="held-actions">
        <span class="spacer"></span>
        <button
          @click="${() => context.toggle(alwaysKey(act.id))}"
        >Cancel</button>
        <button
          class="primary held-always-allow"
          ?disabled="${context.busy}"
          @click="${(event: Event) =>
            context.answer("allow", card(event), true)}"
        >Allow and always allow</button>
      </div>
    </div>
  `;
}

function body(
  act: HeldAct,
  view: HeldView,
  context: HeldCardContext,
): TemplateResult | typeof nothing {
  const fold = (key: string, lines: number, content: TemplateResult) =>
    collapsible(`${act.id}:${key}`, lines, content, context);
  switch (view.kind) {
    case "command":
      return html`
        ${view.description
          ? html`<div class="held-reason">${view.description}</div>`
          : nothing}
        ${fold(
          "command",
          lineCount(view.command),
          copyable(html`<pre class="held-command">${view.command}</pre>`),
        )}
        ${view.cwd
          ? html`<div class="held-line">
            <span class="muted">in</span> <code>${view.cwd}</code>
          </div>`
          : nothing}
        ${view.network
          ? html`
            <div class="held-line">
              <span class="muted">Wants network access to</span>
              <code>${view.network}</code>
            </div>
          `
          : nothing}
      `;
    case "edit":
      return html`${
        view.files.map((file, index) =>
          fileDiff(
            file,
            (lines, content) => fold(`file${index}`, lines, content),
          )
        )
      }`;
    case "write":
      return html`
        <div class="diff-path">
          <code>${view.path}</code>
          <span class="muted">${lineCount(view.content)} lines</span>
        </div>
        ${fold(
          "content",
          lineCount(view.content),
          copyable(html`<pre class="held-input">${view.content}</pre>`),
        )}
      `;
    case "lookup":
      return html`
        <div class="held-line">
          <span class="muted">${view.verb}</span> <code>${view.target}</code>
        </div>
      `;
    case "plan":
      return fold(
        "plan",
        lineCount(view.plan),
        markdown(view.plan, undefined, "md held-plan"),
      );
    case "questions":
      return questionsView(act, view.questions, context);
    case "permissions":
      return html`
        <ul class="held-permissions">
          ${view.network === null ? nothing : html`
            <li>
              Network access: <strong>${view.network ? "on" : "off"}</strong>
            </li>
          `}
          ${view.read.map((path) =>
            html`<li><span class="muted">Read</span> <code>${path}</code></li>`
          )}
          ${view.write.map((path) =>
            html`<li><span class="muted">Write</span> <code>${path}</code></li>`
          )}
        </ul>
        ${view.cwd
          ? html`<div class="held-line">
            <span class="muted">in</span> <code>${view.cwd}</code>
          </div>`
          : nothing}
        <div class="held-hint">Granted for this turn only.</div>
      `;
    case "panel":
      // Drawn by the card itself, with what its Send would send.
      return html`${nothing}`;
    case "elicitation":
      return html`
        <div class="held-message">${view.message}</div>
        ${view.url
          ? html`
            <div class="held-line">
              <a href="${view.url}" target="_blank" rel="noopener noreferrer"
              >${view.url}</a>
            </div>
          `
          : html`<div class="held-hint">
            Accepting sends back an empty form: helm has no form of its own to
            fill in yet.
          </div>`}
      `;
    case "tool":
      return view.server
        ? html`
          <div class="held-line">
            <span class="muted">MCP server</span> <code>${view.server}</code>
            <span class="muted">tool</span> <code>${view.tool}</code>
          </div>
        `
        : nothing;
  }
}

/**
 * Long content starts folded to its first lines, with a button to show
 * all of it: nothing is cut off without a way to see it.
 */
function collapsible(
  key: string,
  lines: number,
  content: TemplateResult,
  context: HeldCardContext,
): TemplateResult {
  if (lines <= COLLAPSE_LINES) return content;
  const open = context.expanded.has(key);
  return html`
    <div class="clamp ${open ? "open" : ""}">${content}</div>
    <button class="plain small clamp-toggle" @click="${() =>
      context.toggle(key)}">
      ${open ? "Show less" : `Show all ${lines} lines`}
    </button>
  `;
}

const CHANGE_LABEL: Record<FileDiff["change"], string> = {
  update: "",
  add: "new file",
  delete: "deleted",
};

function fileDiff(
  file: FileDiff,
  fold: (lines: number, content: TemplateResult) => TemplateResult,
): TemplateResult {
  const lines: (DiffLine | PatchLine)[] = file.lines ?? file.patch ?? [];
  const added = lines.filter((line) => line.op === "+").length;
  const removed = lines.filter((line) => line.op === "-").length;
  return html`
    <div class="diff-file">
      <div class="diff-path">
        <code>${file.path}</code>
        ${file.moveTo
          ? html`<span class="muted">to</span> <code>${file.moveTo}</code>`
          : nothing}
        ${CHANGE_LABEL[file.change]
          ? html`<span class="badge">${CHANGE_LABEL[file.change]}</span>`
          : nothing}
        <span class="diff-stat">
          <span class="add">+${added}</span>
          <span class="del">−${removed}</span>
        </span>
      </div>
      ${fold(
        lines.length,
        html`<div class="diff">${
          lines.map((line) =>
            html`
              <div
                class="dl ${OP_CLASS[line.op]}"><span class="sign">${OP_SIGN[
                  line.op
                ]}</span><span class="text">${line.text}</span></div>
            `
          )
        }</div>`,
      )}
      ${file.extra.length > 0 ? tree(file.extra) : nothing}
    </div>
  `;
}

const OP_CLASS: Record<PatchLine["op"], string> = {
  "=": "same",
  "-": "del",
  "+": "add",
  "@": "hunk",
  "~": "other",
};

const OP_SIGN: Record<PatchLine["op"], string> = {
  "=": " ",
  "-": "−",
  "+": "+",
  "@": "",
  "~": "",
};

/**
 * The agent's questions, one at a time when there are several, with tabs to
 * go between them. Each can be answered, asked about, or left; the card
 * sends whatever stands when the human presses Send.
 */
function questionsView(
  act: HeldAct,
  asked: Question[],
  context: HeldCardContext,
): TemplateResult {
  const entered = questionDrafts(act.id, asked, context.draft);
  const many = asked.length > 1;
  const saved = Number(context.draft(questionKey.step(act.id)) ?? 0);
  const step = Number.isInteger(saved)
    ? Math.min(Math.max(saved, 0), asked.length - 1)
    : 0;
  const go = (index: number) => {
    context.setDraft(questionKey.step(act.id), String(index));
    context.refresh();
  };
  const changed = (event: Event) => {
    const field = event.target as HTMLInputElement;
    // Picking the one answer to a question moves on to the next one.
    if (
      event.type === "change" && field.type === "radio" && many &&
      step < asked.length - 1
    ) {
      go(step + 1);
    } else context.refresh();
  };
  const mark = { answered: icon("check"), asking: "?", open: "" };
  return html`
    <div class="questions" @input="${changed}" @change="${changed}">
      ${many
        ? html`
          <div class="question-tabs" role="tablist">
            ${asked.map((question, index) => {
              const state = questionState(entered[index]);
              return html`
                <button
                  class="pill question-tab ${state} ${index === step
                    ? "current"
                    : ""}"
                  role="tab"
                  aria-selected="${index === step}"
                  title="${question.question}"
                  @click="${() => go(index)}"
                >
                  ${index + 1}. ${question.header ?? "Question"}
                  ${mark[state]
                    ? html`<span class="question-mark">${mark[state]}</span>`
                    : nothing}
                </button>
              `;
            })}
          </div>
        `
        : nothing}
      ${asked.map((question, index) =>
        questionView(act, question, index, many && index !== step)
      )}
      ${many
        ? html`
          <div class="question-nav">
            <button
              class="plain"
              ?disabled="${step === 0}"
              @click="${() => go(step - 1)}"
            >← Back</button>
            <span class="muted">${step + 1} of ${asked.length}</span>
            <button
              class="plain"
              ?disabled="${step === asked.length - 1}"
              @click="${() => go(step + 1)}"
            >Next →</button>
          </div>
        `
        : nothing}
    </div>
  `;
}

function questionView(
  act: HeldAct,
  question: Question,
  index: number,
  hidden: boolean,
): TemplateResult {
  return html`
    <fieldset
      class="question"
      data-question="${question.question}"
      ?hidden="${hidden}"
    >
      <legend>
        ${question.header
          ? html`<span class="badge">${question.header}</span>`
          : nothing}
        ${question.question}
      </legend>
      <div class="held-hint">
        ${question.multiSelect ? "Choose any" : "Choose one"}, write your own,
        or ask about it
      </div>
      <div class="choices">
        ${question.options.map((option) =>
          html`
            <label class="choice">
              <input
                type="${question.multiSelect ? "checkbox" : "radio"}"
                name="q${act.id}-${index}"
                data-draft="${questionKey.option(act.id, index, option.label)}"
                value="${option.label}"
              >
              <span class="choice-label">${option.label}</span>
              ${option.description
                ? html`<span class="choice-description">${option.description}</span>`
                : nothing}
              ${option.extra.length > 0 ? tree(option.extra) : nothing}
            </label>
          `
        )}
      </div>
      <input
        class="other"
        data-draft="${questionKey.other(act.id, index)}"
        placeholder="Other…"
        aria-label="Other answer"
        autocomplete="off"
      >
      <input
        class="ask"
        data-draft="${questionKey.ask(act.id, index)}"
        placeholder="Not sure? Ask the agent about this question…"
        aria-label="Ask about this question"
        autocomplete="off"
      >
      ${question.extra.length > 0 ? tree(question.extra) : nothing}
    </fieldset>
  `;
}

/** The key in `expanded` that shows a panel full screen. */
export const fullScreenKey = (panelId: string) => `fullscreen:${panelId}`;

/** helm's button that shows a panel full screen, or back in place. */
export function fullScreenButton(
  panelId: string,
  expanded: ReadonlySet<string>,
  toggle: (key: string) => void,
): TemplateResult {
  const on = expanded.has(fullScreenKey(panelId));
  return html`
    <button
      class="plain panel-fullscreen-toggle"
      @click="${() => toggle(fullScreenKey(panelId))}"
    >${on ? "Exit full screen" : "Full screen"}</button>
  `;
}

/** The draft key what a panel's page offers is kept under, until it goes. */
export const panelDraft = (actId: string) => `held:${actId}:offer`;

/** The key in `expanded` that shows a panel's whole offer, unfolded. */
export const offerOpenKey = (panelId: string) => `offer-open:${panelId}`;

/**
 * What a panel's page offers to send, in helm's own drawing, and what
 * helm's Send would do with it and the user's words (`panel-offer.ts`).
 * The human reads the value here, outside the frame, and the one Send
 * sends what is drawn here: the panel's script is the agent's.
 */
export function panelOffer(
  panelId: string,
  context: Pick<HeldCardContext, "draft" | "expanded" | "toggle">,
  words: string,
  fallback: string,
): { preview: TemplateResult; says: TemplateResult; state: SendState } {
  const shown = parseShown(context.draft(panelDraft(panelId)));
  const state = sendState(shown, words, fallback);
  // A page that sends by itself: no value to read and send, only a quiet
  // word on where its last change stands. The page shows the value.
  if (shown?.auto) {
    const said = autoSays(shown.auto);
    return {
      preview: html`${nothing}`,
      says: said
        ? html`
          <div
            class="held-hint offer-says auto-status ${shown.auto}"
            role="status"
            title="This page sends your changes to the agent by itself, a moment after you make them"
          >${said}</div>
        `
        : html`${nothing}`,
      state,
    };
  }
  const lines = shown?.offer.data === undefined
    ? []
    : offerLines(shown.offer.data);
  const open = context.expanded.has(offerOpenKey(panelId));
  // Nothing is drawn until the page gives a value it calls ready: a page
  // that only shows something (a camera, a chart) has no line of helm's
  // under it, and one not ready yet has only its reason, beside Send.
  const preview = lines.length === 0 || shown?.offer.missing
    ? html`${nothing}`
    : html`
      <div
        class="panel-offer ${open ? "open" : ""}"
        data-offer="${panelId}"
      >
        <div class="held-label">
          ${shown?.sent ? "Sent; can be sent again" : "To send"}
        </div>
        ${lines.length > 0
          ? html`
            <div class="offer-lines">
              ${lines.map((each) =>
                html`
                  <div
                    class="offer-line">${each.key !== undefined
                      ? html`
                        <span class="kv-key">${each.key}</span>
                      `
                      : nothing}<span class="offer-value">${each
                      .text}</span></div>
                `
              )}
            </div>
            ${folds(lines)
              ? html`
                <button
                  class="plain small clamp-toggle offer-toggle"
                  aria-expanded="${open}"
                  @click="${() => context.toggle(offerOpenKey(panelId))}"
                >${open ? "Show less" : "Show all"}</button>
              `
              : nothing}
          `
          : nothing}
      </div>
    `;
  const says = state.says
    ? html`<div class="held-hint offer-says" role="status">${state.says}</div>`
    : html`${nothing}`;
  return { preview, says, state };
}

/**
 * An agent's panel: its page in a sandboxed frame (`src/web/panel-page.ts`),
 * and below it, in helm's own drawing, what the page offers to send.
 */
function panelView(
  act: HeldAct,
  offer: { preview: TemplateResult; says: TemplateResult },
): TemplateResult {
  return html`
    <iframe
      class="panel-frame"
      src="/panel/${encodeURIComponent(act.id)}"
      sandbox="allow-scripts"
      data-panel="${act.id}"
      title="Panel made by the agent"
    ></iframe>
    ${offer.preview} ${offer.says}
  `;
}

/** Key/value rows, nested. */
export function tree(nodes: TreeNode[]): TemplateResult {
  return html`<div class="kv">${nodes.map(treeRow)}</div>`;
}

function treeRow(node: TreeNode): TemplateResult {
  if (node.kind === "group") {
    return html`
      <div class="kv-row group">
        <span class="kv-key">${node.key}</span>
        ${node.children.length === 0
          ? html`<span class="kv-value muted">${node.empty}</span>`
          : tree(node.children)}
      </div>
    `;
  }
  return html`
    <div class="kv-row">
      <span class="kv-key">${node.key}</span>
      ${node.text === ""
        ? html`<span class="kv-value muted">(empty)</span>`
        : node.multiline
        ? html`<pre class="kv-value">${node.text}</pre>`
        : html`<span class="kv-value">${node.text}</span>`}
    </div>
  `;
}

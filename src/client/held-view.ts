/**
 * A held act's card: the request drawn as what it is (a command, a diff, a
 * plan, a question), every key of its input shown, the raw input a click
 * away, and buttons that say what they do. How an answer is sent is the
 * page's: this only draws.
 */

import { html, nothing, type TemplateResult } from "lit";
import { unsafeHTML } from "lit/directives/unsafe-html.js";
import type { HeldAct } from "../host/types.ts";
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
  type TreeNode,
} from "./held-model.ts";
import { renderMarkdown } from "./markdown.ts";
import { copyable } from "./copy.ts";

export interface HeldCardContext {
  /** An answer to this act is on its way. */
  busy: boolean;
  /** Which collapsed parts the human opened, by key. */
  expanded: ReadonlySet<string>;
  toggle(key: string): void;
  answer(decision: "allow" | "deny", card: HTMLElement): void;
}

/** "Needs you: run `npm test`", for the rail and the session header. */
export function needsView(
  needs: NeedsLabel & { more?: number },
): TemplateResult {
  return html`Needs you: ${needs.text}${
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
      class="held kind-${view.kind}"
      tabindex="0"
      data-held="${act.id}"
      aria-label="${heldTitle(act)}"
      @keydown="${keydown}"
    >
      <div class="held-head">
        <strong>${heldTitle(act)}</strong>
        ${act.agentId ? html`<span class="badge">sub-agent</span>` : nothing}
        <span class="held-tool" title="Tool">${act.toolName}</span>
      </div>
      ${act.reason && act.reason !== said
        ? html`<div class="held-reason">${act.reason}</div>`
        : nothing}
      ${body(act, view, context)}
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
      <div class="held-actions">
        <input
          class="held-note"
          data-draft="held:${act.id}:note"
          placeholder="Note to the agent (optional)"
          autocomplete="off"
        >
        <button
          class="held-deny"
          ?disabled="${context.busy}"
          @click="${(event: Event) => context.answer("deny", card(event))}"
        >${buttons.deny}</button>
        <button
          class="primary held-allow"
          ?disabled="${context.busy}"
          @click="${(event: Event) => context.answer("allow", card(event))}"
        >${buttons.allow}</button>
      </div>
    </section>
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
        html`<div class="md held-plan">${
          unsafeHTML(renderMarkdown(view.plan))
        }</div>`,
      );
    case "questions":
      return html`${
        view.questions.map((question, index) =>
          questionView(act, question, index)
        )
      }`;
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
    <button class="plain clamp-toggle" @click="${() => context.toggle(key)}">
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

function questionView(
  act: HeldAct,
  question: Question,
  index: number,
): TemplateResult {
  return html`
    <fieldset class="question" data-question="${question.question}">
      <legend>
        ${question.header
          ? html`<span class="badge">${question.header}</span>`
          : nothing}
        ${question.question}
      </legend>
      <div class="held-hint">
        ${question.multiSelect ? "Choose any" : "Choose one"}, or write your own
      </div>
      <div class="choices">
        ${question.options.map((option) =>
          html`
            <label class="choice">
              <input
                type="${question.multiSelect ? "checkbox" : "radio"}"
                name="q${act.id}-${index}"
                data-draft="held:${act.id}:${index}:${option.label}"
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
        data-draft="held:${act.id}:${index}:other text"
        placeholder="Other…"
        aria-label="Other answer"
      >
      ${question.extra.length > 0 ? tree(question.extra) : nothing}
    </fieldset>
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

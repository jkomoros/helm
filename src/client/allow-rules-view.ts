/**
 * The Allowed commands page (`#/allowed`): the rules "Always allow…" saved
 * for Codex and Antigravity shell commands, each with its Remove.
 */

import { html, type TemplateResult } from "lit";
import type { AllowRule } from "../host/allow-rules.ts";
import { PROVIDERS } from "../host/providers.ts";

export interface AllowRulesContext {
  remove(rule: AllowRule): void;
  /** Rules whose removal is on its way. */
  busy: ReadonlySet<string>;
}

export function allowRulesPage(
  rules: readonly AllowRule[],
  context: AllowRulesContext,
): TemplateResult {
  return html`
    <main class="pane allowed">
      <header class="pane-head">
        <a class="back" href="#">Sessions</a>
        <h1>Allowed commands</h1>
        <span class="muted">${rules.length} ${rules.length === 1
          ? "rule"
          : "rules"}</span>
      </header>
      <div class="allowed-body">
        <p class="muted">
          A Codex or Antigravity session runs a shell command that begins with
          one of these without asking you. Every part of the command, between
          <code>&&</code>, <code>;</code> and <code>|</code>, must begin so or
          be a <code>cd</code>; one with <code>$(…)</code>, a variable or a
          redirection to a file is still asked about. Each one allowed is noted
          in its session's log. Add one with Always allow… on a request.
          Claude sessions keep Claude's own permission rules.
        </p>
        ${rules.length === 0
          ? html`<p class="muted allowed-empty">No rules yet.</p>`
          : html`
            <ul class="allowed-list">
              ${rules.map((rule) =>
                html`
                  <li class="allowed-rule">
                    <code class="allowed-prefix">${rule.prefix}</code>
                    <span class="muted">
                      ${PROVIDERS[rule.provider]?.label ??
                        rule.provider}${rule.directory
                        ? html`
                          · in <code>${rule.directory}</code>
                        `
                        : " · anywhere"} · ${new Date(rule.createdAt)
                        .toLocaleDateString()}
                    </span>
                    <button
                      class="allowed-remove"
                      ?disabled="${context.busy.has(rule.id)}"
                      @click="${() => context.remove(rule)}"
                    >Remove</button>
                  </li>
                `
              )}
            </ul>
          `}
      </div>
    </main>
  `;
}

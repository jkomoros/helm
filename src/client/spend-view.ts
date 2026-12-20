/**
 * Quota spend (24h) (docs/spend.md): which sessions and families spent each
 * provider's quota over the last day, what started the turns that spent it,
 * and the patterns that look like waste, with Stop, Park and Open on each
 * session. The figures are the host's (`HostApi.burn`); each action is a
 * command the page sends as the user's.
 */

import { html, nothing, type TemplateResult } from "lit";
import { icon } from "./icons.ts";
import type { SessionRecord } from "../host/types.ts";
import { PROVIDERS } from "../host/providers.ts";
import type {
  BurnReport,
  BurnRow,
  ProviderBurn,
  Starter,
} from "../host/spend-types.ts";

/** What started the turns, as the panel names it, in the order shown. */
export const STARTER_LABEL: Record<Starter, string> = {
  you: "you",
  agent: "agents",
  restart: "restarts",
  wake: "wake-ups",
  dream: "dreams",
  api: "API",
  helm: "helm",
};
const STARTERS = Object.keys(STARTER_LABEL) as Starter[];

export interface SpendActions {
  open(sessionId: string): void;
  stop(sessionId: string): void;
  park(session: SessionRecord): void;
  refresh(): void;
  close(): void;
}

/** "38%", "<1%". */
export function pct(fraction: number): string {
  const value = Math.round(fraction * 100);
  return value === 0 && fraction > 0 ? "<1%" : `${value}%`;
}

/** "12M", "830k": weighted tokens. */
export function tokens(burn: number): string {
  if (burn >= 1_000_000) return `${(burn / 1_000_000).toFixed(1)}M`;
  if (burn >= 1_000) return `${Math.round(burn / 1_000)}k`;
  return `${burn}`;
}

/** The starters of a provider's spend, biggest first, those under 1% left out. */
export function starterParts(
  byStarter: Partial<Record<Starter, number>>,
  total: number,
): { starter: Starter; share: number }[] {
  if (total <= 0) return [];
  return STARTERS.map((starter) => ({
    starter,
    share: (byStarter[starter] ?? 0) / total,
  })).filter((part) => part.share >= 0.01).sort((a, b) => b.share - a.share);
}

/** What a row's figure says: its share, and its part of a week if known. */
export function rowFigure(row: BurnRow): string {
  return row.week !== null && row.week >= 0.005
    ? `${pct(row.share)} · ~${pct(row.week)} of a week`
    : pct(row.share);
}

function working(session: SessionRecord | undefined): boolean {
  return session?.status === "working" || session?.status === "waiting";
}

function sessionRow(
  row: BurnRow,
  sessions: ReadonlyMap<string, SessionRecord>,
  actions: SpendActions,
): TemplateResult {
  const session = sessions.get(row.sessionId);
  const restart = row.byStarter.restart ?? 0;
  return html`
    <li class="running-row">
      <div class="running-line">
        <span class="dot ${session?.status ?? row.status}"></span>
        <a class="running-title" href="#/s/${row.sessionId}"
          @click="${() => actions.close()}">${row.title}</a>
        <span class="running-status">${rowFigure(row)}</span>
      </div>
      <div class="running-line running-detail">
        <span class="running-what">${[
          row.model,
          `${tokens(row.burn)} tokens`,
          restart / row.burn >= 0.2
            ? `${pct(restart / row.burn)} after restarts`
            : null,
        ].filter(Boolean).join(" · ")}</span>
      </div>
      ${session && !session.archived
        ? html`
          <div class="running-actions">
            ${working(session)
              ? html`
                <button type="button" class="plain small flush danger stop"
                  @click="${() => actions.stop(session.id)}">Stop</button>
              `
              : nothing}
            ${session.parked ? nothing : html`
              <button type="button" class="plain"
                title="Park it: out of Needs you until something new"
                @click="${() => actions.park(session)}">Park</button>
            `}
            <button type="button" class="plain"
              @click="${() => actions.open(session.id)}">Open</button>
          </div>
        `
        : nothing}
    </li>
  `;
}

function familyRow(row: BurnRow, actions: SpendActions): TemplateResult {
  return html`
    <li class="spend-family">
      <a class="running-title" href="#/s/${row.sessionId}"
        @click="${() => actions.close()}">${row.title}</a>
      <span class="running-status">${row.sessions} ${row.sessions === 1
        ? "session"
        : "sessions"} · ${rowFigure(row)}</span>
    </li>
  `;
}

function providerView(
  provider: ProviderBurn,
  label: string,
  sessions: ReadonlyMap<string, SessionRecord>,
  actions: SpendActions,
): TemplateResult {
  const parts = starterParts(provider.byStarter, provider.burn);
  return html`
    <section class="spend-provider">
      <h2>${label}<span class="spend-total">${provider.week !== null
        ? ` · ~${pct(provider.week)} of an account's week`
        : ""} · ${tokens(provider.burn)} tokens</span></h2>
      <p class="spend-starters" title="What started the turns that spent it">
        Started by ${parts.map((part, i) =>
          html`${i > 0 ? " · " : ""}<span class="${
            part.starter ===
                "restart" && part.share >= 0.2
              ? "spend-hot"
              : ""
          }">${STARTER_LABEL[part.starter]} ${pct(part.share)}</span>`
        )}
      </p>
      ${provider.flags.length > 0
        ? html`<ul class="spend-flags">${
          provider.flags.map((flag) =>
            html`<li>${icon("warning")} ${
              flag.sessionId
                ? html`
                  <a href="#/s/${flag.sessionId}"
                    @click="${() => actions.close()}">${flag.text}</a>
                `
                : flag.text
            }</li>`
          )
        }</ul>`
        : nothing}
      <h3>Families</h3>
      <ol class="spend-families">
        ${provider.families.map((row) => familyRow(row, actions))}
      </ol>
      <h3>Sessions</h3>
      <ol class="running-list">
        ${provider.sessions.map((row) => sessionRow(row, sessions, actions))}
      </ol>
    </section>
  `;
}

/** The panel, over the page. */
export function spendPanel(
  report: BurnReport | null,
  labels: ReadonlyMap<string, string>,
  sessions: ReadonlyMap<string, SessionRecord>,
  actions: SpendActions,
): TemplateResult {
  return html`
    <div class="overlay feedback-overlay" @click="${(event: Event) => {
      if (event.target === event.currentTarget) actions.close();
    }}">
      <section class="feedback running-panel spend-panel" role="dialog"
        aria-label="Quota spend (24h)">
        <header class="running-head">
          <h1>Quota spend (24h)</h1>
          <span>
            <button type="button" class="plain" ?disabled="${report === null}"
              @click="${actions.refresh}">Refresh</button>
            <button type="button" class="plain" aria-label="Close"
              @click="${actions.close}">${icon("x")}</button>
          </span>
        </header>
        <p class="muted">
          The last 24 hours, in weighted tokens. “Of a week” shares out how
          much each account's weekly usage climbed among the sessions on it.
        </p>
        <div class="spend-body">
          ${report === null
            ? html`<p class="muted">Adding it up…</p>`
            : report.providers.length === 0
            ? html`<p class="muted">Nothing was spent in the last day.</p>`
            : report.providers.map((provider) =>
              providerView(
                provider,
                labels.get(provider.provider) ??
                  PROVIDERS[provider.provider]?.label ?? provider.provider,
                sessions,
                actions,
              )
            )}
        </div>
      </section>
    </div>
  `;
}

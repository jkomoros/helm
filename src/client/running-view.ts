/**
 * The Running panel: one place to see what is at work across every session
 * and to stop it. A row for each session working, running something in the
 * background, using a noticeable share of the CPU (`host/load.ts`), or held
 * by quiet (`docs/quiet.md`); with what it runs and how hard, and Stop,
 * Interrupt…, Park and Open. Over them, stopping every heavy command at once,
 * or every turn. Only the user's page drives it: each action is a command
 * the page sends as the user's.
 */

import { html, nothing, type TemplateResult } from "lit";
import { icon } from "./icons.ts";
import type {
  LoadStatus,
  QuietStatus,
  SessionLoad,
  SessionRecord,
} from "../host/types.ts";
import { chipTitle, duration, memory, percent } from "./load.ts";
import { clockTime, heldFor } from "./quiet-view.ts";

/** What "Stop all heavy work" says to each session it stops. */
export const HEAVY_NOTE =
  "Stop the heavy command you were running (a build or a test run), and " +
  "do not start it or another again until I say so.";

export interface RunningRow {
  session: SessionRecord;
  /** Its turn is running, and can be stopped. */
  turn: boolean;
  load: SessionLoad | null;
  /** What quiet holds of it: "xcodebuild"; null when nothing. */
  held: string | null;
}

function working(session: SessionRecord): boolean {
  return session.status === "working" || session.status === "waiting";
}

/** The sessions worth a row, heaviest first, then those working. */
export function runningRows(
  sessions: Iterable<SessionRecord>,
  load: LoadStatus | null,
  quiet: QuietStatus,
): RunningRow[] {
  const rows: RunningRow[] = [];
  for (const session of sessions) {
    if (session.archived) continue;
    const used = load?.sessions.find((each) => each.sessionId === session.id) ??
      null;
    const held = heldFor(quiet, session.id);
    const turn = working(session);
    const noticed = used !== null && (used.heavy || used.cpu >= 5);
    if (!turn && !noticed && !held && session.running.length === 0) {
      continue;
    }
    rows.push({ session, turn, load: noticed ? used : null, held });
  }
  const weight = (row: RunningRow) =>
    (row.load?.heavy ? 1e6 : 0) + (row.held ? 1e5 : 0) +
    (row.turn ? 1e4 : 0) + (row.load?.cpu ?? 0);
  return rows.sort((a, b) => weight(b) - weight(a));
}

/**
 * The rows "Stop all heavy work" stops: a turn running a heavy command, or
 * one quiet holds a build of.
 */
export function heavyRows(rows: RunningRow[]): RunningRow[] {
  return rows.filter((row) => row.turn && (row.load?.heavy || row.held));
}

export interface RunningActions {
  open(sessionId: string): void;
  stop(sessionId: string): void;
  interruptWith(sessionId: string): void;
  park(session: SessionRecord): void;
  stopHeavy(rows: RunningRow[]): void;
  stopAll(rows: RunningRow[]): void;
  close(): void;
}

const STATUS: Record<SessionRecord["status"], string> = {
  working: "Working",
  waiting: "Waiting on you",
  listening: "Listening",
  idle: "Idle",
  error: "Error",
};

function rowView(row: RunningRow, actions: RunningActions): TemplateResult {
  const { session, load, held } = row;
  const what = load
    ? html`
      <span class="running-what" title="${chipTitle(load)}">
            ${load.command ?? load.label ?? "its agent"}</span>
      <span class="running-cpu ${load.heavy ? "heavy" : ""}">${percent(
        load.cpu,
      )}${load.seconds !== undefined
        ? ` · ${duration(load.seconds)}`
        : ""}</span>
    `
    : session.running.length > 0
    ? html`<span class="running-what" title="${session.running.join("\n")}">
      ${session.running[0]}${
      session.running.length > 1 ? ` +${session.running.length - 1}` : ""
    }</span>`
    : nothing;
  return html`
    <li class="running-row">
      <div class="running-line">
        <span class="dot ${session.status}"></span>
        <a class="running-title" href="#/s/${session.id}"
          @click="${() => actions.close()}">${session.title}</a>
        <span class="running-status">${STATUS[session.status]}${session.parked
          ? " · parked"
          : ""}</span>
      </div>
      ${what === nothing && !held ? nothing : html`
        <div class="running-line running-detail">
          ${what} ${held
            ? html`<span class="running-held" title="Quiet has paused it until the demo ends">
              Held by quiet: ${held}</span>`
            : nothing}
        </div>
      `}
      <div class="running-actions">
        ${row.turn
          ? html`
            <button type="button" class="plain small flush danger stop"
              @click="${() => actions.stop(session.id)}">Stop</button>
            <button type="button" class="plain small flush"
              @click="${() => actions.interruptWith(session.id)}"
            >Interrupt…</button>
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
    </li>
  `;
}

/** The panel, over the page. */
export function runningPanel(
  rows: RunningRow[],
  load: LoadStatus | null,
  quiet: QuietStatus,
  actions: RunningActions,
): TemplateResult {
  const heavy = heavyRows(rows);
  const turns = rows.filter((row) => row.turn);
  const agents = load?.sessions.reduce((sum, each) => sum + each.cpu, 0) ?? 0;
  const heldCount = quiet.held?.length ?? 0;
  return html`
    <div class="overlay feedback-overlay" @click="${(event: Event) => {
      if (event.target === event.currentTarget) actions.close();
    }}">
      <section class="feedback running-panel" role="dialog"
        aria-label="Running">
        <header class="running-head">
          <h1>Running</h1>
          <button type="button" class="plain" aria-label="Close"
            @click="${actions.close}">${icon("x")}</button>
        </header>
        ${load
          ? html`<p class="running-cpu-line">
            CPU: helm ${percent(load.helm.cpu)} (${memory(load.helm.rss)})
            · agents ${percent(agents)}
          </p>`
          : nothing}
        ${quiet.demo
          ? html`<p class="running-quiet" role="status">
            Quiet until ${clockTime(quiet.demo.until)}: agents' new work
            waits${
            heldCount > 0
              ? html`, and ${heldCount} ${
                heldCount === 1 ? "build is" : "builds are"
              } paused`
              : nothing
          }.
          </p>`
          : nothing}
        <div class="running-all">
          <button type="button" class="danger stop"
            ?disabled="${heavy.length === 0}"
            title="Interrupt every session running a heavy command, and tell it to wait"
            @click="${() => actions.stopHeavy(heavy)}"
          >Stop all heavy work${heavy.length > 0
            ? ` (${heavy.length})`
            : ""}</button>
          <button type="button" class="plain"
            ?disabled="${turns.length === 0}"
            @click="${() => actions.stopAll(turns)}"
          >Stop all turns${turns.length > 0
            ? ` (${turns.length})`
            : ""}</button>
        </div>
        ${rows.length === 0
          ? html`<p class="muted">Nothing is running.</p>`
          : html`<ol class="running-list">
            ${rows.map((row) => rowView(row, actions))}
          </ol>`}
      </section>
    </div>
  `;
}

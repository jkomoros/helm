/**
 * Quiet mode on the page (docs/quiet.md): the banner that says helm is
 * keeping still, and the sheet the user starts a demo's quiet from.
 */

import { html, nothing, type TemplateResult } from "lit";
import type { QuietStatus, SessionRecord } from "../host/types.ts";

export const NOT_QUIET: QuietStatus = { demo: null, lowBattery: null };

/** "15:30", as the user's clock shows it. */
export function clockTime(ms: number): string {
  return new Date(ms).toLocaleTimeString([], {
    hour: "numeric",
    minute: "2-digit",
  });
}

/**
 * The next moment a time of day ("15:30") comes round: today if it is still
 * to come, else tomorrow. Null for what is no time.
 */
export function nextAt(time: string, now: number): number | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec(time.trim());
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours > 23 || minutes > 59) return null;
  const at = new Date(now);
  at.setHours(hours, minutes, 0, 0);
  if (at.getTime() <= now) at.setDate(at.getDate() + 1);
  return at.getTime();
}

/** "HH:MM" for a time input, `minutes` from now, on a five-minute step. */
export function timeInput(now: number, minutes: number): string {
  const at = new Date(now + minutes * 60_000);
  at.setMinutes(Math.ceil(at.getMinutes() / 5) * 5, 0, 0);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(at.getHours())}:${pad(at.getMinutes())}`;
}

/** What is at work now, that quiet would let run unless stopped. */
export function atWork(sessions: Iterable<SessionRecord>): {
  turns: SessionRecord[];
  background: number;
} {
  const turns: SessionRecord[] = [];
  let background = 0;
  for (const session of sessions) {
    if (session.archived) continue;
    if (session.status === "working") turns.push(session);
    background += session.running.length;
  }
  return { turns, background };
}

/** What the demo holds of one session's builds, for its row: "xcodebuild". */
export function heldFor(quiet: QuietStatus, sessionId: string): string | null {
  const held = (quiet.held ?? []).filter((each) =>
    each.sessionId === sessionId
  );
  if (held.length === 0) return null;
  return [...new Set(held.map((each) => each.what))].join(", ");
}

/**
 * How loud the banner is, by how near quiet's next edge is: the user's
 * `until`, or once that has passed, the end of the grace. When quiet ends
 * everything it held goes on at once, so the user must not miss it.
 * - `calm`: more than 10 minutes left;
 * - `soon`: 10 minutes or less, in the accent colour;
 * - `near`: 5 minutes or less, larger, with a live countdown;
 * - `imminent`: the last minute, pulsing.
 * "Demo over?" (past `until`) is at least `near`.
 */
export type QuietStage = "calm" | "soon" | "near" | "imminent";

export interface QuietPhase {
  /** Past the user's `until`, in the grace. */
  over: boolean;
  /** Until the next edge, ms, never below 0. */
  left: number;
  stage: QuietStage;
}

export const SOON_MS = 10 * 60_000;
export const NEAR_MS = 5 * 60_000;
export const IMMINENT_MS = 60_000;

export function quietPhase(
  demo: { until: number; endsAt: number },
  now: number,
): QuietPhase {
  const over = now >= demo.until;
  const left = Math.max(0, (over ? demo.endsAt : demo.until) - now);
  const stage: QuietStage = left <= IMMINENT_MS
    ? "imminent"
    : left <= NEAR_MS || over
    ? "near"
    : left <= SOON_MS
    ? "soon"
    : "calm";
  return { over, left, stage };
}

/** "4:07", or "1:04:07" past an hour: a countdown's face. */
export function countdown(ms: number): string {
  const total = Math.ceil(Math.max(0, ms) / 1000);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = String(total % 60).padStart(2, "0");
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, "0")}:${seconds}`
    : `${minutes}:${seconds}`;
}

/** What quiet holds that goes on when it ends, as far as the page sees. */
export interface QuietHeld {
  /** Sessions parked on a wait helm keeps, and will wake. */
  sessions: number;
  /** Builds quiet suspended, which continue. */
  builds: number;
}

/**
 * Counts what waits to go on: every live session parked on a wait that is
 * not on the user or a usage limit, and the builds quiet has suspended.
 */
export function quietHeld(
  quiet: QuietStatus,
  sessions: Iterable<SessionRecord>,
): QuietHeld {
  let parked = 0;
  for (const session of sessions) {
    const wait = session.archived ? undefined : session.wait;
    if (wait && !wait.user && !wait.limit && !wait.network) parked++;
  }
  return { sessions: parked, builds: quiet.held?.length ?? 0 };
}

/** "6 sessions and 3 builds are waiting.", or "" for nothing. */
export function heldLine(held: QuietHeld): string {
  const parts: string[] = [];
  if (held.sessions > 0) {
    parts.push(
      `${held.sessions} ${held.sessions === 1 ? "session" : "sessions"}`,
    );
  }
  if (held.builds > 0) {
    parts.push(`${held.builds} ${held.builds === 1 ? "build" : "builds"}`);
  }
  if (parts.length === 0) return "";
  const one = held.sessions + held.builds === 1;
  return `${parts.join(" and ")} ${one ? "is" : "are"} waiting.`;
}

/**
 * The two system notifications a demo's end gets, the one exception to
 * quiet's silence: five minutes before `until`, and at `until` ("Demo
 * over?"). Each with the moment it is due; the Mac app and the browser
 * post them (src/client/quiet-alerts.ts).
 */
export interface QuietAlert {
  id: "quiet-soon" | "quiet-over";
  at: number;
  title: string;
  body: string;
}

export function quietAlerts(
  demo: { until: number; endsAt: number },
): QuietAlert[] {
  return [
    {
      id: "quiet-soon",
      at: demo.until - NEAR_MS,
      title: "Quiet ends in 5 minutes",
      body: `At ${clockTime(demo.until)} the sessions, wakes and builds ` +
        "quiet held go on. Snooze to keep it quiet.",
    },
    {
      id: "quiet-over",
      at: demo.until,
      title: "Demo over?",
      body: `Quiet ends by itself at ${clockTime(demo.endsAt)}, and ` +
        "everything it held goes on. Snooze to keep it quiet.",
    },
  ];
}

export interface QuietBannerActions {
  end(): void;
  extend(minutes: number): void;
  disabled: boolean;
}

/** The line under the header while quiet holds; nothing otherwise. */
export function quietBanner(
  quiet: QuietStatus,
  held: QuietHeld,
  now: number,
  actions: QuietBannerActions,
): TemplateResult | typeof nothing {
  const { demo, lowBattery } = quiet;
  if (demo) {
    const { over, left, stage } = quietPhase(demo, now);
    const waiting = heldLine(held);
    // Louder as the end nears: bordered once it is soon, larger once near.
    const size = stage === "near" || stage === "imminent" ? "large" : "";
    const extend = stage === "calm" ? "plain" : size;
    const buttons = html`
      <div class="quiet-buttons">
        <button class="${extend}" ?disabled="${actions.disabled}"
          @click="${() => actions.extend(15)}">+15m</button>
        <button class="${extend}" ?disabled="${actions.disabled}"
          @click="${() => actions.extend(60)}">+1h</button>
        <button class="${over || stage !== "calm"
          ? "primary"
          : "plain"} ${size}"
          ?disabled="${actions.disabled}"
          @click="${actions.end}">${stage === "calm"
            ? "End"
            : "End now"}</button>
      </div>
    `;
    if (stage === "calm") {
      return html`
        <span>Quiet until ${clockTime(demo.until)}: no chimes, updates, tests
          or builds, and agents' new work waits. ${waiting}</span>
        ${buttons}
      `;
    }
    const head = over ? html`Demo over? Quiet ends in` : html`Quiet ends in`;
    const time = stage === "soon"
      ? html`<b>${Math.ceil(left / 60_000)} min</b>`
      : html`<b class="quiet-countdown" role="timer" aria-live="off">${
        countdown(left)
      }</b>`;
    return html`
      <span class="quiet-text">
        <span class="quiet-head">${head} ${time}</span>
        <span class="quiet-detail">${over
          ? `At ${clockTime(demo.endsAt)}`
          : `At ${clockTime(demo.until)}`} everything quiet held goes on.
          ${waiting}</span>
      </span>
      ${buttons}
    `;
  }
  if (lowBattery !== null) {
    return html`
      <span>Low battery (${lowBattery}%): updates and backups wait, and
        agents are told to defer heavy commands.</span>
    `;
  }
  return nothing;
}

export interface QuietSheetActions {
  start(until: number, stop: boolean): void;
  close(): void;
}

/** The sheet a demo's quiet is started from. */
export function quietSheet(
  sessions: Iterable<SessionRecord>,
  now: number,
  actions: QuietSheetActions,
): TemplateResult {
  const { turns, background } = atWork(sessions);
  const form = (event: Event) =>
    (event.currentTarget as HTMLElement).closest("form")!;
  const stopping = (element: HTMLFormElement) =>
    (element.elements.namedItem("stop") as HTMLInputElement | null)
      ?.checked ?? false;
  const preset = (minutes: number) => (event: Event) =>
    actions.start(now + minutes * 60_000, stopping(form(event)));
  return html`
    <div class="overlay feedback-overlay" @click="${(event: Event) => {
      if (event.target === event.currentTarget) actions.close();
    }}">
      <form class="feedback quiet-sheet" role="dialog"
        aria-label="Quiet for a demo"
        @submit="${(event: Event) => {
          event.preventDefault();
          const element = event.currentTarget as HTMLFormElement;
          const time = (element.elements.namedItem("until") as HTMLInputElement)
            .value;
          const until = nextAt(time, Date.now());
          if (until !== null) actions.start(until, stopping(element));
        }}">
        <h1>Quiet for a demo</h1>
        <p>No chimes, updates, tests or builds from helm. Agents' new work,
          wakes and heavy commands wait until it ends. Anything you type to
          runs as usual.</p>
        <div class="quiet-presets">
          <button type="button" class="plain" @click="${preset(30)}">
            30 minutes</button>
          <button type="button" class="plain" @click="${preset(60)}">
            1 hour</button>
          <button type="button" class="plain" @click="${preset(120)}">
            2 hours</button>
        </div>
        <label class="quiet-until">Until
          <input type="time" name="until" required
            value="${timeInput(now, 60)}">
          <button class="primary">Start</button>
        </label>
        ${turns.length > 0
          ? html`
            <label class="quiet-stop">
              <input type="checkbox" name="stop">
              Stop the ${turns.length} ${turns.length === 1
                ? "turn"
                : "turns"} working now
            </label>
          `
          : nothing}
        ${background > 0
          ? html`<p>${background} background ${
            background === 1 ? "command keeps" : "commands keep"
          } running.</p>`
          : nothing}
        <div class="quiet-actions">
          <button type="button" class="plain" @click="${actions.close}">
            Cancel</button>
        </div>
      </form>
    </div>
  `;
}

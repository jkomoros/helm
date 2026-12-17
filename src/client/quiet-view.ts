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

/** " 2 builds held.", for the banner; empty when none is. */
export function heldText(quiet: QuietStatus): string {
  const count = quiet.held?.length ?? 0;
  if (count === 0) return "";
  return ` ${count} ${count === 1 ? "build" : "builds"} held.`;
}

/** What the demo holds of one session's builds, for its row: "xcodebuild". */
export function heldFor(quiet: QuietStatus, sessionId: string): string | null {
  const held = (quiet.held ?? []).filter((each) =>
    each.sessionId === sessionId
  );
  if (held.length === 0) return null;
  return [...new Set(held.map((each) => each.what))].join(", ");
}

export interface QuietBannerActions {
  end(): void;
  extend(minutes: number): void;
  disabled: boolean;
}

/** The line under the header while quiet holds; nothing otherwise. */
export function quietBanner(
  quiet: QuietStatus,
  now: number,
  actions: QuietBannerActions,
): TemplateResult | typeof nothing {
  const { demo, lowBattery } = quiet;
  if (demo) {
    const over = now >= demo.until;
    return html`
      <div class="update quiet-banner" role="status">
        <span>${over
          ? `Demo over? Quiet ends by itself at ${clockTime(demo.endsAt)}.`
          : `Quiet until ${clockTime(demo.until)}: no chimes, updates, ` +
            `tests or builds, and agents' new work waits.`}${heldText(
            quiet,
          )}</span>
        <button class="plain" ?disabled="${actions.disabled}"
          @click="${() => actions.extend(15)}">+15m</button>
        <button class="${over ? "primary" : "plain"}"
          ?disabled="${actions.disabled}"
          @click="${actions.end}">End</button>
      </div>
    `;
  }
  if (lowBattery !== null) {
    return html`
      <div class="update quiet-banner" role="status">
        <span>Low battery (${lowBattery}%): updates and backups wait, and
          agents are told to defer heavy commands.</span>
      </div>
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

/**
 * The dashboard (`#/dashboard`): one glanceable page, made for a phone or a
 * foldable opened out, of what needs the user across every session, what
 * is at work now, what landed or answered lately, and how the machine and
 * its quota stand. The user asked for it to watch helm from a tablet-sized
 * screen without opening session after session.
 *
 * It builds no data of its own: the page's Needs you items and their cards,
 * Waiting on others, the usage and keep-awake lines are composed here as
 * they are, and each session's row carries its running turn in a line
 * (`SessionPhase.turn`). app.ts owns the state; this file only draws it,
 * and holds the screen awake while it shows (`ScreenWake`).
 */

import { html, nothing, type TemplateResult } from "lit";
import type { SessionRecord } from "../host/types.ts";
import { asksCount } from "../shared/attention.ts";
import { boardLine } from "./board-view.ts";
import { icon } from "./icons.ts";
import { ago } from "./remote-cpu.ts";

/** One item of the dashboard's Needs you: the sidebar's own row, and cards. */
export interface DashboardNeed {
  session: SessionRecord;
  /** The row, as Needs you in the sidebar draws it. */
  item: TemplateResult;
  /** Its cards to answer here (Approve, Done, a reply), or nothing. */
  cards: TemplateResult | typeof nothing;
  /** The cards are unfolded. */
  open: boolean;
}

export interface DashboardCtx {
  now: number;
  /** Whether the page is connected to helm, so the figures are live. */
  connected: boolean;
  needs: DashboardNeed[];
  /** Unfolds or folds a need's cards. */
  toggle(sessionId: string): void;
  /** Banners that matter now: an update, quiet, a red main, the checkout. */
  banners: TemplateResult;
  /** Waiting on others, open. */
  awaiting: TemplateResult | typeof nothing;
  working: SessionRecord[];
  /** Sessions with a status board, as `boardSessions` orders them. */
  boards: SessionRecord[];
  recent: SessionRecord[];
  /** Usage, CPU, keep-awake: the sidebar's foot. */
  health: TemplateResult;
  wake: WakeState;
  /** Back to the session list. */
  close(): void;
}

/** How many recent sessions the Lately panel lists. */
export const RECENT_SHOWN = 8;
/** How far back Lately looks. */
export const RECENT_MS = 24 * 60 * 60 * 1000;

/** A session is at work: in a turn, or running something left after one. */
export function isWorking(session: SessionRecord): boolean {
  return !session.archived &&
    (session.status === "working" || session.running.length > 0);
}

/**
 * Sessions at work, the longest-running turn last so the newest are on
 * top: helm's own (orchestrator, claims) are included, as they work too.
 */
export function workingSessions(
  sessions: Iterable<SessionRecord>,
): SessionRecord[] {
  return [...sessions].filter(isWorking).sort((a, b) =>
    b.updatedAt.localeCompare(a.updatedAt)
  );
}

/**
 * What finished lately: sessions not at work and not waiting on the user,
 * changed within `RECENT_MS`, newest first. Those that landed, shipped or
 * said something unread are what the user wants to see; the rest are left
 * out, so the panel is not the whole list again.
 */
export function recentSessions(
  sessions: Iterable<SessionRecord>,
  needing: ReadonlySet<string>,
  now: number,
): SessionRecord[] {
  return [...sessions].filter((session) =>
    !session.archived && !isWorking(session) && !needing.has(session.id) &&
    now - Date.parse(session.updatedAt) < RECENT_MS &&
    (session.unread || session.lifecycle !== undefined ||
      session.phase?.reached !== undefined)
  ).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, RECENT_SHOWN);
}

/**
 * A working session in a line: the call it has open, else its newest step,
 * else what it runs, else its sub-agents, else its goal.
 */
export function workingLine(session: SessionRecord): string {
  const turn = session.phase?.turn;
  if (turn?.now) return turn.now;
  if (turn?.step) return turn.step.text;
  if (turn?.plan?.doing) return turn.plan.doing;
  if (session.running.length > 0) {
    return session.running.length === 1
      ? session.running[0]
      : `${session.running.length} running`;
  }
  const agents = session.subagents.filter((each) => each.state === "running");
  if (agents.length > 0) {
    return agents.length === 1
      ? `sub-agent: ${agents[0].description}`
      : `${agents.length} sub-agents`;
  }
  return session.phase?.goal ?? "working";
}

/**
 * Sessions keeping a status board with work left, not archived: those with
 * blocked items first, then the most lately updated. A board all done is
 * history, whether or not its agent cleared it.
 */
export function boardSessions(
  sessions: Iterable<SessionRecord>,
): SessionRecord[] {
  return [...sessions].filter((session) => {
    const board = session.phase?.board;
    return !session.archived && !!board && board.done < board.total;
  }).sort((a, b) =>
    Number(b.phase!.board!.blocked > 0) - Number(a.phase!.board!.blocked > 0) ||
    b.phase!.board!.at.localeCompare(a.phase!.board!.at)
  );
}

/** How far through a plan it is, "3/7", from its todo list or its marks. */
export function planProgress(session: SessionRecord): string | null {
  const own = session.phase?.turn?.plan;
  if (own) return `${own.done}/${own.total}`;
  const marked = session.phase?.plan;
  return marked ? `${marked.done}/${marked.total}` : null;
}

/** What a recent session did, in a few words. */
export function recentLine(session: SessionRecord): string {
  if (session.lifecycle) return session.lifecycle.text;
  if (session.phase?.reached) return session.phase.reached;
  return session.unread ? "new reply" : "idle";
}

export function dashboardView(ctx: DashboardCtx): TemplateResult {
  // Each standing Approve card counts on its own.
  const needs = ctx.needs.reduce(
    (sum, each) => sum + asksCount(each.session),
    0,
  );
  return html`
    <main class="pane dashboard" aria-label="Dashboard">
      <header class="dash-head">
        <button
          class="icon-button dash-back"
          title="Back to the sessions"
          aria-label="Back to the sessions"
          @click="${() => ctx.close()}"
        >${icon("back")}</button>
        <h1>Dashboard</h1>
        <span class="dash-sum">${needs > 0
          ? html`<strong class="dash-needs-count">${needs}</strong> need${
            needs ===
                1
              ? "s"
              : ""
          } you`
          : "Nothing needs you"} · ${ctx.working.length} working</span>
        <span class="spacer"></span>
        ${wakeChip(ctx.wake)}
        ${ctx.connected
          ? nothing
          : html`<span class="dash-offline">Not live</span>`}
      </header>
      ${ctx.banners}
      <div class="dash-grid">
        <section class="dash-panel dash-needs">
          <h2>Needs you</h2>
          ${needs === 0
            ? html`<p class="dash-empty">Nothing waits on you.</p>`
            : ctx.needs.map((need) => needView(need, ctx))}
        </section>
        <section class="dash-panel dash-working">
          <h2>Working now <span class="dash-count">${ctx.working
            .length}</span></h2>
          ${ctx.working.length === 0
            ? html`<p class="dash-empty">No session is at work.</p>`
            : html`<ul>${
              ctx.working.map((session) => workingRow(session, ctx.now))
            }</ul>`}
        </section>
        ${ctx.boards.length === 0 ? nothing : html`
          <section class="dash-panel dash-boards">
            <h2>Boards <span class="dash-count">${ctx.boards.length}</span></h2>
            <ul>${ctx.boards.map((session) => boardRow(session, ctx.now))}</ul>
          </section>
        `}
        ${ctx.awaiting === nothing ? nothing : html`
          <section class="dash-panel dash-awaiting">${ctx.awaiting}</section>
        `}
        <section class="dash-panel dash-recent">
          <h2>Lately</h2>
          ${ctx.recent.length === 0
            ? html`<p class="dash-empty">Nothing landed or answered today.</p>`
            : html`<ul>${
              ctx.recent.map((session) => recentRow(session, ctx.now))
            }</ul>`}
        </section>
        <section class="dash-panel dash-health">
          <h2>Machine and quota</h2>
          ${ctx.health}
        </section>
      </div>
    </main>
  `;
}

function needView(need: DashboardNeed, ctx: DashboardCtx): TemplateResult {
  const hasCards = need.cards !== nothing;
  return html`
    <div class="dash-need ${need.open ? "open" : ""}">
      <div class="dash-need-line">
        ${need.item}
        ${hasCards
          ? html`
            <button
              class="pill dash-answer"
              aria-expanded="${need.open}"
              title="${need.open ? "Fold" : "Answer here"}"
              @click="${() => ctx.toggle(need.session.id)}"
            >${need.open ? "Fold" : "Answer"}</button>
          `
          : nothing}
      </div>
      ${hasCards && need.open
        ? html`<div class="dash-cards">${need.cards}</div>`
        : nothing}
    </div>
  `;
}

function workingRow(session: SessionRecord, now: number): TemplateResult {
  const turn = session.phase?.turn;
  const plan = planProgress(session);
  const since = turn?.startedAt ? Date.parse(turn.startedAt) : NaN;
  return html`
    <li>
      <a class="dash-row" href="#/s/${session.id}">
        <span class="dot working"></span>
        <span class="dash-row-body">
          <span class="dash-row-title">${session.title}</span>
          <span class="dash-row-line ${!turn?.now && turn?.step?.failed
            ? "failed"
            : ""}"
            title="${workingLine(session)}">${workingLine(session)}</span>
        </span>
        <span class="dash-row-meta">
          ${plan ? html`<span class="dash-plan">${plan}</span>` : nothing}
          ${Number.isFinite(since)
            ? html`<span>${ago(since, now).replace(" ago", "")}</span>`
            : nothing}
        </span>
      </a>
    </li>
  `;
}

function boardRow(session: SessionRecord, now: number): TemplateResult {
  const board = session.phase!.board!;
  const share = board.total > 0 ? board.done / board.total : 0;
  return html`
    <li>
      <a class="dash-row" href="#/s/${session.id}">
        <span class="dot ${session.status}"></span>
        <span class="dash-row-body">
          <span class="dash-row-title">${session.title}</span>
          <span class="dash-row-line" title="${boardLine(board)}">${boardLine(
            board,
          )}</span>
          <span class="dash-board-bar" role="img"
            aria-label="${board.done} of ${board.total} done"><span
              style="width: ${Math.round(share * 100)}%"></span></span>
        </span>
        <span class="dash-row-meta">${ago(Date.parse(board.at), now)}</span>
      </a>
    </li>
  `;
}

function recentRow(session: SessionRecord, now: number): TemplateResult {
  const tone = session.lifecycle?.failed
    ? "error"
    : session.unread
    ? "unread"
    : "idle";
  return html`
    <li>
      <a class="dash-row" href="#/s/${session.id}">
        <span class="dot ${tone}"></span>
        <span class="dash-row-body">
          <span class="dash-row-title">${session.title}</span>
          <span class="dash-row-line">${recentLine(session)}</span>
        </span>
        <span class="dash-row-meta">${ago(
          Date.parse(session.updatedAt),
          now,
        )}</span>
      </a>
    </li>
  `;
}

function wakeChip(wake: WakeState): TemplateResult {
  const [text, title] = wake === "on"
    ? ["Screen on", "The screen stays on while the dashboard is open"]
    : wake === "unsupported"
    ? ["Screen may sleep", "This browser cannot keep the screen on"]
    : wake === "refused"
    ? ["Screen may sleep", "The browser refused to keep the screen on"]
    : ["Screen may sleep", "Asking the browser to keep the screen on…"];
  return html`
    <span class="dash-wake ${wake}"
      title="${title}">${icon("sun")}<span>${text}</span></span>
  `;
}

/** Where holding the screen awake stands. */
export type WakeState = "off" | "on" | "refused" | "unsupported";

/** The part of `WakeLockSentinel` used here. */
interface Sentinel {
  released: boolean;
  release(): Promise<void>;
  addEventListener(type: "release", listener: () => void): void;
}

interface WakeLockApi {
  request(type: "screen"): Promise<Sentinel>;
}

/**
 * Keeps the screen on while the dashboard shows (the Screen Wake Lock API).
 * The browser lets go of the lock whenever the page is hidden, so it is
 * asked for again each time the page shows while wanted.
 */
export class ScreenWake {
  state: WakeState = "off";
  #wanted = false;
  #sentinel: Sentinel | null = null;
  #changed: () => void;
  #api: WakeLockApi | undefined;

  constructor(
    changed: () => void,
    api: WakeLockApi | undefined =
      (globalThis.navigator as { wakeLock?: WakeLockApi } | undefined)
        ?.wakeLock,
  ) {
    this.#changed = changed;
    this.#api = api;
    globalThis.document?.addEventListener("visibilitychange", () => {
      if (this.#wanted && document.visibilityState === "visible") {
        void this.#take();
      }
    });
  }

  /** Wants the screen on, or lets it sleep again. */
  want(on: boolean): void {
    if (on === this.#wanted) return;
    this.#wanted = on;
    if (on) void this.#take();
    else {
      const sentinel = this.#sentinel;
      this.#sentinel = null;
      void sentinel?.release().catch(() => {});
      this.#set("off");
    }
  }

  async #take(): Promise<void> {
    if (!this.#api) return this.#set("unsupported");
    if (this.#sentinel && !this.#sentinel.released) return;
    try {
      const sentinel = await this.#api.request("screen");
      if (!this.#wanted) {
        await sentinel.release().catch(() => {});
        return;
      }
      this.#sentinel = sentinel;
      sentinel.addEventListener("release", () => {
        if (this.#sentinel === sentinel) {
          this.#sentinel = null;
          if (this.#wanted) this.#set("off");
        }
      });
      this.#set("on");
    } catch {
      // Refused: not a secure page, low battery, or hidden at the moment.
      this.#set("refused");
    }
  }

  #set(state: WakeState): void {
    if (state === this.state) return;
    this.state = state;
    this.#changed();
  }
}

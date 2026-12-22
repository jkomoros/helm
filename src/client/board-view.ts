/**
 * A session's status board (`src/host/board.ts`), drawn: at the top of its
 * overview, a compact board of workstream rows, each with its counts and a
 * bar, that open to their items; and in a line on the dashboard. The items'
 * live state (a linked session's status, a linked PR's) is helm's, shown
 * beside the agent's own word, and flagged where the two disagree.
 */

import { html, nothing, type TemplateResult } from "lit";
import type {
  BoardGlance,
  BoardState,
  OverviewBoard,
  OverviewBoardItem,
  OverviewBoardSection,
} from "../host/types.ts";
import { ago } from "./details.ts";
import { icon } from "./icons.ts";

/** The bar's segments, in the order they are drawn. */
const BAR: BoardState[] = ["done", "doing", "waiting", "blocked", "todo"];

const STATE_LABEL: Record<BoardState, string> = {
  todo: "to do",
  doing: "doing",
  blocked: "blocked",
  waiting: "waiting",
  done: "done",
  dropped: "dropped",
};

function stateMark(state: BoardState): TemplateResult {
  switch (state) {
    case "done":
      return icon("check");
    case "doing":
      return html`<span class="doing-dot"></span>`;
    case "blocked":
      return icon("blocked");
    case "waiting":
      return icon("clock");
    case "dropped":
      return icon("x");
    default:
      return icon("circle");
  }
}

/** Done of how many, the dropped left out: "3/7". */
export function doneOf(counts: Record<BoardState, number>): string {
  const total = BAR.reduce((sum, state) => sum + counts[state], 0);
  return `${counts.done}/${total}`;
}

/**
 * A row opens by itself while it has work in hand (doing, waiting or
 * blocked); the user's toggle flips that.
 */
export function openByDefault(section: OverviewBoardSection): boolean {
  const { counts } = section;
  return counts.doing + counts.waiting + counts.blocked > 0 ||
    section.items.some((each) => each.conflict);
}

/** The board in a line, for the dashboard: "Rollout · 14/22 done · 2 blocked". */
export function boardLine(glance: BoardGlance): string {
  return [
    glance.title,
    `${glance.done}/${glance.total} done`,
    ...(glance.blocked > 0 ? [`${glance.blocked} blocked`] : []),
  ].join(" · ");
}

/** An agent's board this many of its turns old is called out as stale. */
export const STALE_TURNS = 3;

function bar(counts: Record<BoardState, number>): TemplateResult {
  const total = BAR.reduce((sum, state) => sum + counts[state], 0);
  if (total === 0) return html`<span class="board-bar empty"></span>`;
  return html`
    <span class="board-bar" role="img"
      aria-label="${doneOf(counts)} done">${BAR
        .filter((state) => counts[state] > 0).map((state) =>
          html`
            <span class="seg ${state}" style="flex-grow: ${counts[
              state
            ]}"
              title="${counts[state]} ${STATE_LABEL[state]}"></span>
          `
        )}</span>
  `;
}

const SESSION_LABEL: Record<string, string> = {
  working: "working",
  waiting: "waiting",
  listening: "idle",
  idle: "idle",
  error: "failed",
  archived: "archived",
  gone: "not found",
};

function liveChips(item: OverviewBoardItem): TemplateResult[] {
  const chips: TemplateResult[] = [];
  const session = item.live?.session;
  if (item.session) {
    const status = session?.status ?? "gone";
    chips.push(html`
      <a class="board-live" href="#/s/${item.session}"
        title="${session
          ? `${session.title}${session.report ? `: ${session.report}` : ""}`
          : "Session"}"><span class="dot ${status === "archived" ||
            status === "gone"
          ? "idle"
          : status}"></span>${SESSION_LABEL[status] ?? status}</a>
    `);
  }
  if (item.pr) {
    const pull = item.live?.pull;
    const [repo, number] = item.pr.split("#");
    const url = pull?.url ?? `https://github.com/${repo}/pull/${number}`;
    const text = pull
      ? pull.state === "open" && pull.checks !== "none"
        ? `CI ${pull.checks}`
        : pull.state
      : null;
    chips.push(html`
      <a class="board-live" href="${url}" target="_blank" rel="noopener"
        title="${pull?.title ?? item.pr}">${icon("pull")}#${number}${text
          ? html`<span class="muted"> ${text}</span>`
          : nothing}</a>
    `);
  }
  if (item.ref) {
    chips.push(
      html`<code class="board-ref" title="${item.ref}">${item.ref}</code>`,
    );
  }
  if (item.url) {
    chips.push(html`
      <a class="board-live" href="${item.url}" target="_blank"
        rel="noopener">${icon("external")}link</a>
    `);
  }
  return chips;
}

function itemRow(item: OverviewBoardItem): TemplateResult {
  const report = item.live?.session?.report;
  return html`
    <li class="board-item ${item.state}">
      <span class="plan-mark" title="${STATE_LABEL[item.state]}">${stateMark(
        item.state,
      )}</span>
      <span class="board-item-body">
        <span class="board-item-line">
          <span class="board-item-text">${item.text}</span>
          ${item.owner
            ? html`<span class="muted board-owner">${item.owner}</span>`
            : nothing}
          ${liveChips(item)}
          ${item.conflict
            ? html`
              <span class="board-conflict"
                title="helm sees otherwise: ${item
                  .conflict}">${icon("warning")}${item.conflict}</span>
            `
            : nothing}
        </span>
        ${item.note
          ? html`<span class="muted board-note">${item.note}</span>`
          : report && item.state !== "done"
          ? html`
            <span class="muted board-note" title="Its newest report"
            >${report}</span>
          `
          : nothing}
      </span>
    </li>
  `;
}

function sectionRow(
  section: OverviewBoardSection,
  index: number,
  open: Set<string>,
  toggle: (key: string) => void,
): TemplateResult {
  const key = `board:${section.title}`;
  const shown = openByDefault(section) !== open.has(key);
  const { counts } = section;
  return html`
    <li class="board-section ${shown ? "open" : ""}">
      <button class="board-row plain" aria-expanded="${shown}"
        @click="${() => toggle(key)}">
        <span class="chev">${icon("chevron")}</span>
        <span class="board-row-title">${section.title}</span>
        ${bar(counts)}
        <span class="board-row-count">${doneOf(counts)}</span>
        ${counts.blocked > 0
          ? html`
            <span class="board-blocked"
              title="${counts
                .blocked} blocked">${icon("blocked")}${counts.blocked}</span>
          `
          : nothing}
      </button>
      ${shown && section.items.length > 0
        ? html`<ul class="board-items">${section.items.map(itemRow)}</ul>`
        : nothing}
    </li>
  `;
}

export function boardSection(
  board: OverviewBoard,
  open: Set<string>,
  toggle: (key: string) => void,
  /** The session is archived: its board is final, not stale. */
  archived = false,
  now = Date.now(),
): TemplateResult {
  const { counts } = board;
  const stale = !archived && board.turnsAgo >= STALE_TURNS;
  const facts = [
    `${doneOf(counts)} done`,
    ...(counts.doing > 0 ? [`${counts.doing} doing`] : []),
    ...(counts.blocked > 0 ? [`${counts.blocked} blocked`] : []),
  ];
  return html`
    <section class="ov-board" aria-label="Status board">
      <header>
        <h2>${board.title}</h2>
        <span class="muted">${facts.join(" · ")}</span>
        <span class="spacer"></span>
        <span class="muted board-at ${stale ? "stale" : ""}" title="${stale
          ? `The agent has ended ${board.turnsAgo} turns since it last updated this board`
          : "When the agent last updated this board"}">${stale
          ? `${board.turnsAgo} turns old`
          : `${archived ? "final" : "updated"} ${ago(board.at, now)}`}</span>
      </header>
      ${board.state ? html`<p class="board-state">${board.state}</p>` : nothing}
      ${bar(counts)}
      ${board.blockers.length > 0
        ? html`
          <ul class="board-blockers" aria-label="Blockers">
            ${board.blockers.map((each) =>
              html`<li>${icon("blocked")}<span>${each}</span></li>`
            )}
          </ul>
        `
        : nothing}
      ${board.conflicts > 0
        ? html`
          <p
            class="board-conflicts muted">${icon("warning")}${board
              .conflicts} item${board.conflicts === 1
              ? ""
              : "s"} where helm sees otherwise</p>
        `
        : nothing}
      <ul class="board-sections">
        ${board.sections.map((section, index) =>
          sectionRow(section, index, open, toggle)
        )}
      </ul>
      ${board.next.length > 0
        ? html`
          <div class="board-next">
            <span class="muted">Next</span>
            <ul>${board.next.map((each) => html`<li>${each}</li>`)}</ul>
          </div>
        `
        : nothing}
    </section>
  `;
}

/**
 * A question whose body is a page (docs/agent-panels.md, step 5): the open
 * panel a session parked on (`panel-sent`), which its Needs you card draws
 * so it is answered where it is listed. What is decided here, apart from
 * the drawing (`panel-view.ts`), so it can be tested:
 *
 * - which of a session's open panels is its question (`questionPanel`);
 * - that the panel is then drawn once, by that card, and left out of the
 *   list of panels left open for steering (`splitPanels`): two frames of
 *   one panel would each hold their own copy of what the user did, and the
 *   one that saved last would win;
 * - what the card says so the user can choose without opening it
 *   (`questionFacts`);
 * - whether the frame is drawn at all (`drawsFrame`): on a phone only once
 *   the user opened the sheet, and from then on, so putting the sheet away
 *   keeps the running page and what was typed in it.
 */

import type { OpenPanel, SessionRecord } from "../host/types.ts";

type Asking = Pick<SessionRecord, "asks" | "awaits">;

/**
 * The open panel the session waits on the user to answer, if it has one.
 * A panel that is no longer open (answered, or closed) is no question: the
 * plain "Waiting on you" card stands until the session's record follows.
 */
export function questionPanel(
  session: Asking,
  panels: readonly OpenPanel[],
): OpenPanel | null {
  if (!session.asks || session.awaits?.kind !== "action") return null;
  const id = session.awaits.panel;
  if (!id || session.awaits.send || session.awaits.approve) return null;
  return panels.find((panel) => panel.id === id) ?? null;
}

/** A session's open panels: the one that is its question, and the rest. */
export function splitPanels(
  session: Asking,
  panels: readonly OpenPanel[],
): { question: OpenPanel | null; rest: OpenPanel[] } {
  const question = questionPanel(session, panels);
  return {
    question,
    rest: panels.filter((panel) => panel !== question),
  };
}

/** How long ago, in the largest whole unit: "3d", "5h", "12m", "now". */
export function waited(since: string, now: number): string {
  const ms = now - Date.parse(since);
  if (!Number.isFinite(ms) || ms < 60_000) return "now";
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}

/** What the card says of the question, beside the panel's own title. */
export interface QuestionFacts {
  /** The session that asks. */
  session: string;
  /** How long it has waited, in a word: "3d". */
  waited: string;
  /** When it started waiting, ISO, for the tooltip. */
  since: string;
  /** What the session said it waits for (`park_until`'s summary), if open. */
  summary?: string;
}

/**
 * The session's title, how long the question has waited, and its wait's
 * summary. Past the wait's deadline the wait is gone and the ask stays: it
 * is then counted from when the panel was opened.
 */
export function questionFacts(
  session: Pick<SessionRecord, "title" | "wait">,
  panel: OpenPanel,
  now: number,
): QuestionFacts {
  const since = session.wait?.parkedAt ?? panel.createdAt;
  const summary = session.wait?.summary.trim();
  return {
    session: session.title,
    waited: waited(since, now),
    since,
    ...(summary ? { summary } : {}),
  };
}

/** The key in the page's expanded set of a question whose sheet was opened. */
export const sheetOpenedKey = (panelId: string) => `sheet-opened:${panelId}`;

/**
 * Whether the card draws the panel's frame. On a wide screen always, in
 * the card. On a phone the card stays a few lines and the page opens over
 * it as a sheet: the frame is made when the sheet first opens, and kept
 * (hidden) when the sheet is put away.
 */
export function drawsFrame(
  at: { compact: boolean; fullScreen: boolean; opened: boolean },
): boolean {
  return !at.compact || at.fullScreen || at.opened;
}

/**
 * The draft key a panel's page saves its own state under (`helm.save`),
 * kept by the tab like any unsent input, so a reload gives it back. Under
 * the held act's prefix for a waiting panel, so an answer clears it. An
 * open panel's key is the same wherever its card is drawn (a session's
 * chat or overview, the dashboard, as a question or not), so a frame
 * drawn anew in another place is given what the last one saved.
 */
export function panelState(frame: HTMLElement): string {
  const id = frame.dataset.panel!;
  // Each page of a live panel keeps its own (`panel-nav.ts`).
  const page = frame.dataset.page ? `:${frame.dataset.page}` : "";
  return frame.closest(".open-panel")
    ? `panel:${id}:state${page}`
    : `held:${id}:state`;
}

/**
 * A session's status board: for a long project of many steps (workstreams,
 * sub-agents, pull requests, blockers), a structured, glanceable status the
 * agent keeps and helm draws the same way every time. A marked plan is one
 * flat list, too thin for that; a panel of the agent's own HTML looks
 * different each time, cannot be summed up on the dashboard, and goes stale.
 *
 * The agent sets the whole board with the bus tool `set_status_board`, or
 * patches items of it by id; each call is one `helm.board` event holding the
 * whole board as it then stands, so the fold keeps only the newest. Items
 * may link a session or a pull request: when the overview asks, helm fills
 * those from what it already knows (`composeBoard`): a linked session's
 * status and report always, a pull request where a lookup already brought
 * it. Where the live state disagrees with the agent's word (a child that
 * reported since, one archived, a PR merged), both are shown and the item
 * is flagged. `docs/overview.md` has the design.
 */

import type { NewEvent } from "./store.ts";
import type {
  BoardGlance,
  BoardItem,
  BoardLivePull,
  BoardLiveSession,
  BoardSection,
  BoardState,
  EventRecord,
  OverviewBoard,
  OverviewBoardItem,
  StatusBoard,
} from "./types.ts";

export const BOARD_KIND = "helm.board";

export const BOARD_STATES: readonly BoardState[] = [
  "todo",
  "doing",
  "blocked",
  "waiting",
  "done",
  "dropped",
];

export const MAX_BOARD_SECTIONS = 12;
export const MAX_BOARD_ITEMS = 80;
export const MAX_BOARD_TITLE = 80;
export const MAX_BOARD_TEXT = 140;
export const MAX_BOARD_NOTE = 200;
export const MAX_BOARD_LIST = 8;
/** The whole board, as stored: each call keeps a copy in the log. */
export const MAX_BOARD_BYTES = 24_000;

/** `native` of a `helm.board` event: the board as it now stands, or null. */
export interface BoardEvent {
  board: StatusBoard | null;
  /** How it came to be: set whole, patched, or cleared. */
  op: "set" | "patch" | "clear";
}

export class BoardError extends Error {}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function line(value: unknown, name: string, max: number): string {
  if (typeof value !== "string") {
    throw new BoardError(`${name} must be a string.`);
  }
  const text = value.replace(/\s+/g, " ").trim();
  if (!text) throw new BoardError(`${name} is empty.`);
  if (text.length > max) {
    throw new BoardError(
      `${name} is ${text.length} characters; at most ${max}.`,
    );
  }
  return text;
}

function optionalLine(
  value: unknown,
  name: string,
  max: number,
): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value === "string" && !value.trim()) return undefined;
  return line(value, name, max);
}

function stateOf(value: unknown, name: string): BoardState {
  if (typeof value === "string") {
    const state = value.trim().toLowerCase() as BoardState;
    if (BOARD_STATES.includes(state)) return state;
  }
  throw new BoardError(
    `${name} is ${JSON.stringify(value)}: one of ${BOARD_STATES.join(", ")}.`,
  );
}

const PR = /^([\w.-]+\/[\w.-]+)#(\d+)$/;

/** A pull request reference, `owner/name#N`, taken from a URL too. */
export function pullRef(raw: string): string | null {
  const text = raw.trim();
  const url = text.match(
    /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)\b/,
  );
  if (url) return `${url[1]}#${url[2]}`;
  return PR.test(text) ? text : null;
}

function slug(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")
    .slice(0, 40) || "item";
}

/**
 * A list argument as given: some providers send a list as its JSON text,
 * which is taken as the list it spells.
 */
export function listArg(value: unknown): unknown {
  if (typeof value !== "string") return value;
  const text = value.trim();
  if (!text.startsWith("[")) return value;
  try {
    return JSON.parse(text);
  } catch {
    return value;
  }
}

function list(value: unknown, name: string): string[] | undefined {
  value = listArg(value);
  if (value === undefined || value === null) return undefined;
  const raw = Array.isArray(value) ? value : [value];
  if (raw.length > MAX_BOARD_LIST) {
    throw new BoardError(
      `${name} has ${raw.length}; at most ${MAX_BOARD_LIST}.`,
    );
  }
  return raw.map((each, index) =>
    line(each, `${name}[${index}]`, MAX_BOARD_TEXT)
  );
}

function item(raw: unknown, where: string, ids: Set<string>): BoardItem {
  if (typeof raw === "string") raw = { text: raw };
  if (!isRecord(raw)) throw new BoardError(`${where} must be an object.`);
  const text = line(raw.text, `${where}.text`, MAX_BOARD_TEXT);
  const given = optionalLine(raw.id, `${where}.id`, 40);
  let id = given ?? slug(text);
  if (ids.has(id)) {
    if (given) throw new BoardError(`${where}.id "${id}" is used twice.`);
    let n = 2;
    while (ids.has(`${id}-${n}`)) n++;
    id = `${id}-${n}`;
  }
  ids.add(id);
  const out: BoardItem = {
    id,
    text,
    state: raw.state === undefined
      ? "todo"
      : stateOf(raw.state, `${where}.state`),
  };
  const note = optionalLine(raw.note, `${where}.note`, MAX_BOARD_NOTE);
  if (note) out.note = note;
  const owner = optionalLine(raw.owner, `${where}.owner`, 60);
  if (owner) out.owner = owner;
  const session = optionalLine(raw.session, `${where}.session`, 80);
  if (session) out.session = session;
  const pr = optionalLine(raw.pr, `${where}.pr`, 200);
  if (pr) {
    const ref = pullRef(pr);
    if (!ref) {
      throw new BoardError(
        `${where}.pr is "${pr}": write it as owner/name#N, or its URL.`,
      );
    }
    out.pr = ref;
  }
  const ref = optionalLine(raw.ref, `${where}.ref`, 120);
  if (ref) out.ref = ref;
  const url = optionalLine(raw.url, `${where}.url`, 300);
  if (url) {
    if (!/^https?:\/\//.test(url)) {
      throw new BoardError(`${where}.url must be an http(s) link.`);
    }
    out.url = url;
  }
  return out;
}

/** A whole board from an agent's arguments, or a BoardError. */
export function parseBoard(args: Record<string, unknown>): StatusBoard {
  const title = line(args.title, "title", MAX_BOARD_TITLE);
  const given = listArg(args.sections);
  if (!Array.isArray(given) || given.length === 0) {
    throw new BoardError(
      "sections must be a list of {title, items}: at least one.",
    );
  }
  if (given.length > MAX_BOARD_SECTIONS) {
    throw new BoardError(
      `${given.length} sections; at most ${MAX_BOARD_SECTIONS}.`,
    );
  }
  const ids = new Set<string>();
  let count = 0;
  const sections: BoardSection[] = given.map((raw, index) => {
    const where = `sections[${index}]`;
    if (!isRecord(raw)) throw new BoardError(`${where} must be an object.`);
    const items = raw.items === undefined ? [] : raw.items;
    if (!Array.isArray(items)) {
      throw new BoardError(`${where}.items must be a list.`);
    }
    count += items.length;
    if (count > MAX_BOARD_ITEMS) {
      throw new BoardError(`More than ${MAX_BOARD_ITEMS} items in all.`);
    }
    return {
      title: line(raw.title, `${where}.title`, MAX_BOARD_TITLE),
      items: items.map((each, n) => item(each, `${where}.items[${n}]`, ids)),
    };
  });
  const board: StatusBoard = { title, sections };
  const state = optionalLine(args.state, "state", MAX_BOARD_TEXT);
  if (state) board.state = state;
  const blockers = list(args.blockers, "blockers");
  if (blockers?.length) board.blockers = blockers;
  const next = list(args.next, "next");
  if (next?.length) board.next = next;
  return sized(board);
}

/** The board, or a BoardError if it is too big to keep a copy of each time. */
function sized(board: StatusBoard): StatusBoard {
  const bytes = new TextEncoder().encode(JSON.stringify(board)).length;
  if (bytes > MAX_BOARD_BYTES) {
    throw new BoardError(
      `The board is ${bytes} bytes; at most ${MAX_BOARD_BYTES}. Shorten ` +
        "notes, or fold finished items into one.",
    );
  }
  return board;
}

/**
 * The board with an agent's patch applied, and the ids it touched. Each
 * update names an item by id: it changes its state, note, text or links;
 * `remove: true` takes it off; an id not on the board, given a `section`
 * and `text`, adds it there (the section too, if new). The overall state,
 * blockers or next are replaced where given. A BoardError names the ids
 * there are when one is unknown.
 */
export function patchBoard(
  board: StatusBoard,
  args: Record<string, unknown>,
): { board: StatusBoard; touched: string[] } {
  const next: StatusBoard = structuredClone(board);
  const byId = new Map<string, BoardItem>();
  for (const section of next.sections) {
    for (const each of section.items) byId.set(each.id, each);
  }
  const updates = listArg(args.updates ?? []);
  if (!Array.isArray(updates)) {
    throw new BoardError("updates must be a list of {item, state, note}.");
  }
  const touched: string[] = [];
  updates.forEach((raw, index) => {
    const where = `updates[${index}]`;
    if (!isRecord(raw)) throw new BoardError(`${where} must be an object.`);
    const id = typeof raw.item === "string" ? raw.item.trim() : "";
    const target = byId.get(id);
    if (!target) {
      if (id && typeof raw.section === "string" && raw.text !== undefined) {
        const title = line(raw.section, `${where}.section`, MAX_BOARD_TITLE);
        let section = next.sections.find((each) => each.title === title);
        if (!section) {
          if (next.sections.length >= MAX_BOARD_SECTIONS) {
            throw new BoardError(`At most ${MAX_BOARD_SECTIONS} sections.`);
          }
          section = { title, items: [] };
          next.sections.push(section);
        }
        const added = item(
          { ...raw, id },
          where,
          new Set(byId.keys()),
        );
        section.items.push(added);
        byId.set(id, added);
        touched.push(id);
        return;
      }
      throw new BoardError(
        `${where}.item is ${JSON.stringify(raw.item)}; the board's items ` +
          `are: ${[...byId.keys()].join(", ")}. To add one, give a new ` +
          "item id with section and text.",
      );
    }
    touched.push(id);
    if (raw.remove === true) {
      for (const section of next.sections) {
        section.items = section.items.filter((each) => each !== target);
      }
      byId.delete(id);
      return;
    }
    if (raw.state !== undefined) {
      target.state = stateOf(raw.state, `${where}.state`);
    }
    if (raw.text !== undefined) {
      target.text = line(raw.text, `${where}.text`, MAX_BOARD_TEXT);
    }
    if (raw.note !== undefined) {
      const note = optionalLine(raw.note, `${where}.note`, MAX_BOARD_NOTE);
      if (note) target.note = note;
      else delete target.note;
    }
    for (const key of ["session", "pr", "ref", "url", "owner"] as const) {
      if (raw[key] === undefined) continue;
      const merged = item(
        { ...target, [key]: raw[key] },
        where,
        new Set(),
      );
      if (merged[key]) target[key] = merged[key];
      else delete target[key];
    }
  });
  if (byId.size > MAX_BOARD_ITEMS) {
    throw new BoardError(`More than ${MAX_BOARD_ITEMS} items in all.`);
  }
  if (args.state !== undefined) {
    const state = optionalLine(args.state, "state", MAX_BOARD_TEXT);
    if (state) next.state = state;
    else delete next.state;
  }
  for (const key of ["blockers", "next"] as const) {
    if (args[key] === undefined) continue;
    const given = list(args[key], key);
    if (given?.length) next[key] = given;
    else delete next[key];
  }
  return { board: sized(next), touched };
}

/** Every session id the board links, for checking they exist. */
export function linkedSessions(board: StatusBoard): string[] {
  return [
    ...new Set(
      board.sections.flatMap((section) =>
        section.items.flatMap((each) => each.session ? [each.session] : [])
      ),
    ),
  ];
}

interface Version {
  seq: number;
  ts: string;
  native: BoardEvent;
}

/** One session's status board, kept up event by event: the newest wins. */
export class BoardFold {
  #current: Version | null = null;

  /** Takes one event in; true if it was the fold's. */
  apply(event: EventRecord): boolean {
    // Only helm writes these; nothing a provider reports is taken as one.
    if (event.source !== "helm" || event.kind !== BOARD_KIND) return false;
    const native = event.native as BoardEvent | null;
    if (!isRecord(native)) return false;
    this.#current = native.board
      ? { seq: event.seq, ts: event.ts, native }
      : null;
    return true;
  }

  board(): StatusBoard | null {
    return this.#current?.native.board ?? null;
  }

  /** When it was last set (ISO), and the event's seq. */
  at(): { seq: number; ts: string } | null {
    return this.#current
      ? { seq: this.#current.seq, ts: this.#current.ts }
      : null;
  }

  /** The board in a line, from the agent's word alone. */
  glance(): BoardGlance | null {
    const board = this.board();
    if (!board) return null;
    const counts = countOf(board.sections.flatMap((each) => each.items));
    return {
      title: board.title,
      done: counts.done,
      total: totalOf(counts),
      blocked: counts.blocked,
      at: this.#current!.ts,
    };
  }
}

export function emptyCounts(): Record<BoardState, number> {
  return { todo: 0, doing: 0, blocked: 0, waiting: 0, done: 0, dropped: 0 };
}

function countOf(items: { state: BoardState }[]): Record<BoardState, number> {
  const counts = emptyCounts();
  for (const each of items) counts[each.state]++;
  return counts;
}

/** Items that count toward done: every one but those dropped. */
export function totalOf(counts: Record<BoardState, number>): number {
  return BOARD_STATES.reduce((sum, state) => sum + counts[state], 0) -
    counts.dropped;
}

/** How helm looks up what it knows now of a linked session or PR. */
export interface BoardLookup {
  session(id: string): BoardLiveSession | null;
  /** What helm already has of a pull request: never looked up anew. */
  pull(ref: string): BoardLivePull | null;
}

const OPEN: ReadonlySet<BoardState> = new Set([
  "todo",
  "doing",
  "waiting",
  "blocked",
]);

/** How a live state disagrees with the agent's word; null if it does not. */
export function conflictOf(
  state: BoardState,
  live: OverviewBoardItem["live"],
  /** When the board was last updated (ISO). */
  boardAt = "",
): string | null {
  const session = live?.session;
  if (session && OPEN.has(state)) {
    if (session.status === "archived") return "its session is archived";
    if (session.status === "gone") return "helm has no such session";
    if (session.status === "error") return "its session failed";
    // It finished and reported, and the board has not been ticked since:
    // the orchestrator's most common miss.
    if (
      (state === "doing" || state === "waiting") &&
      session.status !== "working" && session.reportAt &&
      boardAt && session.reportAt > boardAt
    ) {
      return "its session reported since";
    }
  }
  if (session && state === "done" && session.status === "working") {
    return "its session is still working";
  }
  const pull = live?.pull;
  if (pull && OPEN.has(state) && pull.state === "merged") {
    return "its PR merged";
  }
  if (pull && state !== "dropped" && pull.state === "closed") {
    return "its PR was closed unmerged";
  }
  if (
    pull && state === "done" &&
    (pull.state === "open" || pull.state === "draft")
  ) {
    return "its PR is still open";
  }
  return null;
}

/** The board as the overview shows it, filled from what helm knows now. */
export function composeBoard(
  fold: BoardFold,
  lookup: BoardLookup,
  /** The session's own turn ends, ascending, for how long since. */
  turnEnds: number[] = [],
): OverviewBoard | null {
  const board = fold.board();
  const at = fold.at();
  if (!board || !at) return null;
  let conflicts = 0;
  const sections = board.sections.map((section) => {
    const items = section.items.map((each): OverviewBoardItem => {
      const session = each.session ? lookup.session(each.session) : null;
      const pull = each.pr ? lookup.pull(each.pr) : null;
      const live = session || pull
        ? { ...(session ? { session } : {}), ...(pull ? { pull } : {}) }
        : undefined;
      const conflict = conflictOf(each.state, live, at.ts);
      if (conflict) conflicts++;
      return {
        ...each,
        ...(live ? { live } : {}),
        ...(conflict ? { conflict } : {}),
      };
    });
    return { title: section.title, items, counts: countOf(items) };
  });
  return {
    title: board.title,
    ...(board.state ? { state: board.state } : {}),
    sections,
    blockers: board.blockers ?? [],
    next: board.next ?? [],
    counts: countOf(sections.flatMap((each) => each.items)),
    at: at.ts,
    turnsAgo: turnEnds.filter((seq) => seq > at.seq).length,
    conflicts,
  };
}

/**
 * The board as text, for the agent's tool result: its count, and every
 * item by id, or only `only`'s (a patch's), so a tick stays short.
 */
export function boardText(board: StatusBoard, only?: string[]): string {
  const counts = countOf(board.sections.flatMap((each) => each.items));
  const lines = [
    `${board.title}: ${counts.done}/${totalOf(counts)} done` +
    (counts.blocked ? `, ${counts.blocked} blocked` : ""),
  ];
  for (const section of board.sections) {
    const items = only
      ? section.items.filter((each) => only.includes(each.id))
      : section.items;
    if (only && items.length === 0) continue;
    lines.push(`${section.title}:`);
    for (const each of items) {
      lines.push(`  ${each.id} [${each.state}] ${each.text}`);
    }
  }
  return lines.join("\n");
}

export function boardEvent(native: BoardEvent): NewEvent {
  const board = native.board;
  return {
    source: "helm",
    kind: BOARD_KIND,
    role: "system",
    text: board
      ? `The agent ${
        native.op === "patch" ? "updated" : "set"
      } its status board: ${board.title}`
      : "The agent cleared its status board",
    toolName: null,
    toolUseId: null,
    parentToolUseId: null,
    native,
  };
}

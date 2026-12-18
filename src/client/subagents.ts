/**
 * Sub-agents in the sidebar: the tree each session reports, and which rows of
 * it are open.
 */

import type { SubagentState, SubagentSummary } from "../host/types.ts";

const STORE = "helm.rail";

type Storage = Pick<globalThis.Storage, "getItem" | "setItem">;

export interface SubagentNode {
  agent: SubagentSummary;
  children: SubagentNode[];
}

/** The sub-agents as a tree, each level oldest first. */
export function subagentTree(subagents: SubagentSummary[]): SubagentNode[] {
  const nodes = new Map<string, SubagentNode>();
  for (const agent of subagents) nodes.set(agent.id, { agent, children: [] });
  const roots: SubagentNode[] = [];
  for (const node of nodes.values()) {
    const parent = node.agent.parentId === null
      ? undefined
      : nodes.get(node.agent.parentId);
    (parent?.children ?? roots).push(node);
  }
  return roots;
}

/** How many in a tree are running, at any depth. */
export function runningIn<
  T extends { agent: SubagentSummary; children: T[] },
>(nodes: T[]): number {
  return nodes.reduce(
    (count, node) =>
      count + (node.agent.state === "running" ? 1 : 0) +
      runningIn(node.children),
    0,
  );
}

/** How many in a tree failed, at any depth. */
export function failedIn<
  T extends { agent: SubagentSummary; children: T[] },
>(nodes: T[]): number {
  return nodes.reduce(
    (count, node) =>
      count + (node.agent.state === "failed" ? 1 : 0) +
      failedIn(node.children),
    0,
  );
}

/** A sub-agent as the sidebar shows it. */
export interface RailNode {
  agent: SubagentSummary;
  children: RailNode[];
  /**
   * Cleared from the sidebar, by itself or with a sub-agent above it. A
   * running one never is: it shows until it ends.
   */
  cleared: boolean;
}

/**
 * What the sidebar shows of a tree. Cleared sub-agents are left out, unless
 * `showCleared`; one cleared with a sub-agent still shown below it stays, as
 * the place that one hangs from. `hidden` counts what was left out.
 */
export function railTree(
  nodes: SubagentNode[],
  showCleared = false,
): { nodes: RailNode[]; hidden: number } {
  let hidden = 0;
  const walk = (level: SubagentNode[], above: boolean): RailNode[] =>
    level.flatMap((node) => {
      const own = above || node.agent.cleared === true;
      const children = walk(node.children, own);
      const cleared = own && node.agent.state !== "running";
      if (cleared && !showCleared && children.length === 0) {
        hidden++;
        return [];
      }
      return [{ agent: node.agent, children, cleared }];
    });
  const shown = walk(nodes, false);
  return { nodes: shown, hidden };
}

/** Every sub-agent in a tree, at any depth. */
export function everyNode<T extends { children: T[] }>(nodes: T[]): T[] {
  return nodes.flatMap((node) => [node, ...everyNode(node.children)]);
}

/**
 * A list of sub-agents split for showing: `live` shows as it is, `settled`
 * folds behind one "N done" row. A row is settled when it and everything
 * under it has ended well (done or stopped) and it holds no row `keep` wants
 * seen, such as the one open. A failed one stays out, to be seen.
 */
export function foldSettled<
  T extends { agent: SubagentSummary; children: T[] },
>(
  nodes: T[],
  keep: (agent: SubagentSummary) => boolean = () => false,
): { live: T[]; settled: T[] } {
  const live: T[] = [];
  const settled: T[] = [];
  const ended = (node: T): boolean =>
    (node.agent.state === "done" || node.agent.state === "stopped") &&
    !keep(node.agent) && node.children.every(ended);
  for (const node of nodes) (ended(node) ? settled : live).push(node);
  return { live, settled };
}

/** What a sub-agents heading counts: what runs, and what has ended. */
export function subagentCount<
  T extends { agent: SubagentSummary; children: T[] },
>(nodes: T[]): string {
  const all = everyNode(nodes);
  const running = all.filter((node) => node.agent.state === "running").length;
  const ended = all.length - running;
  return [
    ...(running > 0 ? [`${running} running`] : []),
    ...(ended > 0 ? [`${ended} done`] : []),
  ].join(" · ");
}

export const SUBAGENT_STATE_LABEL: Record<SubagentState, string> = {
  running: "running",
  done: "done",
  failed: "failed",
  stopped: "stopped",
};

/** An unfolded row folds again this long after it was last opened. */
export const UNFOLD_MS = 24 * 60 * 60_000;

/**
 * Which rows of the sidebar are expanded, by session or sub-agent id, and
 * when each was opened. Kept in the tab, like drafts, so a reload leaves the
 * sidebar as it was; but not for long: a row opened over a day ago reads as
 * folded, so the tree drifts back to quiet (docs/design/sidebar-listing.md).
 */
export class RailState {
  #storage: Storage | null;
  #now: () => number;
  /** When each open row was opened, in ms. */
  #open = new Map<string, number>();

  constructor(storage: Storage | null, now: () => number = Date.now) {
    this.#storage = storage;
    this.#now = now;
    try {
      const saved = JSON.parse(storage?.getItem(STORE) ?? "[]");
      if (Array.isArray(saved)) {
        // As kept before rows expired: opened as of now.
        for (const id of saved) {
          if (typeof id === "string") this.#open.set(id, now());
        }
      } else if (saved && typeof saved === "object") {
        for (const [id, at] of Object.entries(saved)) {
          if (typeof at === "number") this.#open.set(id, at);
        }
      }
    } catch {
      // Unreadable, everything starts closed.
    }
  }

  isOpen(id: string): boolean {
    const at = this.#open.get(id);
    return at !== undefined && this.#now() - at < UNFOLD_MS;
  }

  toggle(id: string): void {
    if (this.isOpen(id)) this.#open.delete(id);
    else this.#open.set(id, this.#now());
    this.#save();
  }

  /** Opens a row, if it is closed; an open one counts as opened now. */
  open(id: string): void {
    this.#open.set(id, this.#now());
    this.#save();
  }

  #save(): void {
    const now = this.#now();
    for (const [id, at] of this.#open) {
      if (now - at >= UNFOLD_MS) this.#open.delete(id);
    }
    try {
      this.#storage?.setItem(
        STORE,
        JSON.stringify(Object.fromEntries(this.#open)),
      );
    } catch {
      // Kept for this page only.
    }
  }
}

/**
 * The sessions above one in the sidebar, nearest first: its parent, the
 * parent's parent, and so on. Stops at a loop or a parent not known.
 */
export function sessionAncestors(
  parentOf: (id: string) => string | null | undefined,
  id: string,
): string[] {
  const found: string[] = [];
  const seen = new Set([id]);
  let parentId = parentOf(id);
  while (parentId && !seen.has(parentId)) {
    found.push(parentId);
    seen.add(parentId);
    parentId = parentOf(parentId);
  }
  return found;
}

/** What a folded row stands for: what is under it, and what of that is live. */
export interface Under {
  /** Rows the expander opens. */
  total: number;
  working: number;
  needsYou: number;
  /** Sessions stopped with an error, and sub-agents that failed. */
  failed?: number;
}

/**
 * How the sessions below one stand, at any depth: each counted once, a loop
 * in stored links counted no further.
 */
export function tallyBelow<T extends { id: string }>(
  id: string,
  childrenOf: (id: string) => T[],
  stateOf: (session: T) => "working" | "needs-you" | "failed" | null,
): { working: number; needsYou: number; failed: number } {
  const tally = { working: 0, needsYou: 0, failed: 0 };
  const seen = new Set([id]);
  const walk = (at: string) => {
    for (const child of childrenOf(at)) {
      if (seen.has(child.id)) continue;
      seen.add(child.id);
      const state = stateOf(child);
      if (state === "working") tally.working++;
      else if (state === "needs-you") tally.needsYou++;
      else if (state === "failed") tally.failed++;
      walk(child.id);
    }
  };
  walk(id);
  return tally;
}

/**
 * What a folded row's line of dots says it stands for, so what is under the
 * fold is seen whatever its state: empty only when nothing is under it.
 */
export function underLine(under: Under): string {
  if (under.total === 0) return "";
  const failed = under.failed ?? 0;
  return [
    `${under.total} sub-agent${under.total === 1 ? "" : "s"}`,
    ...(under.needsYou > 0
      ? [`${under.needsYou} need${under.needsYou === 1 ? "s" : ""} you`]
      : []),
    ...(failed > 0 ? [`${failed} failed`] : []),
    ...(under.working > 0 ? [`${under.working} running`] : []),
  ].join(" · ");
}

/** What the page shows: a session, and the sub-agent open over it, if any. */
export interface Place {
  sessionId: string;
  subagentId: string | null;
}

/**
 * Reads a page address: `#/s/<session>`, or `#/s/<session>/a/<sub-agent>`
 * while a sub-agent is open over it, so the browser's Back closes it.
 */
export function parsePlace(hash: string): Place | null {
  const match = hash.match(/^#\/s\/([\w-]+)(?:\/a\/([^/]+))?$/);
  if (!match) return null;
  let subagentId: string | null = null;
  if (match[2]) {
    try {
      subagentId = decodeURIComponent(match[2]);
    } catch {
      return null;
    }
  }
  return { sessionId: match[1], subagentId };
}

/** The address of a session, or of a sub-agent open over it. */
export function placeHash(
  sessionId: string,
  subagentId: string | null = null,
): string {
  return subagentId === null
    ? `#/s/${sessionId}`
    : `#/s/${sessionId}/a/${encodeURIComponent(subagentId)}`;
}

/** The sub-agents above one, nearest first. */
export function ancestors(
  subagents: SubagentSummary[],
  id: string,
): SubagentSummary[] {
  const byId = new Map(subagents.map((agent) => [agent.id, agent]));
  const found: SubagentSummary[] = [];
  const seen = new Set([id]);
  let parentId = byId.get(id)?.parentId ?? null;
  while (parentId !== null && !seen.has(parentId)) {
    const parent = byId.get(parentId);
    if (!parent) break;
    found.push(parent);
    seen.add(parentId);
    parentId = parent.parentId;
  }
  return found;
}

/**
 * How a sidebar row stands to what the page shows: `current` is the one
 * thing shown, the innermost; `holds-current` is a row it is under.
 */
export type RowMark = "current" | "holds-current" | "";

export function rowMark(
  row: Place,
  at: Place | null,
  subagents: SubagentSummary[],
): RowMark {
  if (!at || at.sessionId !== row.sessionId) return "";
  if (row.subagentId === at.subagentId) return "current";
  if (at.subagentId === null) return "";
  if (row.subagentId === null) return "holds-current";
  return ancestors(subagents, at.subagentId).some((agent) =>
      agent.id === row.subagentId
    )
    ? "holds-current"
    : "";
}

/**
 * How a dot under a folded row is drawn: a session's status, or a
 * sub-agent's state (`running` drawn as `working`).
 */
export type DotTone =
  | "waiting"
  /** A session with words the human has not seen. */
  | "unread"
  | "working"
  | "error"
  | "failed"
  | "listening"
  | "idle"
  | "stopped"
  | "done";

/** One thing directly under a row, as a dot stands for it. */
export interface DotSource {
  id: string;
  kind: "session" | "subagent";
  title: string;
  /** Its own tone, before what is under it is counted. */
  tone: DotTone;
  /** Its own status in words. */
  status: string;
  /** Its service and model, if it has its own. */
  model: string;
  /** What is live under it, at any depth. */
  below: { working: number; needsYou: number };
}

/** A dot as the row draws it. */
export interface UnderDot extends DotSource {
  /** The tone drawn: its own, raised to the most urgent under it. */
  shown: DotTone;
  /** The words its bubble shows, after the title. */
  detail: string;
}

/** At most this many dots under a row; the rest are a "+N". */
export const DOT_CAP = 12;

/**
 * The tone a dot is drawn in: one waiting on you anywhere under it outranks
 * its own, and one working under it outranks its own unless that is
 * already live or failed.
 */
export function shownTone(
  tone: DotTone,
  below: { working: number; needsYou: number },
): DotTone {
  if (below.needsYou > 0) return "waiting";
  if (
    below.working > 0 &&
    !["waiting", "working", "error", "failed"].includes(tone)
  ) return "working";
  return tone;
}

const DOT_RANK: Record<DotTone, number> = {
  waiting: 0,
  working: 1,
  error: 2,
  failed: 2,
  unread: 2,
  listening: 3,
  idle: 3,
  stopped: 3,
  done: 3,
};

/**
 * The dots a folded row shows of what is directly under it, given in the
 * order made: what waits on you first, then what works, then what failed
 * or is unread, then the rest as made. Past `cap`, `more` counts what is left out.
 */
export function underDots(
  sources: DotSource[],
  cap = DOT_CAP,
): { dots: UnderDot[]; more: number } {
  const dots = sources
    .map((source, index) => {
      const shown = shownTone(source.tone, source.below);
      const live = [
        ...(source.below.needsYou > 0
          ? [
            `${source.below.needsYou} under it need${
              source.below.needsYou === 1 ? "s" : ""
            } you`,
          ]
          : []),
        ...(source.below.working > 0
          ? [`${source.below.working} under it working`]
          : []),
      ];
      const detail = [
        source.status,
        ...live,
        ...(source.model ? [source.model] : []),
      ]
        .join(" · ");
      return { dot: { ...source, shown, detail }, index };
    })
    .sort((a, b) =>
      DOT_RANK[a.dot.shown] - DOT_RANK[b.dot.shown] || a.index - b.index
    )
    .map(({ dot }) => dot);
  const shown = dots.length > cap ? dots.slice(0, cap - 1) : dots;
  return { dots: shown, more: dots.length - shown.length };
}

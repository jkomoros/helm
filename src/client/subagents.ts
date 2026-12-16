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

export const SUBAGENT_STATE_LABEL: Record<SubagentState, string> = {
  running: "running",
  done: "done",
  failed: "failed",
  stopped: "stopped",
};

/**
 * Which rows of the sidebar are expanded, by session or sub-agent id. Kept
 * in the tab, like drafts, so a reload leaves the sidebar as it was.
 */
export class RailState {
  #storage: Storage | null;
  #open = new Set<string>();

  constructor(storage: Storage | null) {
    this.#storage = storage;
    try {
      const saved = JSON.parse(storage?.getItem(STORE) ?? "[]");
      if (Array.isArray(saved)) {
        for (const id of saved) if (typeof id === "string") this.#open.add(id);
      }
    } catch {
      // Unreadable, everything starts closed.
    }
  }

  isOpen(id: string): boolean {
    return this.#open.has(id);
  }

  toggle(id: string): void {
    if (!this.#open.delete(id)) this.#open.add(id);
    this.#save();
  }

  /** Opens a row, if it is closed. */
  open(id: string): void {
    if (this.#open.has(id)) return;
    this.#open.add(id);
    this.#save();
  }

  #save(): void {
    try {
      this.#storage?.setItem(STORE, JSON.stringify([...this.#open]));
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
}

/**
 * How the sessions below one stand, at any depth: each counted once, a loop
 * in stored links counted no further.
 */
export function tallyBelow<T extends { id: string }>(
  id: string,
  childrenOf: (id: string) => T[],
  stateOf: (session: T) => "working" | "needs-you" | null,
): { working: number; needsYou: number } {
  const tally = { working: 0, needsYou: 0 };
  const seen = new Set([id]);
  const walk = (at: string) => {
    for (const child of childrenOf(at)) {
      if (seen.has(child.id)) continue;
      seen.add(child.id);
      const state = stateOf(child);
      if (state === "working") tally.working++;
      else if (state === "needs-you") tally.needsYou++;
      walk(child.id);
    }
  };
  walk(id);
  return tally;
}

/**
 * The line a folded row shows under it, so nothing live is hidden by the
 * fold: empty when nothing under it is working or waiting on you.
 */
export function underLine(under: Under): string {
  if (under.working === 0 && under.needsYou === 0) return "";
  return [
    `${under.total} sub-agent${under.total === 1 ? "" : "s"}`,
    ...(under.needsYou > 0
      ? [`${under.needsYou} need${under.needsYou === 1 ? "s" : ""} you`]
      : []),
    ...(under.working > 0 ? [`${under.working} working`] : []),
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

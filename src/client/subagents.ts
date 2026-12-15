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
export function runningIn(nodes: SubagentNode[]): number {
  return nodes.reduce(
    (count, node) =>
      count + (node.agent.state === "running" ? 1 : 0) +
      runningIn(node.children),
    0,
  );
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
    try {
      this.#storage?.setItem(STORE, JSON.stringify([...this.#open]));
    } catch {
      // Kept for this page only.
    }
  }
}

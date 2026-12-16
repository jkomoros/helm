/**
 * Renaming a session, by the user or by the agent in it.
 *
 * Each rename is logged as a `helm.renamed` event, saying who did it, so
 * the log can tell whether the user named the session: an agent may rename
 * its own session (the bus tool `rename_session`) only while the user has
 * not, at most once an hour, to a short title. The small model that names a
 * new session from its prompt is not logged here, and gives way to either.
 */

import type { NewEvent, Store } from "./store.ts";

export const RENAMED_KIND = "helm.renamed";
/** The longest title an agent may give its session. */
export const MAX_AGENT_TITLE = 60;
/** The longest reason an agent's rename keeps. */
export const MAX_RENAME_REASON = 200;
/** How long an agent waits between renames of its session. */
export const AGENT_RENAME_INTERVAL_MS = 3_600_000;

/** `native` of a `helm.renamed` event. */
export interface Renamed {
  type: "human" | "agent";
  from: string;
  to: string;
  /** A login for the user's; `session:<id>` for the agent's. */
  issuedBy: string;
  /** The agent's; the user gives none. */
  reason?: string;
}

export function renamedEvent(native: Renamed): NewEvent {
  const change = `“${native.from}” → “${native.to}”`;
  return {
    source: "helm",
    kind: RENAMED_KIND,
    role: "system",
    text: native.type === "agent"
      ? `Renamed by the agent: ${change}` +
        (native.reason ? ` (${native.reason})` : "")
      : `Renamed: ${change}`,
    toolName: null,
    toolUseId: null,
    parentToolUseId: null,
    native,
  };
}

/**
 * Why the agent in a session may not rename it now, worded for the agent;
 * null if it may.
 */
export function agentRenameRefusal(
  store: Store,
  sessionId: string,
  now: number,
): string | null {
  if (store.lastEventOfKind(sessionId, RENAMED_KIND, "human")) {
    return "the user named this session, so only the user renames it.";
  }
  const last = store.lastEventOfKind(sessionId, RENAMED_KIND, "agent");
  if (last && now - Date.parse(last.ts) < AGENT_RENAME_INTERVAL_MS) {
    const minutes = Math.ceil(
      (AGENT_RENAME_INTERVAL_MS - (now - Date.parse(last.ts))) / 60_000,
    );
    return `this session was renamed by its agent less than an hour ago; ` +
      `it may be renamed again in ${minutes} minute(s).`;
  }
  return null;
}

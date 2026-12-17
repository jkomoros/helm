/**
 * Keepers: words of the agent's the user pinned in a notes session, a line
 * worth keeping from a riff, listed on its overview with a copy button. Each
 * keep, and each unkeep, is an event in the session's own log; the list is
 * folded from them (`OverviewFold`). Only the user's own tap keeps or
 * unkeeps; the agent is not told.
 */

import { fromHuman } from "./bus.ts";
import type { NewEvent } from "./store.ts";

export const KEEPER_KIND = "helm.keeper";
export const MAX_KEEPER = 20_000;

/** `native` of a `helm.keeper` event. */
export type KeeperEvent =
  | {
    op: "keep";
    /** The words kept, as they were when kept. */
    text: string;
    /** The event in the log they were kept from, when there is one. */
    source: number | null;
    issuedBy: string;
    origin: { kind: "human"; issuedBy: string };
  }
  | {
    op: "unkeep";
    /** The seq of the keep it takes off the list. */
    keeper: number;
    issuedBy: string;
    origin: { kind: "human"; issuedBy: string };
  };

export class KeeperError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

function requireUser(issuedBy: string): void {
  if (!fromHuman(issuedBy)) {
    throw new KeeperError("not-the-user", "Only the user keeps words.");
  }
}

/** The user keeps `text`, read from the event at `source` if one. */
export function keepOf(
  text: string,
  source: number | null,
  issuedBy: string,
): KeeperEvent {
  requireUser(issuedBy);
  const kept = text.trim();
  if (!kept) throw new KeeperError("empty", "There are no words to keep.");
  if (kept.length > MAX_KEEPER) {
    throw new KeeperError(
      "too-long",
      `A keeper is at most ${MAX_KEEPER} characters.`,
    );
  }
  return {
    op: "keep",
    text: kept,
    source,
    issuedBy,
    origin: { kind: "human", issuedBy },
  };
}

/** The user takes a keeper off the list; `kept` says whether it is on it. */
export function unkeepOf(
  keeper: number,
  kept: boolean,
  issuedBy: string,
): KeeperEvent {
  requireUser(issuedBy);
  if (!kept) {
    throw new KeeperError("not-kept", "That is not on the Keepers list.");
  }
  return {
    op: "unkeep",
    keeper,
    issuedBy,
    origin: { kind: "human", issuedBy },
  };
}

export function keeperEvent(native: KeeperEvent): NewEvent {
  return {
    source: "helm",
    kind: KEEPER_KIND,
    role: "system",
    text: native.op === "keep" ? "Kept for Keepers" : "Taken off Keepers",
    toolName: null,
    toolUseId: null,
    parentToolUseId: null,
    native,
  };
}

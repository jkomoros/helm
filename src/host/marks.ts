/**
 * Marks: the user saying "this message is the pitch" (or the plan, or what
 * done means). A mark is an event in the session's own log that holds helm's
 * copy of the message as it was when marked, so the overview can show it
 * without the transcript, and a later edit of the log (deltas are deleted
 * when their message lands) cannot change what was marked.
 *
 * Marks are the user's alone: they come from a command of the web half, never
 * from an agent. So is a decision on one. `docs/overview.md` has the design.
 */

import { spokenText } from "./dialect.ts";
import { fromHuman, humanTyped } from "./bus.ts";
import type { NewEvent } from "./store.ts";
import type { EventRecord } from "./types.ts";

export const MARK_KIND = "helm.mark";
export const DECIDED_KIND = "helm.decided";

/** Labels the page knows how to draw; any other is shown as written. */
export const KNOWN_LABELS = ["pitch", "plan", "done-when"] as const;
/** The label that only the user's own words may carry. */
export const DONE_WHEN = "done-when";
export const MAX_LABEL = 40;
export const MAX_NOTE = 4000;

export type MarkOrigin = { kind: "human"; issuedBy: string } | {
  kind: "agent";
};

/** `native` of a `helm.mark` event. */
export interface MarkEvent {
  label: string;
  op: "mark" | "unmark";
  /** helm's copy of the message, as it was when marked. Empty to unmark. */
  text: string;
  /** Where the message is in the log: the events it was read from. */
  source: { from: number; to: number; turnEnd?: number } | null;
  /** Who it was said by: the agent, or the user's own prompt. */
  author: "agent" | "user" | null;
  origin: MarkOrigin;
  /** The seq of the mark of this label it replaces, if any. */
  supersedes: number | null;
}

/** `native` of a `helm.decided` event. */
export interface DecidedEvent {
  /** The seq of the `helm.mark` decided on. */
  mark: number;
  verdict: "approve" | "revise";
  note?: string;
  issuedBy: string;
}

export class MarkError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A label as stored: one line, trimmed, lower case, bounded. */
export function markLabel(raw: string): string {
  const label = raw.replace(/\s+/g, " ").trim().toLowerCase();
  if (!label) throw new MarkError("bad-label", "A mark needs a label.");
  if (label.length > MAX_LABEL) {
    throw new MarkError(
      "bad-label",
      `A label is at most ${MAX_LABEL} characters.`,
    );
  }
  return label;
}

/** Only the user's own tap marks or decides: never an agent, never helm. */
export function requireUser(issuedBy: string, what: string): void {
  if (!fromHuman(issuedBy)) {
    throw new MarkError("not-the-user", `Only the user ${what}.`);
  }
}

/**
 * What the user marks with `label` at `target`: the event in the session's
 * log they chose. An agent's whole message (or the turn end that carries
 * one), or a prompt the user typed. `done-when` is the user's own words
 * only. Throws a MarkError saying why not.
 */
export function markOf(
  target: EventRecord | undefined,
  label: string,
  issuedBy: string,
  current: EventRecord | undefined,
): MarkEvent {
  requireUser(issuedBy, "marks a message");
  if (!target) {
    throw new MarkError("no-message", "There is no such message to mark.");
  }
  if (target.parentToolUseId) {
    throw new MarkError(
      "not-the-session",
      "That message is a sub-agent's, not the session's.",
    );
  }
  let text: string | null = null;
  let author: MarkEvent["author"] = null;
  if (target.kind === "helm.prompt") {
    if (!humanTyped(target)) {
      throw new MarkError(
        "not-the-user",
        "That prompt is not one the user typed.",
      );
    }
    const native = isRecord(target.native) ? target.native : {};
    text = typeof native.typed === "string"
      ? native.typed
      : typeof native.text === "string"
      ? native.text
      : target.text;
    author = "user";
  } else if (target.kind === "assistant" || target.kind === "result") {
    if (label === DONE_WHEN) {
      throw new MarkError(
        "done-when-is-yours",
        "What done means is marked on a message you typed, not on the " +
          "agent's.",
      );
    }
    text = spokenText(target.native);
    author = "agent";
  }
  text = text?.trim() ?? null;
  if (!text) {
    throw new MarkError(
      "not-a-message",
      "Only a whole message the agent said, or one you typed, can be marked.",
    );
  }
  return {
    label,
    op: "mark",
    text,
    source: {
      from: target.seq,
      to: target.seq,
      ...(target.kind === "result" ? { turnEnd: target.seq } : {}),
    },
    author,
    origin: { kind: "human", issuedBy },
    supersedes: current?.seq ?? null,
  };
}

/** Takes the current mark of `label` away; earlier versions stay in the log. */
export function unmarkOf(
  label: string,
  issuedBy: string,
  current: EventRecord | undefined,
): MarkEvent {
  requireUser(issuedBy, "unmarks a message");
  const was = current?.native as MarkEvent | undefined;
  if (!current || was?.op !== "mark") {
    throw new MarkError("not-marked", `Nothing is marked "${label}".`);
  }
  return {
    label,
    op: "unmark",
    text: "",
    source: null,
    author: null,
    origin: { kind: "human", issuedBy },
    supersedes: current.seq,
  };
}

/**
 * The user's decision on a mark: approve it, or send it back. Only on a mark
 * that is still current, so a decision always reads as about what is shown.
 */
export function decisionOf(
  mark: EventRecord | undefined,
  current: EventRecord | undefined,
  verdict: unknown,
  note: string | undefined,
  issuedBy: string,
): DecidedEvent {
  requireUser(issuedBy, "decides on a pitch");
  if (verdict !== "approve" && verdict !== "revise") {
    throw new MarkError("bad-verdict", "A decision is approve or revise.");
  }
  if (!mark || mark.kind !== MARK_KIND) {
    throw new MarkError("no-mark", "There is no such mark to decide on.");
  }
  if ((mark.native as MarkEvent).op !== "mark" || current?.seq !== mark.seq) {
    throw new MarkError(
      "superseded",
      "That mark has been replaced since; decide on the newest.",
    );
  }
  const trimmed = note?.trim().slice(0, MAX_NOTE);
  return {
    mark: mark.seq,
    verdict,
    ...(trimmed ? { note: trimmed } : {}),
    issuedBy,
  };
}

/** A helm event of the user's, for the log. */
export function markEvent(native: MarkEvent): NewEvent {
  return {
    source: "helm",
    kind: MARK_KIND,
    role: "system",
    text: native.op === "mark"
      ? `Marked as ${native.label}`
      : `Unmarked ${native.label}`,
    toolName: null,
    toolUseId: null,
    parentToolUseId: null,
    native,
  };
}

export function decidedEvent(native: DecidedEvent): NewEvent {
  return {
    source: "helm",
    kind: DECIDED_KIND,
    role: "system",
    text: native.verdict === "approve" ? "Approved" : "Pushed back",
    toolName: null,
    toolUseId: null,
    parentToolUseId: null,
    native,
  };
}

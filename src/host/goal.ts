/**
 * A session's goal: a short paragraph, long-lived, of what must be true
 * before the session is done. It heads the overview, so the user can
 * reorient at a glance, and agents are reminded of it when helm resumes or
 * wakes them.
 *
 * The agent sets it with the bus tool `set_goal`; the user edits it on the
 * overview (the `set-goal` command). Each is a `helm.goal` event naming the
 * one it supersedes, so every version stays in the log. Only a command of
 * the user's writes one of human origin; an edit of the user's is told to
 * the agent once, on helm's channel (`helm.goal.told`).
 * `docs/overview.md` has the design.
 */

import { fromHuman } from "./bus.ts";
import type { NewEvent } from "./store.ts";
import type { EventRecord, OverviewGoal } from "./types.ts";

export const GOAL_KIND = "helm.goal";
/** The agent was told, on helm's channel, of the user's edit it names. */
export const GOAL_TOLD_KIND = "helm.goal.told";
export const GOAL_KINDS = [GOAL_KIND, GOAL_TOLD_KIND];

/** A goal is one to three sentences, not a plan. */
export const MAX_GOAL = 500;

/** `native` of a `helm.goal` event. */
export interface GoalEvent {
  text: string;
  origin: { kind: "agent" } | { kind: "human"; issuedBy: string };
  /** The seq of the version it replaces; null for the first. */
  supersedes: number | null;
  /** The user's edit: what they typed, which may be relayed as theirs. */
  typed?: string;
  issuedBy?: string;
}

/** `native` of a `helm.goal.told` event. */
export interface GoalTold {
  /** The seq of the user's `helm.goal` the agent was told. */
  goal: number;
}

export class GoalError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

interface Version {
  seq: number;
  ts: string;
  native: GoalEvent;
}

/** One session's goal, kept up event by event. */
export class GoalFold {
  #versions: Version[] = [];
  #told = new Set<number>();

  /** Takes one event in; true if it was one of the fold's. */
  apply(event: EventRecord): boolean {
    // Only helm writes these; nothing a provider reports is taken as one.
    if (event.source !== "helm") return false;
    if (event.kind === GOAL_KIND) {
      this.#versions.push({
        seq: event.seq,
        ts: event.ts,
        native: event.native as GoalEvent,
      });
      return true;
    }
    if (event.kind === GOAL_TOLD_KIND) {
      const seq = (event.native as GoalTold)?.goal;
      if (typeof seq === "number") this.#told.add(seq);
      return true;
    }
    return false;
  }

  /** The goal as it stands, and the version before it; null if none. */
  view(): OverviewGoal | null {
    const current = this.#versions.at(-1);
    if (!current) return null;
    const before = this.#versions.at(-2);
    return {
      seq: current.seq,
      text: current.native.text,
      origin: current.native.origin.kind,
      at: current.ts,
      previous: before
        ? {
          text: before.native.text,
          origin: before.native.origin.kind,
          at: before.ts,
        }
        : null,
    };
  }

  /** The current text, if there is one. */
  text(): string | null {
    return this.#versions.at(-1)?.native.text ?? null;
  }

  /**
   * The user's edit the agent has not been told of: only the current
   * version, and only if it is the user's. One the agent has since refined
   * needs no telling: its own words stand.
   */
  untold(): { seq: number; text: string } | null {
    const current = this.#versions.at(-1);
    if (!current || current.native.origin.kind !== "human") return null;
    if (this.#told.has(current.seq)) return null;
    return { seq: current.seq, text: current.native.text };
  }

  /**
   * What an agent's `set_goal` becomes, or a GoalError. Nothing the agent
   * passes chooses the origin: it is always the agent's.
   */
  agentSet(raw: unknown): GoalEvent {
    const text = clean(raw);
    return {
      text,
      origin: { kind: "agent" },
      supersedes: this.#versions.at(-1)?.seq ?? null,
    };
  }

  /** The user's edit, or a GoalError. Only a command of the user's. */
  userSet(raw: unknown, issuedBy: string): GoalEvent {
    if (!fromHuman(issuedBy)) {
      throw new GoalError("not-the-user", "Only the user edits a goal here.");
    }
    const text = clean(raw);
    if (text === this.text()) {
      throw new GoalError("unchanged", "That is the goal already.");
    }
    return {
      text,
      origin: { kind: "human", issuedBy },
      supersedes: this.#versions.at(-1)?.seq ?? null,
      typed: text,
      issuedBy,
    };
  }
}

function clean(raw: unknown): string {
  if (typeof raw !== "string") {
    throw new GoalError("bad-text", "text must be a string.");
  }
  const text = raw.replace(/\s+/g, " ").trim();
  if (!text) throw new GoalError("bad-text", "A goal needs its text.");
  if (text.length > MAX_GOAL) {
    throw new GoalError(
      "too-long",
      `A goal is one to three sentences, at most ${MAX_GOAL} characters; ` +
        `this is ${text.length}. Say what must be true when the session is ` +
        "done, not how.",
    );
  }
  return text;
}

export function foldGoal(events: EventRecord[]): GoalFold {
  const fold = new GoalFold();
  for (const event of events) fold.apply(event);
  return fold;
}

/** Whether a logged goal is the user's own edit, whose words are theirs. */
export function humanGoal(event: EventRecord): boolean {
  if (event.kind !== GOAL_KIND || event.source !== "helm") return false;
  const native = event.native as GoalEvent | null;
  return native?.origin?.kind === "human" &&
    typeof native.typed === "string" && fromHuman(native.issuedBy);
}

/**
 * A goal as it goes inside helm's framing: it cannot close the quote or the
 * bracket, nor open a `[helm:` of its own.
 */
function framed(text: string): string {
  return text.replace(/\[/g, "(").replace(/\]/g, ")").replace(/[“”]/g, '"');
}

/** What helm tells the agent, on its own channel, of the user's edit. */
export function changedGoalNote(text: string, canSet: boolean): string {
  return `The user changed this session's goal to: “${framed(text)}”\n` +
    "Work toward it from here" +
    (canSet
      ? "; refine it with set_goal only if the scope changes again."
      : ".");
}

/**
 * The goal, as helm puts it before the input that resumes or wakes an
 * agent: never on an ordinary turn.
 */
export function goalReminder(
  goal: { text: string; origin: "agent" | "human" },
  canSet: boolean,
): string {
  return `This session's goal (${
    goal.origin === "human" ? "set by the user" : "as you last set it"
  }): “${framed(goal.text)}”\n` +
    "Keep your work within it" +
    (canSet
      ? ", or update it with set_goal if the user widened the scope."
      : ".");
}

function helmEvent(
  kind: string,
  text: string | null,
  native: unknown,
): NewEvent {
  return {
    source: "helm",
    kind,
    role: "system",
    text,
    toolName: null,
    toolUseId: null,
    parentToolUseId: null,
    native,
  };
}

export function goalEvent(native: GoalEvent): NewEvent {
  return helmEvent(
    GOAL_KIND,
    native.origin.kind === "human"
      ? `You set the goal: ${native.text}`
      : `The agent ${
        native.supersedes === null ? "set" : "updated"
      } the goal: ${native.text}`,
    native,
  );
}

export function goalToldEvent(native: GoalTold): NewEvent {
  return helmEvent(
    GOAL_TOLD_KIND,
    "helm told the agent the goal you set",
    native,
  );
}

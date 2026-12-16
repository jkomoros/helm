/**
 * Assumptions: the judgement calls an agent makes while it works, each noted
 * in one sentence so the user can see it on the overview and settle it
 * without reading the chat.
 *
 * An agent notes one with the bus tool `note_assumption`, which may name an
 * earlier one it drops (`replaces`): that one is shown as superseded, never
 * deleted. The user locks one (a record, and a note on helm's channel to the
 * agent) or rejects one (with a message of their own, sent first). Only the
 * user settles; an agent cannot replace what the user locked.
 * `docs/overview.md` has the design.
 */

import { fromHuman } from "./bus.ts";
import type { NewEvent } from "./store.ts";
import type { EventRecord, OverviewAssumption } from "./types.ts";

export const ASSUMPTION_KIND = "helm.assumption";
export const ASSUMPTION_SETTLED_KIND = "helm.assumption.settled";
/** The agent was told, on helm's channel, of the locks it names. */
export const ASSUMPTION_TOLD_KIND = "helm.assumption.told";
export const ASSUMPTION_KINDS = [
  ASSUMPTION_KIND,
  ASSUMPTION_SETTLED_KIND,
  ASSUMPTION_TOLD_KIND,
];

/** The longest an assumption may be: one sentence, not an essay. */
export const MAX_ASSUMPTION = 300;
/** How many may wait on the user at once, per session. */
export const MAX_OPEN = 20;
const MAX_NOTE = 4000;

/** `native` of a `helm.assumption` event. Always the agent's. */
export interface AssumptionEvent {
  id: string;
  text: string;
  replaces?: string;
  origin: { kind: "agent" };
}

/** `native` of a `helm.assumption.settled` event. Always the user's. */
export interface AssumptionSettled {
  assumption: string;
  verdict: "lock" | "reject";
  note?: string;
  issuedBy: string;
  origin: { kind: "human"; issuedBy: string };
}

/** `native` of a `helm.assumption.told` event. */
export interface AssumptionTold {
  /** The seqs of the `helm.assumption.settled` locks the agent was told. */
  settled: number[];
}

export class AssumptionError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

interface Logged<T> {
  seq: number;
  ts: string;
  native: T;
}

/** One session's assumptions, kept up event by event. */
export class AssumptionFold {
  #notes: Logged<AssumptionEvent>[] = [];
  #settled = new Map<string, Logged<AssumptionSettled>>();
  #supersededBy = new Map<string, string>();
  #told = new Set<number>();

  /** Takes one event in; true if it was one of the fold's. */
  apply(event: EventRecord): boolean {
    // Only helm writes these; nothing a provider reports is taken as one.
    if (event.source !== "helm") return false;
    switch (event.kind) {
      case ASSUMPTION_KIND: {
        const native = event.native as AssumptionEvent;
        this.#notes.push(logged(event, native));
        if (native.replaces) {
          this.#supersededBy.set(native.replaces, native.id);
        }
        return true;
      }
      case ASSUMPTION_SETTLED_KIND: {
        const native = event.native as AssumptionSettled;
        // The first settles it; the host refuses a second.
        if (!this.#settled.has(native.assumption)) {
          this.#settled.set(native.assumption, logged(event, native));
        }
        return true;
      }
      case ASSUMPTION_TOLD_KIND:
        for (const seq of (event.native as AssumptionTold).settled ?? []) {
          this.#told.add(seq);
        }
        return true;
    }
    return false;
  }

  #state(id: string): OverviewAssumption["state"] {
    // A rejected one the agent replaced reads as replaced: the new one is
    // what stands. A locked one is never replaced.
    if (this.#supersededBy.has(id)) return "superseded";
    const settled = this.#settled.get(id);
    if (settled) {
      return settled.native.verdict === "lock" ? "locked" : "rejected";
    }
    return "open";
  }

  /** Every assumption, oldest first, each with where it stands. */
  view(): OverviewAssumption[] {
    return this.#notes.map((note) => {
      const settled = this.#settled.get(note.native.id);
      const by = this.#supersededBy.get(note.native.id);
      return {
        id: note.native.id,
        seq: note.seq,
        text: note.native.text,
        at: note.ts,
        state: this.#state(note.native.id),
        ...(note.native.replaces ? { replaces: note.native.replaces } : {}),
        ...(by ? { supersededBy: by } : {}),
        settled: settled
          ? {
            verdict: settled.native.verdict,
            ...(settled.native.note ? { note: settled.native.note } : {}),
            at: settled.ts,
          }
          : null,
      };
    });
  }

  has(id: string): boolean {
    return this.#notes.some((note) => note.native.id === id);
  }

  text(id: string): string | undefined {
    return this.#notes.find((note) => note.native.id === id)?.native.text;
  }

  openCount(): number {
    return this.#notes.filter((note) => this.#state(note.native.id) === "open")
      .length;
  }

  /** The id the next one gets: a1, a2, … in the order they were noted. */
  nextId(): string {
    return `a${this.#notes.length + 1}`;
  }

  /** Locks the agent has not been told of yet, oldest first. */
  untold(): { seq: number; id: string; text: string }[] {
    return [...this.#settled.values()]
      .filter((each) =>
        each.native.verdict === "lock" && !this.#told.has(each.seq)
      )
      .sort((a, b) => a.seq - b.seq)
      .map((each) => ({
        seq: each.seq,
        id: each.native.assumption,
        text: this.text(each.native.assumption) ?? "",
      }));
  }

  /**
   * What an agent's `note_assumption` call becomes, or an AssumptionError
   * saying why not. Nothing the agent passes chooses the origin or settles
   * anything.
   */
  note(raw: unknown, replaces: unknown): AssumptionEvent {
    if (typeof raw !== "string") {
      throw new AssumptionError("bad-text", "text must be a string.");
    }
    const text = raw.replace(/\s+/g, " ").trim();
    if (!text) {
      throw new AssumptionError("bad-text", "An assumption needs its text.");
    }
    if (text.length > MAX_ASSUMPTION) {
      throw new AssumptionError(
        "too-long",
        `An assumption is one sentence, at most ${MAX_ASSUMPTION} ` +
          `characters; this is ${text.length}. Say the one decision.`,
      );
    }
    let replacing: string | undefined;
    if (replaces !== undefined && replaces !== null && replaces !== "") {
      if (typeof replaces !== "string" || !this.has(replaces.trim())) {
        throw new AssumptionError(
          "no-assumption",
          `You have noted no assumption "${String(replaces)}".`,
        );
      }
      replacing = replaces.trim();
      const state = this.#state(replacing);
      if (state === "locked") {
        throw new AssumptionError(
          "locked",
          `The user locked ${replacing}; you cannot replace it. If it must ` +
            "change, ask the user, and they can say so.",
        );
      }
      if (state === "superseded") {
        throw new AssumptionError(
          "superseded",
          `${replacing} was already replaced by ` +
            `${this.#supersededBy.get(replacing)}.`,
        );
      }
    }
    // Replacing an open one leaves the count as it was.
    const freed = replacing && this.#state(replacing) === "open" ? 1 : 0;
    if (this.openCount() - freed >= MAX_OPEN) {
      throw new AssumptionError(
        "too-many",
        `${MAX_OPEN} of your assumptions already wait on the user. Note ` +
          "only those where a wrong guess would be costly, or replace one.",
      );
    }
    return {
      id: this.nextId(),
      text,
      ...(replacing ? { replaces: replacing } : {}),
      origin: { kind: "agent" },
    };
  }

  /**
   * The user's lock or reject of an open assumption, or an AssumptionError.
   * Only a command of the user's settles one: never an agent, never helm.
   */
  settle(
    id: unknown,
    verdict: unknown,
    note: string | undefined,
    issuedBy: string,
  ): AssumptionSettled {
    if (!fromHuman(issuedBy)) {
      throw new AssumptionError(
        "not-the-user",
        "Only the user settles an assumption.",
      );
    }
    if (verdict !== "lock" && verdict !== "reject") {
      throw new AssumptionError("bad-verdict", "A verdict is lock or reject.");
    }
    if (typeof id !== "string" || !this.has(id)) {
      throw new AssumptionError("no-assumption", "No such assumption.");
    }
    const state = this.#state(id);
    if (state !== "open") {
      throw new AssumptionError(
        state === "superseded" ? "superseded" : "settled",
        state === "superseded"
          ? "The agent has replaced that assumption since."
          : `That assumption is ${state} already.`,
      );
    }
    const trimmed = note?.trim().slice(0, MAX_NOTE);
    return {
      assumption: id,
      verdict,
      ...(trimmed ? { note: trimmed } : {}),
      issuedBy,
      origin: { kind: "human", issuedBy },
    };
  }
}

function logged<T>(event: EventRecord, native: T): Logged<T> {
  return { seq: event.seq, ts: event.ts, native };
}

export function foldAssumptions(events: EventRecord[]): AssumptionFold {
  const fold = new AssumptionFold();
  for (const event of events) fold.apply(event);
  return fold;
}

/**
 * helm's framing of a message that rejects an assumption: the agent's own
 * words, named as such, before what the user typed.
 */
export function rejectFrame(id: string, text: string): string {
  return `[helm: the user rejects your assumption ${id}: “${text}”. ` +
    "What they typed about it follows.]";
}

/**
 * helm's framing of the user's comments on the agent's words: each quote
 * named as the agent's, in helm's voice, and after it only what the user
 * typed about it.
 */
export function commentsFrame(
  comments: { quote: string; text: string }[],
): string {
  // Every line of a quote starts with "> ", so nothing in the agent's words
  // can pass for helm's or the user's.
  const quoted = (text: string) =>
    text.trim().split("\n").map((line) => `> ${line}`).join("\n");
  return [
    `[helm: the user commented on ${
      comments.length === 1 ? "a passage" : `${comments.length} passages`
    } of yours. Each passage is your own words, as helm copied them, with ` +
    '"> " before every line of it; only the unmarked lines after each ' +
    "are the user's.]",
    ...comments.map((comment, index) =>
      `Passage ${index + 1}, your words:\n${
        quoted(comment.quote)
      }\nThe user's comment on it:\n${comment.text.trim()}`
    ),
  ].join("\n\n");
}

/** What helm tells the agent, on its own channel, of a lock. */
export function lockedNote(locks: { id: string; text: string }[]): string {
  const lines = locks.map((lock) =>
    `The user locked your assumption ${lock.id}: “${lock.text}”`
  );
  return [
    ...lines,
    "Hold to " + (locks.length === 1 ? "it" : "them") + ". If one must " +
    "change, ask the user; note_assumption cannot replace a locked one.",
  ].join("\n");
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

export function assumptionEvent(native: AssumptionEvent): NewEvent {
  return helmEvent(
    ASSUMPTION_KIND,
    native.replaces
      ? `The agent assumes (${native.id}, replacing ${native.replaces}): ` +
        native.text
      : `The agent assumes (${native.id}): ${native.text}`,
    native,
  );
}

export function settledEvent(native: AssumptionSettled): NewEvent {
  return helmEvent(
    ASSUMPTION_SETTLED_KIND,
    native.verdict === "lock"
      ? `You locked assumption ${native.assumption}`
      : `You rejected assumption ${native.assumption}`,
    native,
  );
}

export function toldEvent(native: AssumptionTold, ids: string[]): NewEvent {
  return helmEvent(
    ASSUMPTION_TOLD_KIND,
    `helm told the agent you locked ${ids.join(", ")}`,
    native,
  );
}

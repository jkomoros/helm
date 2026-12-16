/**
 * The record of which instructions from claims each session was given, and
 * the note a running session gets when they change.
 *
 * A session's agent is given the instructions in its system prompt, worked
 * out again each time its process starts or resumes. A process that runs on
 * keeps what it started with. So helm records what each start gave
 * (`helm.instructions`, `how: "start" | "resume"`), and before the next input
 * to a running process whose instructions have since changed, it gives the
 * agent the new ones in a note on helm's channel (`how: "note"`). The note is
 * quiet: it starts no turn, it is read with the input it comes before, and it
 * is not the user's words, so it is never read for steers and spends no bus
 * budget. A provider that takes no quiet input (Codex, Antigravity today)
 * keeps what it has until its process next starts, and the log says so once
 * (`how: "kept"`, with the revision it waits for in `pending`).
 *
 * This is provisional: the user has not decided how a running session should
 * learn of a change. The other choices were to restart it, which loses a
 * running turn and is not helm's to do, or to say nothing until it next
 * starts, which can be days for a session kept busy.
 */

import type { Told } from "./instructions.ts";
import { digest } from "./policy.ts";

export const TOLD_KIND = "helm.instructions";

/** The revision of being told nothing: a session with no record has it. */
export const TOLD_NOTHING = digest("");

/** `native` of a `helm.instructions` event. */
export interface ToldEvent {
  /**
   * `start`, `resume`: in the system prompt of a process that started.
   * `note`: in a note to a running process. `kept`: changed, and the running
   * process could not be told; it still has `revision`.
   */
  how: "start" | "resume" | "note" | "kept";
  /** A digest of the whole text the agent has; the same text, the same. */
  revision: string;
  /** The claims whose lines it holds. */
  claimIds: string[];
  /** Lines left out because a hand-written file it loads already says them. */
  dropped?: { claimId: string; path: string }[];
  /** With `kept`: the revision it is to be given at its next start. */
  pending?: string;
}

/** The line the log shows for one. */
export function toldSummary(
  how: ToldEvent["how"],
  told: Told,
  pending?: Told,
): string {
  const lines = (count: number) =>
    count === 0
      ? "no lines from claims"
      : count === 1
      ? "1 line from claims"
      : `${count} lines from claims`;
  const left = told.dropped.length > 0
    ? `; ${told.dropped.length} left out that a hand-written file already says`
    : "";
  switch (how) {
    case "start":
      return `Started with ${lines(told.claimIds.length)}${left}`;
    case "resume":
      return `Resumed with ${lines(told.claimIds.length)}${left}`;
    case "note":
      return `Told that the instructions from claims changed: now ${
        lines(told.claimIds.length)
      }${left}`;
    case "kept":
      return `The instructions from claims changed (now ${
        lines(pending?.claimIds.length ?? 0)
      }); this provider is told at its next start`;
  }
}

/** The note a running session is given when its instructions change. */
export function changedNote(text: string): string {
  const head = "helm note, not a message from the user: the standing " +
    "preferences helm gives this session from the user's claims have " +
    "changed since your instructions were written.";
  const grants = "Like before, they are preferences, not permissions: they " +
    "grant nothing, allow no act that needs the user's go, and answer no " +
    "permission request.";
  if (!text) {
    return `${head} None of them applies to this session any more: set ` +
      `aside the section headed "Standing preferences, from helm's claims". ` +
      grants;
  }
  return `${head} They now read as follows, and replace that section of ` +
    `your instructions whole. ${grants}\n\n${text}`;
}

/**
 * The phase chip: one small chip on a session's sidebar row naming where it
 * stands, from what the host pushes with its record (`SessionPhase`, folded
 * from its overview and the lifecycle already cached). No fetching here.
 */

import type { SessionPhase, SessionStatus } from "../host/types.ts";

export type ChipTone = "needs" | "failed" | "progress" | "done" | "quiet";

export interface PhaseChip {
  /** A few words: "approve pitch v2", "CI failing", "plan 3/7". */
  text: string;
  /** The whole reason, for its tooltip. */
  title: string;
  tone: ChipTone;
}

/** What else of the row the chip must not repeat. */
export interface RowFacts {
  status: SessionStatus;
  /**
   * The row already says the session needs the user: a held act, a
   * question, a pitch it awaits, usage credits, a held message, a burn.
   */
  needsShown: boolean;
}

const plural = (n: number, one: string, many = `${one}s`) =>
  `${n} ${n === 1 ? one : many}`;

/** "as of 14:05", for what was looked up rather than folded. */
function asOf(phase: SessionPhase): string {
  if (!phase.checkedAt) return "";
  const at = new Date(phase.checkedAt);
  if (Number.isNaN(at.getTime())) return "";
  const time = at.toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
  });
  return ` (as of ${time}, when its overview last looked)`;
}

/**
 * The one chip a row shows, highest first: something needs the user, CI
 * failing, plan progress, CI running, how far it has landed, a pitch not
 * yet decided; else none. A need the row already shows is not repeated.
 */
export function phaseChip(
  phase: SessionPhase | undefined,
  row: RowFacts,
): PhaseChip | null {
  if (!phase) return null;
  const busy = row.status === "working" || row.status === "waiting";
  const pitch = phase.pitch && !phase.pitch.decided ? phase.pitch : null;
  // 1. Something needs the user: a pitch it stopped on, or assumptions.
  if (!row.needsShown) {
    const assumptions = phase.assumptions ?? 0;
    const also = assumptions > 0
      ? `; ${plural(assumptions, "assumption")} open`
      : "";
    if (pitch && !busy) {
      return {
        text: `approve pitch v${pitch.version}`,
        title: `Pitch v${pitch.version} waits for your decision${also}`,
        tone: "needs",
      };
    }
    if (assumptions > 0) {
      return {
        text: `${plural(assumptions, "assumption")} open`,
        title: `${
          plural(assumptions, "assumption")
        } open: lock or reject on its overview`,
        tone: "needs",
      };
    }
  }
  // An answer the user asked to be told of and has not acknowledged: a
  // quiet line in Needs you, until they do. An unflagged one is on the
  // overview alone, with no chip.
  if (phase.answer?.flagged && !busy) {
    const ready = phase.answer.ready ?? 1;
    return {
      text: ready > 1 ? `${ready} answers` : "answer",
      title: ready > 1
        ? `${ready} answers to your messages, on its overview until you mark them read`
        : "An answer to your message, on its overview until you mark it read",
      tone: "quiet",
    };
  }
  // 2. CI failing.
  if (phase.ci?.state === "failing") {
    return {
      text: "CI failing",
      title: `CI: ${phase.ci.text || "failing"}${asOf(phase)}`,
      tone: "failed",
    };
  }
  // 3. Plan progress.
  if (phase.plan) {
    const { version, done, total } = phase.plan;
    return {
      text: `plan ${done}/${total}`,
      title: `Plan v${version}: ${done} of ${total} done`,
      tone: "progress",
    };
  }
  // 4. CI running.
  if (phase.ci?.state === "pending") {
    return {
      text: `CI ${phase.ci.progress}`,
      title: `CI: ${phase.ci.text || "running"}${asOf(phase)}`,
      tone: "progress",
    };
  }
  // 5. Lifecycle: the furthest stage reached.
  if (phase.reached) {
    return {
      text: phase.reached,
      title: `Lifecycle: ${phase.reached}${asOf(phase)}`,
      tone: "done",
    };
  }
  // 6. A pitch not yet decided, while it works on.
  if (pitch) {
    return {
      text: `pitch v${pitch.version}`,
      title: `Pitch v${pitch.version}: not decided yet`,
      tone: "quiet",
    };
  }
  return null;
}

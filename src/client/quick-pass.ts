/**
 * Quick pass: a short, timed run through Needs you that does not pull the
 * user in (docs/quick-pass.md). The pass is the page's alone: kept in this
 * browser's storage, so it survives a reload, and nothing of it reaches the
 * host or the agents. This module is the state and its rules, pure, so the
 * page only reads it.
 *
 * - The timer: when time is up, the page shows "Time's up" until the user
 *   says Done or confirms Keep going; a reload keeps it showing.
 * - One answer each: once the user answers a session, it is done for the
 *   pass, and the page refuses answering it again until the pass ends.
 * - Freeze: Needs you shows only the sessions it showed at the start; any
 *   other is held back, counted, and silent.
 */

export const QUICK_PASS_KEY = "helm.quick-pass";

/** The durations the dialog offers, in minutes; the first is the default. */
export const QUICK_PASS_MINUTES = [5, 10, 15, 25] as const;

/** What Keep going adds, once confirmed. */
export const KEEP_GOING_MS = 5 * 60_000;

export interface QuickPass {
  startedAt: number;
  endsAt: number;
  oneAnswer: boolean;
  freeze: boolean;
  /** The sessions Needs you showed at the start. */
  snapshot: string[];
  /** The sessions answered during the pass, in order. */
  answered: string[];
  /** Every session the pass's Needs you has listed: the tally's whole. */
  seen: string[];
}

export interface QuickPassOptions {
  minutes: number;
  oneAnswer: boolean;
  freeze: boolean;
}

/** The commands that answer a session: they lock it under One answer each. */
export const ANSWERING_KINDS: ReadonlySet<string> = new Set([
  "prompt",
  "decide",
  "answer-held-act",
  "panel-send",
  "handoff",
  "apply-config",
  "dismiss-archive-request",
]);

/** A pass begun now, on what Needs you lists now. */
export function startPass(
  options: QuickPassOptions,
  needing: readonly string[],
  now: number,
): QuickPass {
  const minutes = Number.isFinite(options.minutes) && options.minutes > 0
    ? Math.min(options.minutes, 24 * 60)
    : QUICK_PASS_MINUTES[0];
  return {
    startedAt: now,
    endsAt: now + Math.round(minutes * 60_000),
    oneAnswer: options.oneAnswer,
    freeze: options.freeze,
    snapshot: [...new Set(needing)],
    answered: [],
    seen: [...new Set(needing)],
  };
}

/** Whether the pass's time has run out. */
export function timeUp(pass: QuickPass, now: number): boolean {
  return now >= pass.endsAt;
}

/** What is left, as the countdown shows it: "4:07". */
export function remaining(pass: QuickPass, now: number): string {
  const seconds = Math.max(0, Math.ceil((pass.endsAt - now) / 1000));
  const minutes = Math.floor(seconds / 60);
  return `${minutes}:${String(seconds % 60).padStart(2, "0")}`;
}

/**
 * Keep going, confirmed: five more minutes from now (or from the end, if
 * time is not up yet).
 */
export function keepGoing(pass: QuickPass, now: number): QuickPass {
  return { ...pass, endsAt: Math.max(now, pass.endsAt) + KEEP_GOING_MS };
}

/**
 * Of the sessions that need the user, those Needs you shows during the
 * pass, and how many it holds back. Without freeze, all show.
 */
export function visibleNeeds<T extends { id: string }>(
  pass: QuickPass | null,
  needing: readonly T[],
): { shown: T[]; heldBack: number } {
  if (!pass?.freeze) return { shown: [...needing], heldBack: 0 };
  const snapshot = new Set(pass.snapshot);
  const shown = needing.filter((each) => snapshot.has(each.id));
  return { shown, heldBack: needing.length - shown.length };
}

/** Whether a session's chimes are held back by the pass. */
export function silenced(pass: QuickPass | null, sessionId: string): boolean {
  return pass !== null && pass.freeze && !pass.snapshot.includes(sessionId);
}

/** The pass, having listed these in Needs you. Unchanged if nothing new. */
export function noteSeen(pass: QuickPass, shown: readonly string[]): QuickPass {
  const fresh = shown.filter((id) => !pass.seen.includes(id));
  return fresh.length === 0
    ? pass
    : { ...pass, seen: [...pass.seen, ...fresh] };
}

/** Whether the session is done for this pass: answered, under One answer each. */
export function locked(pass: QuickPass | null, sessionId: string): boolean {
  return pass !== null && pass.oneAnswer && pass.answered.includes(sessionId);
}

/** The pass, the session answered. Unchanged if it was already. */
export function noteAnswered(pass: QuickPass, sessionId: string): QuickPass {
  return pass.answered.includes(sessionId)
    ? pass
    : { ...pass, answered: [...pass.answered, sessionId] };
}

/**
 * Whether the page refuses to send a command: it answers a session the
 * pass has locked.
 */
export function refuses(
  pass: QuickPass | null,
  command: { kind: string; sessionId?: string },
): boolean {
  return ANSWERING_KINDS.has(command.kind) && command.sessionId !== undefined &&
    locked(pass, command.sessionId);
}

/** What the user got through: answered of those listed. */
export function tally(pass: QuickPass): { answered: number; of: number } {
  const seen = new Set(pass.seen);
  return {
    answered: pass.answered.filter((id) => seen.has(id)).length,
    of: seen.size,
  };
}

/** "answered 4 of 7" */
export function tallyLine(pass: QuickPass): string {
  const { answered, of } = tally(pass);
  return `answered ${answered} of ${of}`;
}

/** The pass as stored, or null for none or what is not one. */
export function readPass(stored: string | null): QuickPass | null {
  if (!stored) return null;
  try {
    const value = JSON.parse(stored);
    if (
      typeof value?.startedAt !== "number" ||
      typeof value.endsAt !== "number" ||
      !Array.isArray(value.snapshot) || !Array.isArray(value.answered)
    ) return null;
    return {
      startedAt: value.startedAt,
      endsAt: value.endsAt,
      oneAnswer: value.oneAnswer !== false,
      freeze: value.freeze !== false,
      snapshot: value.snapshot.map(String),
      answered: value.answered.map(String),
      seen: Array.isArray(value.seen)
        ? value.seen.map(String)
        : value.snapshot.map(String),
    };
  } catch {
    return null;
  }
}

export function writePass(pass: QuickPass | null): string | null {
  return pass ? JSON.stringify(pass) : null;
}

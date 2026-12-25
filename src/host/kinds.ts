/**
 * What kind of session one is: code (a change to ship), notes (a riff on a
 * living draft, `notes.ts`) or a question (a conversation whose work is the
 * answer). A session starts as its repository's kind; the agent in it may
 * set its own once, early (the bus tool `set_kind`), and the user may set
 * it from the session's menu at any time. Each change is a `helm.kind`
 * event in the session's log, saying who made it: the newest wins, and no
 * stored session is rewritten. A leaf.
 */

import type { NewEvent, Store } from "./store.ts";

export type SessionKind = "code" | "notes" | "question";

export const SESSION_KINDS: readonly SessionKind[] = [
  "code",
  "notes",
  "question",
];

export const KIND_KIND = "helm.kind";

/** An agent sets its kind early: within this many of its turns. */
export const AGENT_KIND_TURNS = 3;

/** `native` of a `helm.kind` event. */
export interface KindSet {
  type: "human" | "agent";
  kind: SessionKind;
  /** A login for the user's; `session:<id>` for the agent's. */
  issuedBy: string;
}

export function isSessionKind(value: unknown): value is SessionKind {
  return SESSION_KINDS.includes(value as SessionKind);
}

export function kindEvent(native: KindSet): NewEvent {
  return {
    source: "helm",
    kind: KIND_KIND,
    role: "system",
    text: `${native.type === "agent" ? "The agent" : "You"} made this a ` +
      `${native.kind} session.`,
    toolName: null,
    toolUseId: null,
    parentToolUseId: null,
    native,
  };
}

/** The newest kind a session's log sets, and who set it; none, undefined. */
export function loggedKindSet(
  store: Store,
  sessionId: string,
): Pick<KindSet, "kind" | "type"> | undefined {
  const native = store.lastEventOfKind(sessionId, KIND_KIND)?.native as
    | Partial<KindSet>
    | undefined;
  if (!isSessionKind(native?.kind)) return undefined;
  return {
    kind: native.kind,
    type: native.type === "human" ? "human" : "agent",
  };
}

/**
 * Whether a kind its log sets holds for a session. A session another one
 * started answers that one: its final message is a report to its parent,
 * not an answer for the user, so a question kind its own agent set does not
 * hold (logs from before `set_kind` refused it). The user's choice does.
 */
export function kindHolds(
  set: Pick<KindSet, "kind" | "type">,
  hasParent: boolean,
): boolean {
  return !(hasParent && set.kind === "question" && set.type === "agent");
}

/** Why a sub-agent may not make itself a question session, for its agent. */
export const CHILD_QUESTION_REFUSAL = "another session started you, so " +
  "your final message is a report to it, not an answer for the user: a " +
  "sub-agent is never a question session. Leave the kind as it is, and end " +
  "your turn on your report.";

/**
 * Why the agent in a session may not set its kind now, worded for the
 * agent; null if it may. Once, early, and never over the user's choice.
 */
export function agentKindRefusal(
  store: Store,
  sessionId: string,
): string | null {
  if (store.lastEventOfKind(sessionId, KIND_KIND, "human")) {
    return "the user chose this session's kind, so only the user changes it.";
  }
  if (store.lastEventOfKind(sessionId, KIND_KIND, "agent")) {
    return "you set this session's kind already; it is set once.";
  }
  if (store.countEventsOfKind(sessionId, "result", 0) >= AGENT_KIND_TURNS) {
    return "a session's kind is set early, in its first turns; this one " +
      "has gone on too long. The user can change it from its menu.";
  }
  return null;
}

/**
 * Whether the user's words stand a question session down: thanks, that is
 * all, stop, done. A question session asks to be archived only after them.
 */
export function standsDown(text: string): boolean {
  return /\b(thanks|thank you|thx|ty|cheers|that'?s all|that is all|that'?s it|all good|got it|stop|stand down|done|no more|nothing else|archive)\b/i
    .test(text.replace(/[’‘]/g, "'"));
}

/** The words that set the kind, for every agent with the bus. */
export const KIND_GUIDANCE = `## The kind of session

A session is code (a change to ship), notes (a riff on a draft) or a
question. If the user asked you to explain or find something out, and not to
change anything, call set_kind("question") in your first turn. Otherwise
leave it as it is. A session another one started never does: its final
message is a report to that session, not an answer for the user.`;

/**
 * What a question session's agent is told, after the bus's own
 * instructions, and again when it becomes one.
 */
export const QUESTION_INSTRUCTIONS = `# This is a question session

The user asked you to explain or find something out: the answer is the
work, and the user will want to read it and reply. Here the guidance above
gives way to this:

- End each turn on the answer itself, whole and readable on its own: the
  overview shows your latest answer in full, with a reply box under it.
- Do not mark pitches, plans or reports.
- Do not ask to be archived when you have answered. Call request_archive
  only after the user thanks you, says that is all, or tells you to stop;
  helm refuses it before then, and offers the user the archive itself once
  they have read your answer and a day has passed.`;

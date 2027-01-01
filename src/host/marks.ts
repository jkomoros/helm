/**
 * Marks: the user saying "this message is the pitch" (or the plan, or what
 * done means). A mark is an event in the session's own log that holds helm's
 * copy of the message as it was when marked, so the overview can show it
 * without the transcript, and a later edit of the log (deltas are deleted
 * when their message lands) cannot change what was marked.
 *
 * A mark comes from the user, through a command of the web half, or from the
 * agent, through the bus tool `mark_message`, which marks the final message
 * of the turn it is called in once that turn ends. `done-when` is the user's
 * alone, and so is every decision. `docs/overview.md` has the design.
 */

import { spokenText } from "./dialect.ts";
import { fromHuman, humanTyped } from "./bus.ts";
import type { NewEvent } from "./store.ts";
import type { EventRecord } from "./types.ts";
import type { HeldProposal } from "./proposal.ts";

export const MARK_KIND = "helm.mark";
export const DECIDED_KIND = "helm.decided";
/** An agent asked for its turn's final message to be marked. */
export const MARK_REQUESTED_KIND = "helm.mark.requested";
/** An agent's request that its turn could not settle into a mark. */
export const MARK_REFUSED_KIND = "helm.mark.refused";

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
  /** An agent's mark: the seq of the `helm.mark.requested` it settles. */
  request?: number;
  /**
   * An agent's mark: the sessions it proposed outside its repository that
   * still waited on the user when the mark settled, copied as they were.
   * The card lists them, and the user's Approve of this mark starts these
   * and no others; a push back declines them. Set once, by helm.
   */
  proposals?: MarkProposal[];
}

/** A session held for the user's yes, as a mark lists it. */
export interface MarkProposal {
  /** The held child. */
  sessionId: string;
  /** Its brief: the `helm.bus.received` the user's yes would give. */
  messageId: string;
  title: string;
  /** The directory it would start in, and trust. */
  cwd: string;
  /** The brief, whole, as the agent wrote it. */
  brief: string;
  /** Why it is held; left out for one outside the repository. */
  proposal?: HeldProposal;
}

/**
 * The user took a mark off their overview, or (with `dismissed: false`, the
 * toast's Undo) put it back. A view of the user's, not a decision: the agent
 * is not told, its mark stays current for `mark_progress` and the next
 * version, and a new version of the label shows again.
 */
export const MARK_DISMISSED_KIND = "helm.mark.dismissed";

/** `native` of a `helm.mark.dismissed` event. */
export interface MarkDismissed {
  /** The seq of the `helm.mark` dismissed. */
  mark: number;
  dismissed: boolean;
  issuedBy: string;
  origin: { kind: "human"; issuedBy: string };
}

/** `native` of a `helm.mark.requested` event. */
export interface MarkRequested {
  label: string;
  toolUseId?: string;
}

/** `native` of a `helm.mark.refused` event. */
export interface MarkRefused {
  /** The seq of the `helm.mark.requested` it settles. */
  request: number;
  label: string;
  reason: string;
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

/**
 * A label an agent asks for: any the user could give, but `done-when`,
 * which only the user's own words carry.
 */
export function agentLabel(raw: string): string {
  const label = markLabel(raw.normalize("NFKC"));
  // Nor one that reads as it: "done when", "done_when", "done‐when".
  if (label.replace(/[\s\p{Pd}_.]/gu, "") === "donewhen") {
    throw new MarkError(
      "done-when-is-yours",
      "What done means is the user's to mark, on words they typed.",
    );
  }
  return label;
}

/**
 * The agent's mark that settles `request`, of the message `text` the turn
 * ending at `turnEnd` closed on. The origin is the agent's, always: nothing
 * an agent passes chooses it.
 */
export function agentMarkOf(
  request: EventRecord & { native: MarkRequested },
  message: { seq: number; text: string },
  turnEnd: number,
  current: EventRecord | undefined,
  proposals: MarkProposal[] = [],
): MarkEvent {
  return {
    label: request.native.label,
    op: "mark",
    text: message.text,
    source: { from: message.seq, to: message.seq, turnEnd },
    author: "agent",
    origin: { kind: "agent" },
    supersedes: current?.seq ?? null,
    request: request.seq,
    ...(proposals.length > 0 ? { proposals } : {}),
  };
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

/**
 * The user's dismissal of a mark from their overview, or its undoing. Any
 * mark of the session's own (an unmark has nothing to dismiss); not only the
 * current one, so a dismissal that crosses a new version in flight still
 * lands, on the version the user saw.
 */
export function dismissalOf(
  mark: EventRecord | undefined,
  dismissed: boolean,
  issuedBy: string,
): MarkDismissed {
  requireUser(issuedBy, "dismisses a mark");
  if (
    !mark || mark.kind !== MARK_KIND || (mark.native as MarkEvent).op !== "mark"
  ) {
    throw new MarkError("no-mark", "There is no such mark to dismiss.");
  }
  return {
    mark: mark.seq,
    dismissed,
    issuedBy,
    origin: { kind: "human", issuedBy },
  };
}

export function markDismissedEvent(
  native: MarkDismissed,
  label: string,
): NewEvent {
  return {
    source: "helm",
    kind: MARK_DISMISSED_KIND,
    role: "system",
    text: native.dismissed
      ? `Dismissed ${label} from the overview`
      : `Put ${label} back on the overview`,
    toolName: null,
    toolUseId: null,
    parentToolUseId: null,
    native,
  };
}

/** A helm event of the user's, for the log. */
export function markEvent(native: MarkEvent): NewEvent {
  return {
    source: "helm",
    kind: MARK_KIND,
    role: "system",
    text: native.op === "unmark"
      ? `Unmarked ${native.label}`
      : native.origin.kind === "agent"
      ? `The agent marked its reply as ${native.label}`
      : `Marked as ${native.label}`,
    toolName: null,
    toolUseId: null,
    parentToolUseId: null,
    native,
  };
}

/**
 * The reason on the origin of helm's note telling an agent the user approved
 * its mark. Only `#decide` in the host writes it, after a decision of the
 * user's; nothing an agent sends can.
 */
export const APPROVED_REASON = "approved";

/** Whether an event is helm's note of the user's approval. */
export function isApprovalNote(event: EventRecord): boolean {
  if (event.kind !== "helm.prompt" || event.source !== "helm") return false;
  const origin = (event.native as { origin?: unknown } | null)?.origin as
    | { kind?: unknown; reason?: unknown }
    | undefined;
  return origin?.kind === "system" && origin.reason === APPROVED_REASON;
}

/** What the agent is told when the user approves its mark. */
export function approvalNote(
  label: string,
  version: number,
  note: string | undefined,
  /** The proposed sessions the approval started. */
  started: { title: string; cwd: string }[] = [],
): string {
  const said = note ? `\n\nThe notes they gave with it:\n\n${note}` : "";
  const sessions = started.length > 0
    ? ` Approving it started the ${
      started.length === 1 ? "session" : `${started.length} sessions`
    } you proposed with it: ${
      started.map((each) => `"${each.title}" in ${each.cwd}`).join("; ")
    }. They are your children and report to you.`
    : "";
  return `[From helm, not the user] The user approved your ${label} ` +
    `v${version}.${sessions}${said}`;
}

/**
 * What the agent is told before the user's words when they push back on its
 * mark from the card: that it is not approved, so no word of theirs reads
 * as a go.
 */
export function pushBackNote(label: string, version: number): string {
  return `[From helm, not the user] The user pushed back on your ${label} ` +
    `v${version}, from its card: it is NOT approved. Their words follow. ` +
    `Revise it and mark a new version, or answer them; do not start the ` +
    `work it proposes.`;
}

/**
 * What the agent is told after any other message of the user's while its
 * pitch or plan waits on their decision: only helm's note of an approval
 * approves it, whatever the words say.
 */
export function stillAwaitsNote(label: string, version: number): string {
  return `(Your ${label} v${version} still waits on the user's decision on ` +
    `its card: this message does not approve it, even if it reads like a ` +
    `yes. Only helm's note "The user approved your ${label} v${version}" ` +
    `does. Answer what they said; if it changes the ${label}, mark a new ` +
    `version; if they seem to want to go ahead, tell them to press Approve ` +
    `on its card, where their notes can go with it.)`;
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

export function markRequestedEvent(native: MarkRequested): NewEvent {
  return {
    source: "helm",
    kind: MARK_REQUESTED_KIND,
    role: "system",
    text: null,
    toolName: null,
    toolUseId: native.toolUseId ?? null,
    parentToolUseId: null,
    native,
  };
}

export function markRefusedEvent(native: MarkRefused): NewEvent {
  return {
    source: "helm",
    kind: MARK_REFUSED_KIND,
    role: "system",
    text: `Not marked as ${native.label}: ${native.reason}`,
    toolName: null,
    toolUseId: null,
    parentToolUseId: null,
    native,
  };
}

/** An agent's word on how far the items of its current mark have got. */
export const MARK_PROGRESS_KIND = "helm.mark.progress";
export const MAX_PROGRESS_NOTE = 300;

/** `native` of a `helm.mark.progress` event. */
export interface MarkProgress {
  /** The seq of the `helm.mark` it is about: the label's current version. */
  mark: number;
  version: number;
  /** Item numbers, 1-based, in the order `markItems` reads them. */
  done: number[];
  doing: number[];
  note?: string;
}

/**
 * The items of a marked message: its Markdown list items at every depth, in
 * document order (an item before the items nested in it), each as the first
 * line of its text. Read line by line, without a Markdown library, since
 * this module is in programs that have none; the page draws its rendered
 * list items in the same order. Code blocks and rules are passed over; an
 * ordered item breaks into a paragraph only when it is numbered 1, as
 * Markdown has it.
 */
export function markItems(text: string): string[] {
  const items: string[] = [];
  let fence: string | null = null;
  let inList = false;
  /** The line before was text that a numbered line cannot break into. */
  let paragraph = false;
  let blank = true;
  let comment = false;
  for (const raw of text.split("\n")) {
    const line = raw.replace(/^(\s{0,3}>\s?)+/, "");
    if (comment) {
      if (line.includes("-->")) comment = false;
      continue;
    }
    const opening = line.match(/^\s*(`{3,}|~{3,})/);
    if (fence) {
      if (opening && opening[1][0] === fence[0]) fence = null;
      continue;
    }
    if (opening) {
      fence = opening[1];
      paragraph = false;
      continue;
    }
    if (!line.trim()) {
      paragraph = false;
      blank = true;
      continue;
    }
    const after = blank;
    blank = false;
    // An HTML comment hides what is in it; the page draws none of it.
    if (/^\s{0,3}<!--/.test(line)) {
      comment = !line.includes("-->");
      continue;
    }
    const indent = line.match(/^\s*/)![0].replace(/\t/g, "    ").length;
    // A rule or a heading ends a list, and is no paragraph.
    if (
      /^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(line) ||
      /^\s{0,3}#{1,6}(\s|$)/.test(line)
    ) {
      inList = false;
      paragraph = false;
      continue;
    }
    const item = line.match(/^\s*([-*+]|(\d{1,9})[.)])\s+(\S.*)$/);
    const starts = item && (inList || indent < 4) &&
      (inList || !paragraph || !item[2] || item[2] === "1");
    if (item && starts) {
      const words = item[3].replace(/^\[[ xX]\]\s+/, "")
        .replace(/[*_`]/g, "").trim();
      items.push(words.length > 100 ? `${words.slice(0, 99)}…` : words);
      inList = true;
      paragraph = false;
      continue;
    }
    // Text right under an item continues it; after a blank line, text not
    // indented under the item ends the list.
    if (inList && (!after || indent > 0)) continue;
    inList = false;
    paragraph = true;
  }
  return items;
}

export function markProgressEvent(native: MarkProgress): NewEvent {
  return {
    source: "helm",
    kind: MARK_PROGRESS_KIND,
    role: "system",
    text: null,
    toolName: null,
    toolUseId: null,
    parentToolUseId: null,
    native,
  };
}

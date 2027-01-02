/**
 * The overview of a session: a view over what its log and its family's logs
 * already record, folded so a page can see at a glance what the session last
 * pitched, what it is doing, how its sub-agents stand and what waits on the
 * user. It writes nothing and changes nothing about how a session runs.
 *
 * `OverviewFold` is kept per session, fed from the host's append path like the
 * activity and context folds, and rebuilt lazily from the log after a restart
 * by reading only the kinds it needs. `composeOverview` puts a session's fold
 * together with its family's, at the moment a page asks. `docs/overview.md`
 * has the design.
 */

import { isNetworkError, networkErrorText } from "./network-stop.ts";
import { parseLimitStop, turnErrorText } from "./limit-stop.ts";
import { basename } from "node:path";
import { ANSWER_ACK_KIND, type AnswerAck } from "./answer-ack.ts";
import { ASSUMPTION_KINDS, AssumptionFold } from "./assumptions.ts";
import {
  BOARD_KIND,
  BoardFold,
  type BoardLookup,
  composeBoard,
} from "./board.ts";
import { checksProgress } from "./checks.ts";
import { GOAL_KINDS, GoalFold } from "./goal.ts";
import { KEEPER_KIND, type KeeperEvent } from "./keepers.ts";
import { markStale } from "./mark-stale.ts";
import {
  closedWith,
  openedFailed,
  PLAN_KINDS,
  providerInput,
  TurnProgress,
} from "./turn-progress.ts";
import {
  DECIDED_KIND,
  type DecidedEvent,
  MARK_DISMISSED_KIND,
  MARK_KIND,
  MARK_PROGRESS_KIND,
  type MarkDismissed,
  type MarkEvent,
  markItems,
  type MarkProgress,
} from "./marks.ts";
import type {
  BurnFlag,
  BusSent,
  EventRecord,
  MemberLanding,
  OverviewKeeper,
  OverviewMark,
  OverviewMember,
  OverviewNeed,
  OverviewProgress,
  OverviewProposal,
  OverviewReply,
  OverviewReview,
  OverviewTurn,
  SessionOverview,
  SessionPhase,
  SessionStatus,
  StoredSession,
  TurnGlance,
} from "./types.ts";

// The bus's kinds, named here rather than imported so the fold stays a leaf.
const BUS_SENT = "helm.bus.sent";
const BUS_PARKED = "helm.bus.parked";
const BUS_REFILLED = "helm.bus.refilled";
const TURN_END_KINDS = new Set(["result", "helm.error"]);

/** The kinds the fold reads from the whole log. */
export const OVERVIEW_KINDS = [
  MARK_KIND,
  DECIDED_KIND,
  MARK_PROGRESS_KIND,
  MARK_DISMISSED_KIND,
  KEEPER_KIND,
  "result",
  "helm.error",
  "helm.prompt",
  BUS_SENT,
  BUS_PARKED,
  BUS_REFILLED,
  ANSWER_ACK_KIND,
  BOARD_KIND,
  ...ASSUMPTION_KINDS,
  ...GOAL_KINDS,
];
/** The kinds it reads only since the newest turn end: open tool calls. */
export const TOOL_KINDS = [
  "assistant",
  "tool_use",
  "tool_result",
  "user",
  ...PLAN_KINDS,
];

const KINDS = new Set([...OVERVIEW_KINDS, ...TOOL_KINDS]);

/** Whether an event can change a session's overview fold. */
export function aboutOverview(event: Pick<EventRecord, "kind">): boolean {
  return KINDS.has(event.kind);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

interface OpenTool {
  seq: number;
  name: string;
  input: Record<string, unknown>;
  text: string | null;
}

export interface Logged<T> {
  seq: number;
  ts: string;
  native: T;
}

/** The tool calls a provider event opens: Claude's blocks, or one act. */
function opened(event: EventRecord): [string, OpenTool][] {
  const native = isRecord(event.native) ? event.native : {};
  const message = isRecord(native.message) ? native.message : {};
  if (native.type === "assistant" && Array.isArray(message.content)) {
    return message.content.filter(isRecord)
      .filter((block) =>
        block.type === "tool_use" && typeof block.id === "string"
      )
      .map((block) => [block.id as string, {
        seq: event.seq,
        name: String(block.name ?? "tool"),
        input: isRecord(block.input) ? block.input : {},
        text: null,
      }]);
  }
  if (event.kind === "tool_use" && event.toolUseId) {
    return [[event.toolUseId, {
      seq: event.seq,
      name: event.toolName ?? "tool",
      input: providerInput(event),
      text: event.text,
    }]];
  }
  return [];
}

function clipLine(text: string, max = 80): string {
  const line = text.split("\n").find((each) => each.trim())?.trim() ?? "";
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

/**
 * What a session is doing, in a few words, from the tool call it has open:
 * "running deno task test", "editing bus.ts". Deterministic: no model.
 */
export function activityOf(
  name: string,
  input: Record<string, unknown>,
  text: string | null = null,
): string {
  const pick = (...keys: string[]) => {
    for (const key of keys) {
      const value = input[key];
      if (typeof value === "string" && value.trim()) return value;
    }
    return "";
  };
  const file = (key = "file_path") => {
    const path = pick(key, "notebook_path", "path", "Path");
    return path ? basename(path) : "";
  };
  const short = name.replace(/^mcp__[^_]+(?:_[^_]+)*?__/, "");
  switch (name) {
    case "Bash":
    case "Shell": {
      const command = pick("command", "CommandLine") || text || "";
      return command ? `running ${clipLine(command, 60)}` : "running a command";
    }
    case "Edit":
    case "Write":
    case "MultiEdit":
    case "NotebookEdit":
      return file() ? `editing ${file()}` : "editing files";
    case "Read":
      return file() ? `reading ${file()}` : "reading";
    case "Grep":
    case "Glob":
      return pick("pattern")
        ? `searching for ${clipLine(pick("pattern"), 40)}`
        : "searching";
    case "Agent":
    case "Task":
      return `sub-agent: ${clipLine(pick("description", "prompt"), 60)}`;
    case "WebFetch":
      return "reading a web page";
    case "WebSearch":
      return pick("query")
        ? `searching the web for ${clipLine(pick("query"), 40)}`
        : "searching the web";
    case "AskUserQuestion":
      return "asking you";
    case "TodoWrite":
    case "update_steps":
      return "updating its plan";
    case "mcp__helm__spawn_session":
      return "starting a sub-agent";
    case "mcp__helm__wait_for_session":
      return "waiting for a sub-agent";
    case "mcp__helm__send_message":
      return "messaging a session";
    case "mcp__helm__show_panel":
      return "showing you a panel";
  }
  const detail = text ? clipLine(text, 60) : "";
  return detail ? `${short}: ${detail}` : short;
}

/**
 * One session's own share of an overview, kept up event by event: its marks
 * and the user's decisions on them, where its turns end, its newest report
 * to its parent, whether its family is parked (in a root's log), and the tool
 * calls it has open.
 */
/** A message the user typed, and the turn end that answered it, if one has. */
export interface AskedMessage {
  typed: number;
  /** Its first line: what its answer is an answer to. */
  text: string;
  /** The user asked to be told when it is answered. */
  flagged: boolean;
  end: number;
  /** When the turn that answered it ended (ISO); "" until one has. */
  at: string;
}

/** A turn end whose final message answers the user, not acknowledged. */
export interface PendingAnswer {
  end: number;
  /** The first lines of the messages it answers, oldest first. */
  asked: string[];
  flagged: boolean;
}

/**
 * When answers began to accumulate until acknowledged (ISO). A message the
 * user typed before it acknowledges the answers before it, as it did then.
 */
export const ANSWERS_ACCUMULATE_SINCE = "2026-12-19T00:00:00.000Z";

/**
 * An answer older than this folds into the past answers by itself, read or
 * not: by then the user has moved on, and a stack of day-old cards to ack
 * one by one was a treadmill. Derived, not an event: every answer from
 * before this rule that was older than it simply stops being open.
 */
export const ANSWER_MAX_AGE_MS = 12 * 60 * 60 * 1000;

/**
 * Since when an answer the user has not read no longer expires (ISO): it
 * stays until they have had it on screen or say Got it. Answers from before
 * keep the age rule, so the backlog that rule cleared does not come back.
 */
export const UNREAD_KEPT_SINCE = "2026-12-31T20:00:00.000Z";

/** What a prompt of the user's said: what they typed, before helm's additions. */
export function promptSaid(native: Record<string, unknown>): string {
  return typeof native.typed === "string" && native.typed.trim()
    ? native.typed
    : typeof native.said === "string" && native.said.trim()
    ? native.said
    : typeof native.text === "string"
    ? native.text
    : "";
}

export class OverviewFold {
  marks: Logged<MarkEvent>[] = [];
  decisions: Logged<DecidedEvent>[] = [];
  /** The agent's newest word on each mark's items, by the mark's seq. */
  progress = new Map<number, Logged<MarkProgress>>();
  #items = new Map<number, string[]>();
  /**
   * The marks the user took off their overview, by seq; the newest word on
   * each wins, so Undo puts one back.
   */
  dismissed = new Set<number>();
  /** Its own turn ends, ascending. */
  points: number[] = [];
  /** Its own newest turn end. */
  lastTurnEnd = 0;
  /** The newest prompt the user typed to it. */
  lastTyped = 0;
  /**
   * Its newest turn end that settled what came before it: not one that ran
   * no turn, nor one a lost connection or the usage limit cut off, as helm
   * resumes those and the resumed turn is the one that answers. While the
   * user's newest message is after it, the ball is in its agent's court
   * (`answering`).
   */
  lastSettled = 0;
  /**
   * The user's messages whose answers they have not acknowledged, oldest
   * first: each with the turn end that answered it (0 until one has). Two
   * sent within one turn share its end, and so one answer.
   */
  asked: AskedMessage[] = [];
  /**
   * Every turn end that answered messages of the user's, acknowledged or
   * not, oldest first, with those messages: the history the overview pages
   * through. Seqs only; the words are read when asked for.
   */
  answered: { end: number; typed: number[] }[] = [];
  report: Logged<BusSent> | null = null;

  /**
   * The user's newest message came after its newest settled turn end: its
   * agent has not yet ended a turn that answers it, working, queued or
   * held. What it asked before waits on its answer, not on the user.
   */
  answering(): boolean {
    return this.lastTyped > this.lastSettled;
  }
  /**
   * The children it started to review a label of its marks, in the order
   * it started them: the spawn's seq places each among the label's marks.
   */
  reviewers: { seq: number; label: string; sessionId: string }[] = [];
  parked = 0;
  refilled = 0;
  /** The judgement calls it noted, and how the user settled them. */
  assumptions = new AssumptionFold();
  /** What must be true before it is done, and who last said so. */
  goal = new GoalFold();
  /** Its status board, as the agent last set it (`board.ts`). */
  board = new BoardFold();
  /** The words the user kept and has not taken off, by their keep's seq. */
  keepers = new Map<number, OverviewKeeper>();
  /** How far the turn it is running has got: started over at each end. */
  turn = new TurnProgress();
  #open = new Map<string, OpenTool>();

  /** Takes one event in; true if anything an overview shows changed. */
  apply(event: EventRecord): boolean {
    if (this.assumptions.apply(event)) return true;
    if (this.goal.apply(event)) return true;
    if (this.board.apply(event)) return true;
    switch (event.kind) {
      case MARK_KIND:
        this.marks.push(logged(event as EventRecord & { native: MarkEvent }));
        return true;
      case MARK_PROGRESS_KIND: {
        const native = event.native as MarkProgress;
        if (typeof native?.mark !== "number") return false;
        this.progress.set(
          native.mark,
          logged(
            event as EventRecord & {
              native: MarkProgress;
            },
          ),
        );
        return true;
      }
      case MARK_DISMISSED_KIND: {
        const native = event.native as MarkDismissed;
        if (typeof native?.mark !== "number") return false;
        if (native.dismissed) this.dismissed.add(native.mark);
        else this.dismissed.delete(native.mark);
        return true;
      }
      case KEEPER_KIND: {
        const native = event.native as KeeperEvent;
        if (native?.op === "keep" && typeof native.text === "string") {
          this.keepers.set(event.seq, {
            seq: event.seq,
            text: native.text,
            source: native.source ?? null,
            at: event.ts,
          });
          return true;
        }
        if (native?.op === "unkeep") return this.keepers.delete(native.keeper);
        return false;
      }
      case DECIDED_KIND:
        this.decisions.push(
          logged(event as EventRecord & { native: DecidedEvent }),
        );
        return true;
      case BUS_SENT: {
        const sent = event.native as BusSent;
        if (sent?.type === "spawn" && typeof sent.reviews?.label === "string") {
          this.reviewers.push({
            seq: event.seq,
            label: sent.reviews.label,
            sessionId: sent.to,
          });
          return true;
        }
        if (sent?.type !== "report") return false;
        this.report = logged(event as EventRecord & { native: BusSent });
        return true;
      }
      case "helm.prompt": {
        // Any prompt after a turn's end starts the next one.
        if (event.seq > this.lastTurnEnd) this.turn.saw(event);
        // Only what the user typed: helm's and other sessions' prompts are
        // not the user moving on. (As the bus's `humanTyped`, kept a leaf.)
        const native = event.native;
        if (!isRecord(native)) return false;
        const human = isRecord(native.origin)
          ? native.origin.kind === "human"
          : typeof native.issuedBy === "string" && native.issuedBy !== "" &&
            native.issuedBy !== "helm" &&
            !native.issuedBy.startsWith("session:") &&
            !native.issuedBy.startsWith("token:");
        if (!human) return false;
        this.lastTyped = event.seq;
        // Before answers accumulated, a new message of theirs acknowledged
        // whatever answer came before it: logs from then keep that rule, so
        // their old answers do not all come back.
        if (event.ts < ANSWERS_ACCUMULATE_SINCE) this.asked = [];
        // Only free text asks for an answer to keep: a button's words (a
        // quick answer, Done, a push back) and a reject of an assumption
        // are decisions, whose replies are the latest reply alone.
        if (native.quick === true || native.rejects !== undefined) return true;
        const said = promptSaid(native);
        this.asked.push({
          typed: event.seq,
          text: firstLine(said),
          flagged: native.flagged === true,
          end: 0,
          at: "",
        });
        return true;
      }
      case ANSWER_ACK_KIND: {
        const native = event.native as AnswerAck;
        if (typeof native?.answer !== "number") return false;
        // One card's Got it names its answer alone; Got all, and every ack
        // from before answers accumulated, all up to it.
        const before = this.asked.length;
        this.asked = this.asked.filter((each) =>
          each.end <= 0 ||
          (native.only ? each.end !== native.answer : each.end > native.answer)
        );
        return this.asked.length !== before;
      }
      case BUS_PARKED:
        this.parked = event.seq;
        return true;
      case BUS_REFILLED:
        this.refilled = event.seq;
        return true;
    }
    if (event.parentToolUseId) return false;
    if (TURN_END_KINDS.has(event.kind)) {
      this.points.push(event.seq);
      this.lastTurnEnd = event.seq;
      // The first turn to end after a message of the user's answers it; one
      // that ended in error answers nothing. A result of no turn at all (a
      // resumed agent that ended before it read the message) neither answers
      // nor drops it: the turn that does run answers it. Taken as the answer,
      // its no words gave the overview no card to acknowledge, while the row
      // still held the answer, flagged, in Needs you.
      const empty = event.kind === "result" && isRecord(event.native) &&
        event.native.num_turns === 0;
      // Nor does a turn a lost network connection cut off: helm resumes it,
      // and the resumed turn answers (docs/network-stop.md).
      const cut = isNetworkError(
        networkErrorText(event.kind, event.native) ?? "",
      );
      const limited = !cut &&
        parseLimitStop(turnErrorText(event.kind, event.native) ?? "", 0) !==
          null;
      if (!empty && !cut && !limited) this.lastSettled = event.seq;
      if (!empty && !cut && this.asked.some((each) => each.end === 0)) {
        const ok = event.kind === "result";
        if (ok) {
          this.answered.push({
            end: event.seq,
            typed: this.asked.filter((each) => each.end === 0).map((each) =>
              each.typed
            ),
          });
        }
        this.asked = this.asked.flatMap((each) =>
          each.end !== 0
            ? [each]
            : ok
            ? [{ ...each, end: event.seq, at: event.ts }]
            : []
        );
      }
      // A turn's end closes whatever it left open.
      this.#open.clear();
      this.turn.reset();
      return true;
    }
    if (event.seq <= this.lastTurnEnd) return false;
    this.turn.saw(event);
    let changed = this.turn.planned(event);
    for (const [id, outcome] of closedWith(event)) {
      const tool = this.#open.get(id);
      if (!tool) continue;
      this.#open.delete(id);
      this.turn.finished(event, tool, outcome);
      changed = true;
    }
    for (const [id, tool] of opened(event)) {
      this.#open.set(id, tool);
      this.turn.opened(tool, openedFailed(event));
      changed = true;
    }
    return changed;
  }

  /** What it is doing, from the newest call it has open. */
  activity(): string | null {
    let newest: OpenTool | null = null;
    for (const tool of this.#open.values()) {
      if (!newest || tool.seq > newest.seq) newest = tool;
    }
    return newest ? activityOf(newest.name, newest.input, newest.text) : null;
  }

  /**
   * Turns since the one the event at `seq` was in: the turn ends after it,
   * less the one that closed its own turn.
   */
  turnsSince(seq: number): number {
    let low = 0, high = this.points.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (this.points[mid] <= seq) low = mid + 1;
      else high = mid;
    }
    const after = this.points.length - low;
    const ownEnd = this.points[low - 1] === seq;
    return Math.max(0, ownEnd ? after : after - 1);
  }

  /** Its own turn ends after the event at `seq`. */
  turnEndsAfter(seq: number): number {
    return this.points.filter((point) => point > seq).length;
  }

  /**
   * The answers the user has not acknowledged, oldest first: each turn end
   * whose final message answered one or more of their messages. None for a
   * turn that marked its final message (a pitch, plan or report): the
   * mark's card already keeps it on the overview, and is decided or
   * dismissed there (`marked` false keeps those: a question session draws
   * no marks). Nor one from before `UNREAD_KEPT_SINCE` that is older than
   * `ANSWER_MAX_AGE_MS` at `now`.
   */
  pendingAnswers(now = Date.now(), marked = true): PendingAnswer[] {
    const answers: PendingAnswer[] = [];
    const oldest = now - ANSWER_MAX_AGE_MS;
    for (const each of this.asked) {
      if (each.end <= 0) continue;
      if (each.at < UNREAD_KEPT_SINCE && Date.parse(each.at) < oldest) {
        continue;
      }
      const last = answers.at(-1);
      if (last?.end === each.end) {
        last.asked.push(each.text);
        last.flagged ||= each.flagged;
        continue;
      }
      answers.push({
        end: each.end,
        asked: [each.text],
        flagged: each.flagged,
      });
    }
    return marked
      ? answers.filter((answer) => !this.markedTurn(answer.end))
      : answers;
  }

  /** Whether the agent marked the final message of the turn ending at `end`. */
  markedTurn(end: number): boolean {
    return this.marks.some((mark) =>
      mark.native.origin.kind === "agent" &&
      mark.native.source?.turnEnd === end
    );
  }

  /**
   * The turn ends after `read` that answered no message the user typed,
   * oldest first: turns that wakes, watchers and other sessions started, or
   * a button's words. What they said is unread until the user has seen it.
   */
  unpromptedSince(read: number): number[] {
    const answered = new Set(this.answered.map((each) => each.end));
    return this.points.filter((end) => end > read && !answered.has(end));
  }

  /** Whether the family it heads is parked, waiting for more turns. */
  isParked(): boolean {
    return this.parked > this.refilled;
  }

  /** The list items of a mark's text, numbered from 1 by their index + 1. */
  items(mark: Logged<MarkEvent>): string[] {
    let items = this.#items.get(mark.seq);
    if (!items) {
      items = markItems(mark.native.text);
      this.#items.set(mark.seq, items);
    }
    return items;
  }

  /** A version's items and how far they have got; null without items. */
  progressOf(mark: Logged<MarkEvent>): OverviewProgress | null {
    const items = this.items(mark);
    if (items.length === 0) return null;
    // Only progress said against this very version counts: a new version
    // starts with none.
    const said = this.progress.get(mark.seq);
    const done = new Set(said?.native.done ?? []);
    const doing = new Set(said?.native.doing ?? []);
    return {
      items: items.map((text, index) => ({
        text,
        state: done.has(index + 1)
          ? "done"
          : doing.has(index + 1)
          ? "doing"
          : "todo",
      })),
      done: items.filter((_, index) => done.has(index + 1)).length,
      ...(said?.native.note ? { note: said.native.note } : {}),
      ...(said ? { at: said.ts } : {}),
    };
  }

  /** The newest mark event of a label, a mark or an unmark. */
  current(label: string): Logged<MarkEvent> | undefined {
    return this.marks.findLast((mark) => mark.native.label === label);
  }

  /**
   * Each label's current mark, newest first, with its version, decision and
   * reviews. `reviewer` reads a child started to review one: null for one
   * the overview leaves out (archived, or gone).
   */
  view(
    reviewer: (sessionId: string) => OverviewReview | null = () => null,
    /**
     * Marks the user dismissed too: what the agent's side reads (the
     * version an approval names, the handoff on a move) is not the user's
     * view, and a dismissal must not change it.
     */
    withDismissed = false,
    /** Where a session the mark proposed got to; read by the host. */
    proposalState: (
      sessionId: string,
      messageId: string,
    ) => OverviewProposal["state"] = () => "held",
  ): OverviewMark[] {
    // The reviews of a label's version: those started after the version
    // before it was marked and before it was (of the draft it became), and
    // for the newest, those started since.
    const reviewsOf = (
      label: string,
      after: number,
      before: number,
      when: OverviewReview["when"],
    ) =>
      this.reviewers.filter((each) =>
        each.label === label && each.seq > after &&
        each.seq < before
      ).map((each) => reviewer(each.sessionId))
        .filter((each): each is OverviewReview => each !== null)
        .map((each) => ({ ...each, when }));
    const labels = new Map<string, Logged<MarkEvent>[]>();
    for (const mark of this.marks) {
      const versions = labels.get(mark.native.label) ?? [];
      versions.push(mark);
      labels.set(mark.native.label, versions);
    }
    const marks: OverviewMark[] = [];
    for (const [label, all] of labels) {
      const last = all.at(-1)!;
      if (last.native.op !== "mark") continue;
      // The user took it off their view; its reviews and progress go too.
      if (!withDismissed && this.dismissed.has(last.seq)) continue;
      const versions = all.filter((each) => each.native.op === "mark");
      const before = versions.at(-2);
      const decided = this.decisions.findLast((each) =>
        each.native.mark === last.seq
      );
      const startOf = (index: number) =>
        index > 0 ? versions[index - 1].seq : 0;
      const reviews = [
        ...reviewsOf(label, startOf(versions.length - 1), last.seq, "before"),
        ...reviewsOf(label, last.seq, Infinity, "since"),
      ];
      let reviewedBefore: OverviewMark["reviewedBefore"] = null;
      for (
        let index = versions.length - 2;
        reviews.length === 0 && index >= 0;
        index--
      ) {
        const count =
          reviewsOf(label, startOf(index), versions[index].seq, "before")
            .length;
        if (count > 0) reviewedBefore = { version: index + 1, count };
        if (count > 0) break;
      }
      marks.push({
        seq: last.seq,
        label,
        version: versions.length,
        text: last.native.text,
        author: last.native.author,
        origin: last.native.origin.kind,
        source: last.native.source,
        at: last.ts,
        turnsAgo: this.turnsSince(last.native.source?.to ?? last.seq),
        repliedSince: this.lastTyped >
          (last.native.source?.turnEnd ?? last.native.source?.to ?? last.seq),
        previous: before
          ? { version: versions.length - 1, text: before.native.text }
          : null,
        decision: decided
          ? {
            verdict: decided.native.verdict,
            ...(decided.native.note ? { note: decided.native.note } : {}),
            at: decided.ts,
            turnsAgo: this.turnEndsAfter(decided.seq),
          }
          : null,
        reviews,
        reviewedBefore,
        progress: this.progressOf(last),
        ...(last.native.proposals?.length
          ? {
            proposals: last.native.proposals.map((each) => ({
              sessionId: each.sessionId,
              title: each.title,
              cwd: each.cwd,
              brief: each.brief,
              ...(each.proposal ? { proposal: each.proposal } : {}),
              state: proposalState(each.sessionId, each.messageId),
            })),
          }
          : {}),
      });
    }
    return marks.sort((a, b) => b.seq - a.seq);
  }
}

/** The first line of what the user wrote, cut to a line's worth. */
function firstLine(text: string): string {
  const line = text.trim().split("\n")[0].trim();
  return line.length > 160 ? `${line.slice(0, 159)}…` : line;
}

function logged<T>(event: EventRecord & { native: T }): Logged<T> {
  return { seq: event.seq, ts: event.ts, native: event.native };
}

/**
 * Builds a fold from a log read in two parts: `events`, every event of
 * `OVERVIEW_KINDS`, and `tools`, the tool events since the newest turn end.
 */
export function foldOverview(
  events: EventRecord[],
  tools: EventRecord[] = [],
): OverviewFold {
  const fold = new OverviewFold();
  for (const event of events) fold.apply(event);
  for (const event of tools) {
    if (event.seq > fold.lastTurnEnd) fold.apply(event);
  }
  return fold;
}

/** How a child started to review a mark stands, for its mark's card. */
export function reviewOf(
  reviewers: FamilyMember[],
): (sessionId: string) => OverviewReview | null {
  const byId = new Map(reviewers.map((each) => [each.session.id, each]));
  return (sessionId) => {
    const member = byId.get(sessionId);
    if (!member || member.session.archived) return null;
    const { session, fold } = member;
    const report = fold.report
      ? {
        text: fold.report.native.text,
        at: fold.report.ts,
        ...(fold.report.native.outcome
          ? { outcome: fold.report.native.outcome }
          : {}),
      }
      : null;
    return {
      sessionId: session.id,
      when: "since",
      title: session.title,
      state: busy(session.status)
        ? "running"
        : session.status === "error" || report?.outcome === "failed"
        ? "failed"
        : report
        ? "done"
        : "idle",
      status: session.status,
      report,
    };
  };
}

/**
 * The latest reply, saying the parent it went to when the session reported
 * it there: a report over the bus to its parent, sent after it.
 */
export function withReport(
  latest: OverviewReply | null,
  report: Logged<BusSent> | null,
  parentId: string | null,
): OverviewReply | null {
  if (
    !latest || !report || !parentId || report.seq < latest.seq ||
    report.native.type !== "report" || report.native.to !== parentId
  ) return latest;
  return {
    ...latest,
    reportedTo: { sessionId: parentId, title: report.native.toTitle },
  };
}

/** What `composeOverview` needs of each session in the family. */
export interface FamilyMember {
  session: StoredSession;
  fold: OverviewFold;
}

/** The working states: a turn running, or waiting on the user within one. */
function busy(status: SessionStatus): boolean {
  return status === "working" || status === "waiting";
}

/**
 * The overview of `root` (the session asked about, at the head of what is
 * shown, whether or not it has a parent): its own marks and newest reply,
 * and its descendants' states, reports and needs.
 */
export function composeOverview(
  root: FamilyMember,
  descendants: FamilyMember[],
  latest: OverviewReply | null,
  /** The head of the whole family, when its bus turns are spent. */
  parked: string | null = null,
  /**
   * The children `root` started to review its marks, wherever they are now
   * (detached ones included); archived ones are left out.
   */
  reviewers: FamilyMember[] = [],
  /** The family's burn flag, from its head's log. */
  burn: { sessionId: string; flag: BurnFlag } | null = null,
  /** Where a session one of root's marks proposed got to. */
  proposalState?: (
    sessionId: string,
    messageId: string,
  ) => OverviewProposal["state"],
  /** What helm knows now of a board item's linked session or PR. */
  boardLookup?: BoardLookup,
): SessionOverview {
  const byParent = new Map<string, FamilyMember[]>();
  for (const member of descendants) {
    const parent = member.session.parentId!;
    byParent.set(parent, [...(byParent.get(parent) ?? []), member]);
  }
  // Parents before children, each generation in the order it was started.
  const members: OverviewMember[] = [];
  const ordered: FamilyMember[] = [];
  const walk = (id: string, depth: number) => {
    const children = (byParent.get(id) ?? []).sort((a, b) =>
      a.session.createdAt.localeCompare(b.session.createdAt)
    );
    for (const child of children) {
      const { session, fold } = child;
      // The user put it away, and with it everything under it.
      if (session.archived) continue;
      ordered.push(child);
      members.push({
        sessionId: session.id,
        parentId: session.parentId!,
        title: session.title,
        depth,
        status: session.status,
        statusDetail: session.statusDetail,
        archived: session.archived,
        activity: busy(session.status) ? fold.activity() : null,
        report: fold.report
          ? {
            text: fold.report.native.text,
            at: fold.report.ts,
            ...(fold.report.native.outcome
              ? { outcome: fold.report.native.outcome }
              : {}),
          }
          : null,
        ...(fold.goal.text() ? { goal: fold.goal.text()! } : {}),
        startedAt: session.createdAt,
      });
      walk(session.id, depth + 1);
    }
  };
  walk(root.session.id, 1);

  const counts = { working: 0, waiting: 0, listening: 0, idle: 0, error: 0 };
  for (const member of members) {
    if (!member.archived) counts[member.status]++;
  }
  const self = root.session;
  const working = busy(self.status) ? [] : members
    .filter((member) => !member.archived && busy(member.status))
    .map((member) => ({
      sessionId: member.sessionId,
      title: member.title,
      activity: member.activity,
    }));

  // A parked family is held at its head, whichever session is looked at.
  // Throttled for burning, it shows as the burn card, not the spent one.
  const needs: OverviewNeed[] = burn
    ? [{ kind: "burn", ...burn }]
    : parked
    ? [{ kind: "parked", sessionId: parked }]
    : [];
  for (const { session, fold } of ordered) {
    if (session.archived) continue;
    if (session.status === "error") {
      needs.push({
        kind: "failed",
        sessionId: session.id,
        title: session.title,
        detail: session.statusDetail,
      });
    }
    // The session's own pitch is decided on its card; a descendant's is
    // listed here, with the way to it.
    // A stale one is history, not something the user owes, nor is one
    // the user has answered in words, typing to it since.
    const pitch = fold.view().find((mark) => mark.label === "pitch");
    if (
      pitch && !pitch.decision && !pitch.repliedSince && !markStale(pitch)
    ) {
      needs.push({
        kind: "decide",
        sessionId: session.id,
        title: session.title,
        mark: pitch.seq,
        label: pitch.label,
        version: pitch.version,
      });
    }
  }

  const turn = root.fold.turn.view();
  // The ones the user dismissed are kept apart, for "N earlier" alone.
  const allMarks = root.fold.view(reviewOf(reviewers), true, proposalState);
  const board = composeBoard(
    root.fold.board,
    boardLookup ?? { session: () => null, pull: () => null },
    root.fold.points,
  );
  return {
    sessionId: self.id,
    status: {
      status: self.status,
      activity: busy(self.status) ? root.fold.activity() : null,
      working,
      counts,
    },
    marks: allMarks.filter((mark) => !root.fold.dismissed.has(mark.seq)),
    dismissed: allMarks.filter((mark) => root.fold.dismissed.has(mark.seq)),
    latest,
    members,
    needs,
    assumptions: root.fold.assumptions.view(),
    goal: root.fold.goal.view(),
    ...(root.fold.keepers.size > 0
      ? { keepers: [...root.fold.keepers.values()] }
      : {}),
    ...(busy(self.status) && turn ? { turn } : {}),
    ...(board ? { board } : {}),
  };
}

const REACHED = ["active", "deployed", "landed"] as const;

/** How long a CI state looked up for an overview is shown on a row. */
export const PHASE_CI_MS = 10 * 60_000;

function ciFresh(checkedAt: string | null, now: number): boolean {
  const at = checkedAt ? Date.parse(checkedAt) : NaN;
  return Number.isFinite(at) && now - at < PHASE_CI_MS;
}

/**
 * What a session's sidebar row says of where it stands, from its own fold
 * and, for CI and lifecycle, its member of the newest family landing the
 * host already looked up (null: none cached). Null when nothing applies.
 */
export function phaseFacts(
  fold: OverviewFold,
  landing: MemberLanding | null,
  checkedAt: string | null = null,
  now = Date.now(),
): SessionPhase | null {
  const phase: SessionPhase = {};
  const marks = fold.view();
  const pitch = marks.find((mark) => mark.label === "pitch");
  if (pitch) {
    phase.pitch = { version: pitch.version, decided: pitch.decision !== null };
  }
  const open = fold.assumptions.view()
    .filter((each) => each.state === "open").length;
  if (open > 0) phase.assumptions = open;
  const goal = fold.goal.text();
  if (goal) phase.goal = goal;
  const plan = marks.find((mark) => mark.label === "plan");
  const items = plan?.progress?.items.length ?? 0;
  if (plan?.progress && plan.progress.done < items) {
    phase.plan = {
      version: plan.version,
      done: plan.progress.done,
      total: items,
    };
  }
  const board = fold.board.glance();
  if (board) phase.board = board;
  const stages = landing?.lifecycle ?? [];
  const ci = stages.find((stage) => stage.name === "CI");
  const pull = landing?.branch
    ? landing.pulls.find((each) => each.branch === landing.branch)
    : undefined;
  // A closed pull request's checks no longer matter; CI moves fast, so
  // what was seen long ago is not shown as if it were now.
  const fresh = ciFresh(checkedAt, now);
  if (
    ci && ci.state !== "done" && pull && fresh &&
    (pull.state === "open" || pull.state === "draft")
  ) {
    phase.ci = {
      state: ci.state === "failed" ? "failing" : "pending",
      progress: checksProgress(pull),
      text: ci.detail ?? "",
    };
  }
  const reached = REACHED.find((name) =>
    stages.some((stage) => stage.name === name && stage.state === "done")
  );
  if (reached) phase.reached = reached;
  if ((phase.ci || phase.reached) && checkedAt) phase.checkedAt = checkedAt;
  const turn = turnGlance(fold.turn.view(), fold.activity());
  if (turn) phase.turn = turn;
  return Object.keys(phase).length > 0 ? phase : null;
}

/**
 * A running turn in a line, for a row: the call it has open (`activity`),
 * its newest step and its todo list's progress. Null when the turn has
 * shown none of them yet.
 */
export function turnGlance(
  turn: OverviewTurn | null,
  activity: string | null = null,
): TurnGlance | null {
  const newest = turn?.steps[0];
  const plan = turn?.plan;
  if (!activity && !newest && !plan?.length) return null;
  const doing = plan?.find((item) => item.state === "doing")?.text;
  return {
    ...(turn?.startedAt ? { startedAt: turn.startedAt } : {}),
    ...(activity ? { now: activity } : {}),
    ...(newest
      ? {
        step: {
          text: newest.text,
          at: newest.at,
          ...(newest.failed ? { failed: true as const } : {}),
        },
      }
      : {}),
    ...(plan?.length
      ? {
        plan: {
          done: plan.filter((item) => item.state === "done").length,
          total: plan.length,
          ...(doing ? { doing } : {}),
        },
      }
      : {}),
    steps: turn ? turn.steps.length + turn.more : 0,
  };
}

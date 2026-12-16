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

import { basename } from "node:path";
import {
  DECIDED_KIND,
  type DecidedEvent,
  MARK_KIND,
  type MarkEvent,
} from "./marks.ts";
import type {
  BusSent,
  EventRecord,
  OverviewMark,
  OverviewMember,
  OverviewNeed,
  OverviewReply,
  SessionOverview,
  SessionStatus,
  StoredSession,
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
  "result",
  "helm.error",
  "helm.prompt",
  BUS_SENT,
  BUS_PARKED,
  BUS_REFILLED,
];
/** The kinds it reads only since the newest turn end: open tool calls. */
export const TOOL_KINDS = ["assistant", "tool_use", "tool_result", "user"];

const KINDS = new Set([...OVERVIEW_KINDS, ...TOOL_KINDS]);

/** Whether an event can change a session's overview fold. */
export function aboutOverview(event: Pick<EventRecord, "kind">): boolean {
  return KINDS.has(event.kind);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function humanPrompt(event: EventRecord): boolean {
  if (event.kind !== "helm.prompt" || !isRecord(event.native)) return false;
  const { origin, issuedBy } = event.native;
  if (isRecord(origin)) return origin.kind === "human";
  return typeof issuedBy === "string" && issuedBy !== "" &&
    issuedBy !== "helm" && !issuedBy.startsWith("session:");
}

interface OpenTool {
  seq: number;
  name: string;
  input: Record<string, unknown>;
  text: string | null;
}

interface Logged<T> {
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
      input: {},
      text: event.text,
    }]];
  }
  return [];
}

/** The tool calls a provider event closes. */
function closed(event: EventRecord): string[] {
  const native = isRecord(event.native) ? event.native : {};
  const message = isRecord(native.message) ? native.message : {};
  if (native.type === "user" && Array.isArray(message.content)) {
    return message.content.filter(isRecord)
      .filter((block) =>
        block.type === "tool_result" && typeof block.tool_use_id === "string"
      )
      .map((block) => block.tool_use_id as string);
  }
  return event.kind === "tool_result" && event.toolUseId
    ? [event.toolUseId]
    : [];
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
    const path = pick(key, "notebook_path", "path");
    return path ? basename(path) : "";
  };
  const short = name.replace(/^mcp__[^_]+(?:_[^_]+)*?__/, "");
  switch (name) {
    case "Bash":
    case "Shell": {
      const command = pick("command") || text || "";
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
export class OverviewFold {
  marks: Logged<MarkEvent>[] = [];
  decisions: Logged<DecidedEvent>[] = [];
  /** Its own turn ends and the prompts the user typed, ascending. */
  points: number[] = [];
  /** Its own newest turn end. */
  lastTurnEnd = 0;
  report: Logged<BusSent> | null = null;
  parked = 0;
  refilled = 0;
  #open = new Map<string, OpenTool>();

  /** Takes one event in; true if anything an overview shows changed. */
  apply(event: EventRecord): boolean {
    switch (event.kind) {
      case MARK_KIND:
        this.marks.push(logged(event as EventRecord & { native: MarkEvent }));
        return true;
      case DECIDED_KIND:
        this.decisions.push(
          logged(event as EventRecord & { native: DecidedEvent }),
        );
        return true;
      case "helm.prompt":
        if (!humanPrompt(event)) return false;
        this.points.push(event.seq);
        return true;
      case BUS_SENT: {
        const sent = event.native as BusSent;
        if (sent?.type !== "report") return false;
        this.report = logged(event as EventRecord & { native: BusSent });
        return true;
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
      // A turn's end closes whatever it left open.
      this.#open.clear();
      return true;
    }
    let changed = false;
    for (const id of closed(event)) changed = this.#open.delete(id) || changed;
    for (const [id, tool] of opened(event)) {
      this.#open.set(id, tool);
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

  /** Turn ends and prompts of the user's after `seq`. */
  turnsSince(seq: number): number {
    let low = 0, high = this.points.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (this.points[mid] <= seq) low = mid + 1;
      else high = mid;
    }
    return this.points.length - low;
  }

  /** Whether the family it heads is parked, waiting for more turns. */
  isParked(): boolean {
    return this.parked > this.refilled;
  }

  /** The newest mark event of a label, a mark or an unmark. */
  current(label: string): Logged<MarkEvent> | undefined {
    return this.marks.findLast((mark) => mark.native.label === label);
  }

  /** Each label's current mark, newest first, with its version and decision. */
  view(): OverviewMark[] {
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
      const versions = all.filter((each) => each.native.op === "mark");
      const before = versions.at(-2);
      const decided = this.decisions.findLast((each) =>
        each.native.mark === last.seq
      );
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
        previous: before
          ? { version: versions.length - 1, text: before.native.text }
          : null,
        decision: decided
          ? {
            verdict: decided.native.verdict,
            ...(decided.native.note ? { note: decided.native.note } : {}),
            at: decided.ts,
          }
          : null,
      });
    }
    return marks.sort((a, b) => b.seq - a.seq);
  }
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
  const needs: OverviewNeed[] = parked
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
    const pitch = fold.view().find((mark) => mark.label === "pitch");
    if (pitch && !pitch.decision) {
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

  return {
    sessionId: self.id,
    status: {
      status: self.status,
      activity: busy(self.status) ? root.fold.activity() : null,
      working,
      counts,
    },
    marks: root.fold.view(),
    latest,
    members,
    needs,
  };
}

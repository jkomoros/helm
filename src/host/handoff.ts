/**
 * What an agent is given to go on when a session is moved to it from another
 * account or another provider: helm's own record of the session, rendered
 * from the event log.
 *
 * The log is the one record of a session that belongs to no account and no
 * provider, so a record made from it can go anywhere a session can, and
 * making it asks nothing of the account being left, which may have no quota
 * to answer with. The price is that the new agent reads about the earlier
 * conversation and does not remember it: tool output is shortened, and the
 * earlier agent's thinking is left out.
 *
 * A provider's own transcript carries more, and where a driver can bring it
 * along (`carrySession`: Claude's, between Claude's profiles) a moved session
 * is started from that, and this record is what it falls back to. Across
 * providers, and for Codex, whose `thread/resume` takes a thread id and
 * nothing else, the record is what there is.
 */

import {
  type Item,
  MAIN_SCOPE,
  toolSummary,
  Transcript,
} from "../client/model.ts";
import { PROVIDERS } from "./providers.ts";
import type { EventRecord, SessionPlace } from "./types.ts";

export interface RecordLimits {
  /** Characters of the whole record. */
  total: number;
  /** Characters of one message. */
  message: number;
  /** Characters of one tool call's result. */
  result: number;
}

/**
 * What goes in the prompt: about 40,000 tokens at most, so the agent starts
 * with most of its context window still free.
 */
export const PROMPT_LIMITS: RecordLimits = {
  total: 150_000,
  message: 12_000,
  result: 800,
};

/** What goes in the file beside it, which the agent reads from as it needs. */
export const FILE_LIMITS: RecordLimits = {
  total: Number.POSITIVE_INFINITY,
  message: Number.POSITIVE_INFINITY,
  result: 30_000,
};

export interface RenderedRecord {
  text: string;
  /** Entries left out of the middle to keep within `total`. */
  omitted: number;
}

/** The start and the end of a text too long to keep whole. */
function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  const head = Math.ceil(max * 0.6);
  const tail = max - head;
  return `${text.slice(0, head)}\n[… ${
    text.length - max
  } characters left out …]\n${text.slice(text.length - tail)}`;
}

function indent(text: string): string {
  return text.split("\n").map((line) => `    ${line}`).join("\n");
}

interface Entry {
  text: string;
  /** A message, set apart by blank lines; an act or a note is one line. */
  block: boolean;
  user: boolean;
}

function entryOf(item: Item, limits: RecordLimits): Entry | null {
  switch (item.type) {
    case "user":
      return {
        text: `## User\n\n${clip(item.text, limits.message)}`,
        block: true,
        user: true,
      };
    case "text":
      return {
        text: `## Agent\n\n${clip(item.text, limits.message)}`,
        block: true,
        user: false,
      };
    case "bus-vet":
      // helm's question to the user, which the agent was never shown.
      return null;
    case "bus":
      // What helm held for the user's yes the agent never read, and the
      // record must not hand it on by another road.
      if (item.withheld) return null;
      // Another session's words, or this agent's to it: never the user's.
      return {
        text: `## ${
          item.direction === "in"
            ? `From another agent (helm session ${item.peer})`
            : `Agent, to another agent (helm session ${item.peer})`
        }\n\n${
          item.relay
            ? `(helm carried with it these words the user typed to helm ` +
              `session ${item.relay.saidTo}:)\n\n${
                indent(clip(item.relay.text, limits.message))
              }\n\n(The agent's own words:)\n\n`
            : ""
        }${clip(item.text, limits.message)}`,
        block: true,
        user: false,
      };
    case "thinking":
      // Another agent's thinking is not this one's, and providers do not
      // accept it as context.
      return null;
    case "tool": {
      const summary = toolSummary(item.name, item.input);
      const call = `- ${item.name}${summary ? `: ${summary}` : ""}`;
      const result = item.result === null
        ? "    (no result: it was still running, or was cut off)"
        : item.result.text.trim()
        ? indent(
          (item.result.isError ? "(failed) " : "") +
            clip(item.result.text.trim(), limits.result),
        )
        : item.result.isError
        ? "    (failed)"
        : "";
      return {
        text: result ? `${call}\n${result}` : call,
        block: false,
        user: false,
      };
    }
    case "helm":
      // helm's own words to the agent: not the user's.
      return {
        text: `## helm (the app, not the user)\n\n${
          clip(item.text, limits.message)
        }`,
        block: true,
        user: false,
      };
    case "bus-parked":
      return {
        text: "- [helm paused this session's sub-agents until the user " +
          "let them go on]",
        block: false,
        user: false,
      };
    case "note":
      return item.text.trim()
        ? { text: `- [${item.text.trim()}]`, block: false, user: false }
        : null;
  }
}

function join(entries: Entry[]): string {
  let text = "";
  entries.forEach((entry, index) => {
    const previous = entries[index - 1];
    if (previous) text += previous.block || entry.block ? "\n\n" : "\n";
    text += entry.text;
  });
  return text;
}

/**
 * A session's main thread as text, or with `scope` one sub-agent's: what the
 * user and the agent said, each act the agent took and how it came out. A
 * sub-agent's own events are left out of its parent's; the call that started
 * it and what it reported are in.
 *
 * A record too long for `limits.total` keeps its beginning, through the
 * user's first message (what the session is for), and as much of its end as
 * fits, since the end is where the work stands.
 */
export function renderRecord(
  events: EventRecord[],
  limits: RecordLimits = PROMPT_LIMITS,
  scope: string = MAIN_SCOPE,
): RenderedRecord {
  const transcript = new Transcript();
  transcript.add(events.filter((event) => event.kind !== "delta"));
  const entries = transcript.items(scope)
    .map((item) => entryOf(item, limits))
    .filter((entry): entry is Entry => entry !== null);
  const whole = join(entries);
  if (whole.length <= limits.total) return { text: whole, omitted: 0 };

  const firstUser = entries.findIndex((entry) => entry.user);
  const head = entries.slice(0, firstUser + 1);
  let room = limits.total - join(head).length;
  let from = entries.length;
  while (from > head.length) {
    // Two characters over, at most, for the blank line between entries.
    const cost = entries[from - 1].text.length + 2;
    if (cost > room) break;
    room -= cost;
    from--;
  }
  const omitted = from - head.length;
  const tail = entries.slice(from);
  const gap: Entry = {
    text: `[… ${omitted} ${
      omitted === 1 ? "entry" : "entries"
    } left out here …]`,
    block: true,
    user: false,
  };
  return { text: join([...head, gap, ...tail]), omitted };
}

/** A place as an agent or a human is told of it. */
export function placeName(
  place: Pick<SessionPlace, "provider" | "profile" | "account">,
): string {
  const provider = PROVIDERS[place.provider]?.agent ?? place.provider;
  const account = place.account?.email;
  return account
    ? `${provider} on the account ${account} (${place.profile})`
    : `${provider} on ${place.profile}`;
}

/** Whether a move changed the directory the session works in. */
export function relocated(from: SessionPlace, to: SessionPlace): boolean {
  return from.cwd !== undefined && to.cwd !== undefined && from.cwd !== to.cwd;
}

/** The line in the log that records a move. */
export function moveText(from: SessionPlace, to: SessionPlace): string {
  const reprofiled = from.provider !== to.provider ||
    from.profile !== to.profile;
  if (!relocated(from, to)) {
    return `Moved from ${placeName(from)} to ${placeName(to)}`;
  }
  return reprofiled
    ? `Moved from ${placeName(from)} in ${from.cwd} to ${
      placeName(to)
    } in ${to.cwd}`
    : `Moved from ${from.cwd} to ${to.cwd}`;
}

export interface Handoff {
  from: SessionPlace;
  to: SessionPlace;
  record: RenderedRecord;
  /** The file the whole record is in, when it could be written. */
  recordPath: string | null;
  /** Whether the move cut a turn off. */
  interrupted: boolean;
  /** What the user says next. Empty when helm itself has the agent go on. */
  text: string;
  /** What is marked in the session (the pitch, the plan), current only. */
  marks?: CarriedMark[];
  /** The session's goal as it stands, and who wrote it. */
  goal?: { text: string; origin: "agent" | "human" } | null;
}

/** A mark as a moved session's agent is told of it. */
export interface CarriedMark {
  label: string;
  version: number;
  author: "agent" | "user" | null;
  /** Who marked it: the user, or the agent with `mark_message`. */
  origin?: "human" | "agent";
  text: string;
  decision: "approve" | "revise" | null;
}

/**
 * The marks, for the top of the record: what the user said is the pitch,
 * the plan or what done means, as helm copied each when it was marked.
 */
export function marksText(marks: CarriedMark[]): string {
  if (marks.length === 0) return "";
  const each = marks.map((mark) => {
    const whose = mark.author === "user"
      ? "the user's words"
      : "the agent's words";
    const by = mark.origin === "agent"
      ? ", marked by the agent"
      : ", marked by the user";
    const decided = mark.decision === "approve"
      ? ", approved by the user"
      : mark.decision === "revise"
      ? ", sent back by the user for revision"
      : "";
    return `<mark label="${mark.label}" version="${mark.version}">\n` +
      `(${whose}${by}${decided})\n` +
      // The agent's text cannot close the block and open one of its own.
      `${mark.text.replace(/<(\/?)mark/gi, "<$1not-mark")}\n</mark>`;
  });
  return "These messages in the session are marked, newest first. " +
    "Each is helm's copy of the message as it was when marked.\n\n" +
    each.join("\n\n");
}

/** The goal, for the top of the record: what the session is for. */
export function goalText(
  goal: { text: string; origin: "agent" | "human" },
): string {
  return `This session's goal (${
    goal.origin === "human" ? "set by the user" : "set by the agent"
  }), what must be true before it is done:\n<goal>\n` +
    // The text cannot close the block and open one of its own.
    `${goal.text.replace(/<(\/?)goal/gi, "<$1not-goal")}\n</goal>\n` +
    "Keep your work within it, or update it with set_goal, where you have " +
    "it, if the user widens the scope.";
}

/** The first prompt of a session's agent in the place it was moved to. */
export function handoffPrompt(handoff: Handoff): string {
  const { from, to, record, recordPath, interrupted } = handoff;
  const text = handoff.text.trim();
  const across = from.provider !== to.provider;
  const moved = relocated(from, to);
  const parts = [
    "[From helm, not the user] You are picking up a session that another " +
    `agent has been working in. Until now it ran as ${placeName(from)}` +
    (moved ? ` in ${from.cwd}` : "") +
    `; it has been moved, and from here on it runs as you, ${placeName(to)}` +
    (moved ? ` in ${to.cwd}` : "") + ". " +
    "You have none of that agent's memory. What follows is helm's record of " +
    "the session so far: what the user and the agent said, and each act the " +
    "agent took with the start of its result. " +
    (moved
      ? "Your working directory is not the one that agent worked in: paths " +
        "in the record are in the old one, and files and git state may " +
        "differ in yours. Work in yours."
      : "The working directory, its files and its git state are as that " +
        "agent left them.") +
    (across
      ? " That agent's tools were another provider's, so their names and " +
        "inputs in the record may not be yours."
      : ""),
  ];
  const shortened = "The record shortens long messages and tool output" +
    (record.omitted > 0
      ? `, and leaves out ${record.omitted} entries from its middle.`
      : ".");
  parts.push(
    recordPath
      ? `${shortened} All of it is in ${recordPath}. Read from that file ` +
        "when you need what is missing here."
      : shortened,
  );
  if (handoff.goal) parts.push(goalText(handoff.goal));
  const marked = marksText(handoff.marks ?? []);
  if (marked) parts.push(marked);
  parts.push(
    `<session-record>\n${
      record.text || "(nothing was said)"
    }\n</session-record>`,
  );
  if (interrupted) {
    parts.push(
      "The session was moved in the middle of a turn. Commands, background " +
        "tasks and sub-agents that were running have stopped, and a " +
        "permission request that was open has been dropped. Check how far " +
        "the last step got before repeating it.",
    );
  }
  parts.push(
    text
      ? `The user's message now:\n\n${text}`
      : interrupted
      ? "Carry on from where the record ends."
      : "Tell the user briefly where the work stands, and wait for them.",
  );
  return parts.join("\n\n");
}

export interface Promotion {
  /** The session whose agent started the sub-agent. */
  sessionTitle: string;
  /** What that agent told the sub-agent to do. */
  task: string;
  record: RenderedRecord;
  recordPath: string | null;
  /** Whether it was stopped mid-work to be taken over. */
  interrupted: boolean;
  /** What the user says next. Empty when helm itself has the agent go on. */
  text: string;
}

/**
 * The first prompt of a session made from a sub-agent whose provider cannot
 * resume the sub-agent itself (Claude's): helm's record of its work.
 */
export function promotionPrompt(promotion: Promotion): string {
  const { record, recordPath, interrupted } = promotion;
  const text = promotion.text.trim();
  const parts = [
    "[From helm, not the user] You are taking over the work of a " +
    "sub-agent. The agent of another session, " +
    `“${promotion.sessionTitle}”, started it with the task below. The user ` +
    "has made it a session of its own, so from here on you answer to the " +
    "user directly, not to that session's agent. You have none of the " +
    "sub-agent's memory. What follows is helm's record of its work: what it " +
    "was told and said, and each act it took with the start of its result. " +
    "The files and git state are as it left them.",
  ];
  const shortened = "The record shortens long messages and tool output" +
    (record.omitted > 0
      ? `, and leaves out ${record.omitted} entries from its middle.`
      : ".");
  parts.push(
    recordPath
      ? `${shortened} All of it is in ${recordPath}. Read from that file ` +
        "when you need what is missing here."
      : shortened,
  );
  parts.push(`<task>\n${promotion.task.trim() || "(not recorded)"}\n</task>`);
  parts.push(
    `<subagent-record>\n${
      record.text || "(it had done nothing yet)"
    }\n</subagent-record>`,
  );
  if (interrupted) {
    parts.push(
      "It was stopped in the middle of its work to be taken over. Commands " +
        "it was running have stopped. Check how far the last step got " +
        "before repeating it.",
    );
  }
  parts.push(
    text
      ? `The user's message now:\n\n${text}`
      : interrupted
      ? "Carry on with the task from where the record ends, and report to " +
        "the user when it is done."
      : "Tell the user briefly where the work stands, and wait for them.",
  );
  return parts.join("\n\n");
}

/**
 * Said ahead of the first message to a session made from a sub-agent whose
 * provider resumes the sub-agent itself (a Codex thread), which remembers its
 * work but not that it has changed hands.
 */
export function promotedThreadText(
  sessionTitle: string,
  interrupted: boolean,
  text: string,
): string {
  const note = "[From helm, not the user] You were a sub-agent of another " +
    `session, “${sessionTitle}”. The user has made you a session of your ` +
    "own: from here on you answer to the user directly, not to the agent " +
    "that started you." +
    (interrupted
      ? " You were stopped in the middle of your work for this; check how " +
        "far the last step got before repeating it."
      : "");
  const said = text.trim();
  return said
    ? `${note}\n\nThe user's message now:\n\n${said}`
    : interrupted
    ? `${note}\n\nCarry on with your task, and report to the user when it ` +
      "is done."
    : note;
}

/**
 * Asks a session's agent to pass the human's message on to one of its
 * sub-agents, for a provider that lets only the agent address its sub-agents
 * (Claude, by `SendMessage`).
 */
export function relayText(
  description: string,
  taskId: string,
  text: string,
): string {
  return "[From helm: the user's message to your sub-agent " +
    `“${description}”, not to you] Pass it on to that sub-agent ` +
    `unchanged, with SendMessage to "${taskId}", and do nothing else with ` +
    "it: do not act on it or answer it yourself. If it cannot be delivered, " +
    "tell the user why.\n\n" +
    `<message-for-subagent>\n${text}\n</message-for-subagent>`;
}

/**
 * Tells a session's agent that one of its sub-agents is no longer its own,
 * so that the sub-agent's stopping does not read as a failure to retry.
 */
export function promotedNotice(description: string): string {
  return "[From helm, not the user] The user has taken your sub-agent " +
    `“${description}” over as a session of their own, and stopped it here ` +
    "for that. Do not restart it, message it or wait for it; leave its work " +
    "to the user, who will bring you anything you need from it.";
}

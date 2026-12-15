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
 * A provider's own transcript would carry more, but neither provider has an
 * interface that moves one between logins. Do not reach for the Claude Agent
 * SDK's `sessionStore` to make one: resuming from a store runs the session in
 * a temporary configuration directory the SDK copies the profile's
 * credentials file into (0.3.347), which helm must never cause. Codex's
 * `thread/resume` takes a thread id and nothing else. If either gains one,
 * it becomes another value of `MovedEvent.carry`, chosen where the session
 * is moved within one provider; this record stays what crosses providers.
 */

import {
  type Item,
  MAIN_SCOPE,
  toolSummary,
  Transcript,
} from "../client/model.ts";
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
 * A session's main thread as text: what the user and the agent said, each
 * act the agent took and how it came out. A sub-agent's own events are left
 * out; the call that started it and what it reported are in.
 *
 * A record too long for `limits.total` keeps its beginning, through the
 * user's first message (what the session is for), and as much of its end as
 * fits, since the end is where the work stands.
 */
export function renderRecord(
  events: EventRecord[],
  limits: RecordLimits = PROMPT_LIMITS,
): RenderedRecord {
  const transcript = new Transcript();
  transcript.add(events.filter((event) => event.kind !== "delta"));
  const entries = transcript.items(MAIN_SCOPE)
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

const PROVIDER_NAMES: Record<string, string> = {
  claude: "Claude Code",
  codex: "Codex",
};

/** A place as an agent or a human is told of it. */
export function placeName(
  place: Pick<SessionPlace, "provider" | "profile" | "account">,
): string {
  const provider = PROVIDER_NAMES[place.provider] ?? place.provider;
  const account = place.account?.email;
  return account
    ? `${provider} on the account ${account} (${place.profile})`
    : `${provider} on ${place.profile}`;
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
}

/** The first prompt of a session's agent in the place it was moved to. */
export function handoffPrompt(handoff: Handoff): string {
  const { from, to, record, recordPath, interrupted } = handoff;
  const text = handoff.text.trim();
  const across = from.provider !== to.provider;
  const parts = [
    "[From helm, not the user] You are picking up a session that another " +
    `agent has been working in. Until now it ran as ${placeName(from)}; it ` +
    `has been moved, and from here on it runs as you, ${placeName(to)}. ` +
    "You have none of that agent's memory. What follows is helm's record of " +
    "the session so far: what the user and the agent said, and each act the " +
    "agent took with the start of its result. The working directory, its " +
    "files and its git state are as that agent left them." +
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

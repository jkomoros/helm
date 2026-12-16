/**
 * The messages on the one WebSocket between a page and the web server. The
 * page sends commands and asks for stretches of a session's log; the server
 * pushes everything else. Nothing polls.
 */

import {
  type AttachedFile,
  type Command,
  type EventRecord,
  type HeldAct,
  type HostDescription,
  type ModelDescription,
  type ProfileAccount,
  type ProfileLimit,
  PROVIDER_IDS,
  type ProviderId,
  type Receipt,
  type SessionDetails,
  type SessionRecord,
} from "../host/types.ts";

/** New code in the checkout that could be running instead. */
export interface UpdateStatus {
  /** The commit an answer to the banner names. */
  commit: string;
  /** How it failed its checks, so it will not be used. Null when it passed. */
  problem: string | null;
  /** Subjects of the commits it adds, newest first. */
  changes: string[];
  /**
   * It has been agreed to, and happens as soon as the orchestrator has no
   * sub-agent running. Other sessions are not waited for: the restart resumes
   * them.
   */
  approved: boolean;
  /** The orchestrator's running sub-agents it would wait for now. */
  waitingFor: string[];
  /** False when nothing would start helm again, so a human has to. */
  canRestart: boolean;
}

export type ServerMessage =
  | {
    type: "hello";
    version: string;
    user: string;
    description: HostDescription;
    sessions: SessionRecord[];
    held: HeldAct[];
    limits: ProfileLimit[];
    update: UpdateStatus | null;
  }
  | { type: "update"; update: UpdateStatus | null }
  /**
   * The server now serves a different page, without having restarted. A page
   * on another version reloads, as on a `hello` that names one.
   */
  | { type: "version"; version: string }
  | { type: "session"; session: SessionRecord }
  | { type: "held"; sessionId: string; held: HeldAct[] }
  | { type: "limits"; limits: ProfileLimit[] }
  | { type: "models"; profile: string; models: ModelDescription[] }
  | { type: "account"; profile: string; account: ProfileAccount }
  /** One live event of the session this socket has open. */
  | { type: "event"; event: EventRecord }
  /**
   * The answer to `open`. With `reset`, the events replace what the page
   * holds; without, they follow it.
   */
  | {
    type: "events";
    sessionId: string;
    events: EventRecord[];
    reset: boolean;
    hasMoreBefore?: boolean;
  }
  | {
    type: "older";
    sessionId: string;
    events: EventRecord[];
    hasMoreBefore: boolean;
  }
  | { type: "receipt"; receipt: Receipt }
  /** The answer to `details`. */
  | { type: "details"; details: SessionDetails }
  | { type: "error"; message: string };

/** A command as the page sends it: the server fills in who issued it. */
export type ClientCommand = Command extends infer C
  ? C extends Command ? Omit<C, "issuedBy"> : never
  : never;

export type ClientMessage =
  /** Follow a session. With `afterSeq`, send only what follows it. */
  | { type: "open"; sessionId: string; afterSeq?: number }
  | { type: "close" }
  | { type: "older"; sessionId: string; beforeSeq: number }
  /**
   * What the details rail shows beyond the session's record. With `fresh`,
   * looked up again rather than reused.
   */
  | { type: "details"; sessionId: string; fresh?: boolean }
  /**
   * Agrees to an update, or takes that back. With `now`, sessions at work are
   * cut off and resumed rather than waited for.
   */
  | {
    type: "approve-update";
    commit: string;
    approved: boolean;
    now?: boolean;
  }
  | { type: "command"; command: ClientCommand };

/** Events sent when a session is opened cold, and per older page. */
export const PAGE_SIZE = 300;
/**
 * A page that is further behind than this is sent a fresh tail instead of
 * the whole gap.
 */
export const MAX_CATCH_UP = 2000;
const MAX_TEXT = 1_000_000;
/** Sub-agents one command may clear. */
const MAX_CLEARED = 1000;
/** What one piece of feedback may carry. The page checks before it sends. */
export const MAX_ATTACHED_FILES = 10;
export const MAX_ATTACHED_BYTES = 20 * 1024 * 1024;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown, name: string, max = 1000): string {
  if (typeof value !== "string" || value.length > max) {
    throw new Error(`${name} must be a string of at most ${max} characters`);
  }
  return value;
}

function optionalText(
  value: unknown,
  name: string,
  max = 1000,
): string | undefined {
  return value === undefined || value === null
    ? undefined
    : text(value, name, max);
}

function seq(value: unknown, name: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    throw new Error(`${name} must be a whole number`);
  }
  return value;
}

function attachedFiles(value: unknown): AttachedFile[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > MAX_ATTACHED_FILES) {
    throw new Error(`files must be a list of at most ${MAX_ATTACHED_FILES}`);
  }
  let bytes = 0;
  return value.map((file: unknown) => {
    if (!isRecord(file)) throw new Error("a file must be an object");
    const { data } = file;
    if (typeof data !== "string" || !/^[A-Za-z0-9+/]*={0,2}$/.test(data)) {
      throw new Error("a file's data must be base64");
    }
    bytes += Math.floor(data.replace(/=+$/, "").length * 3 / 4);
    if (bytes > MAX_ATTACHED_BYTES) {
      throw new Error("the attached files are too large");
    }
    return { name: text(file.name, "file name"), data };
  });
}

function provider(value: unknown): ProviderId | undefined {
  if (value === undefined || value === null) return undefined;
  if (!PROVIDER_IDS.includes(value as ProviderId)) {
    throw new Error(`provider must be one of ${PROVIDER_IDS.join(", ")}`);
  }
  return value as ProviderId;
}

function parseCommand(raw: unknown, issuedBy: string): Command {
  if (!isRecord(raw)) throw new Error("command must be an object");
  const id = text(raw.id, "command.id", 100);
  if (!id) throw new Error("command.id must not be empty");
  const base = { id, issuedBy };
  const sessionId = () => text(raw.sessionId, "sessionId", 100);
  switch (raw.kind) {
    case "start": {
      if (raw.sandbox !== undefined && typeof raw.sandbox !== "boolean") {
        throw new Error("sandbox must be true or false");
      }
      return {
        ...base,
        kind: "start",
        cwd: text(raw.cwd, "cwd", 4096),
        prompt: text(raw.prompt, "prompt", MAX_TEXT),
        provider: provider(raw.provider),
        profile: optionalText(raw.profile, "profile"),
        mode: optionalText(raw.mode, "mode", 50),
        model: optionalText(raw.model, "model", 200),
        sandbox: raw.sandbox,
        title: optionalText(raw.title, "title", 200),
        trustDirectory: raw.trustDirectory === true,
      };
    }
    case "prompt":
      return {
        ...base,
        kind: "prompt",
        sessionId: sessionId(),
        text: text(raw.text, "text", MAX_TEXT),
      };
    case "feedback":
      return {
        ...base,
        kind: "feedback",
        text: text(raw.text, "text", MAX_TEXT),
        page: optionalText(raw.page, "page", 500),
        files: attachedFiles(raw.files),
      };
    case "interrupt":
      return { ...base, kind: "interrupt", sessionId: sessionId() };
    case "rename":
      return {
        ...base,
        kind: "rename",
        sessionId: sessionId(),
        title: text(raw.title, "title", 200),
      };
    case "set-mode":
      return {
        ...base,
        kind: "set-mode",
        sessionId: sessionId(),
        mode: text(raw.mode, "mode", 50),
      };
    case "set-model":
      return {
        ...base,
        kind: "set-model",
        sessionId: sessionId(),
        model: text(raw.model, "model", 200),
      };
    case "archive":
      if (typeof raw.archived !== "boolean") {
        throw new Error("archived must be true or false");
      }
      return {
        ...base,
        kind: "archive",
        sessionId: sessionId(),
        archived: raw.archived,
      };
    case "move":
      return {
        ...base,
        kind: "move",
        sessionId: sessionId(),
        provider: provider(raw.provider),
        profile: optionalText(raw.profile, "profile"),
        cwd: optionalText(raw.cwd, "cwd", 4096),
        model: optionalText(raw.model, "model", 200),
        trustDirectory: raw.trustDirectory === true,
      };
    case "set-group":
      return {
        ...base,
        kind: "set-group",
        sessionId: sessionId(),
        group: raw.group === null ? null : text(raw.group, "group", 4096),
      };
    case "clear-subagents": {
      if (!Array.isArray(raw.ids) || raw.ids.length > MAX_CLEARED) {
        throw new Error(`ids must be a list of at most ${MAX_CLEARED}`);
      }
      if (typeof raw.cleared !== "boolean") {
        throw new Error("cleared must be true or false");
      }
      return {
        ...base,
        kind: "clear-subagents",
        sessionId: sessionId(),
        ids: raw.ids.map((id: unknown) => text(id, "id", 200)),
        cleared: raw.cleared,
      };
    }
    case "message-subagent":
      return {
        ...base,
        kind: "message-subagent",
        sessionId: sessionId(),
        subagentId: text(raw.subagentId, "subagentId", 200),
        text: text(raw.text, "text", MAX_TEXT),
      };
    case "stop-subagent":
    case "promote-subagent":
      return {
        ...base,
        kind: raw.kind,
        sessionId: sessionId(),
        subagentId: text(raw.subagentId, "subagentId", 200),
      };
    case "answer-held-act": {
      if (raw.decision !== "allow" && raw.decision !== "deny") {
        throw new Error("decision must be allow or deny");
      }
      let answers: Record<string, string> | undefined;
      if (raw.answers !== undefined) {
        if (!isRecord(raw.answers)) throw new Error("answers must be a map");
        answers = {};
        for (const [question, answer] of Object.entries(raw.answers)) {
          answers[question] = text(answer, "answer", 10_000);
        }
      }
      return {
        ...base,
        kind: "answer-held-act",
        sessionId: sessionId(),
        heldActId: text(raw.heldActId, "heldActId", 100),
        digest: text(raw.digest, "digest", 64),
        decision: raw.decision,
        note: optionalText(raw.note, "note", 10_000),
        answers,
      };
    }
    default:
      throw new Error("unknown command kind");
  }
}

export type ParsedClientMessage =
  | Exclude<ClientMessage, { type: "command" }>
  | { type: "command"; command: Command };

/**
 * Checks a message from a page. Throws on anything malformed. `issuedBy` is
 * the authenticated user, never something the page said.
 */
export function parseClientMessage(
  data: string,
  issuedBy: string,
): ParsedClientMessage {
  const raw: unknown = JSON.parse(data);
  if (!isRecord(raw)) throw new Error("message must be an object");
  switch (raw.type) {
    case "open":
      return {
        type: "open",
        sessionId: text(raw.sessionId, "sessionId", 100),
        afterSeq: raw.afterSeq === undefined
          ? undefined
          : seq(raw.afterSeq, "afterSeq"),
      };
    case "close":
      return { type: "close" };
    case "older":
      return {
        type: "older",
        sessionId: text(raw.sessionId, "sessionId", 100),
        beforeSeq: seq(raw.beforeSeq, "beforeSeq"),
      };
    case "details":
      return {
        type: "details",
        sessionId: text(raw.sessionId, "sessionId", 100),
        fresh: raw.fresh === true,
      };
    case "approve-update":
      return {
        type: "approve-update",
        commit: text(raw.commit, "commit", 100),
        approved: raw.approved === true,
        now: raw.now === true,
      };
    case "command":
      return { type: "command", command: parseCommand(raw.command, issuedBy) };
    default:
      throw new Error("unknown message type");
  }
}

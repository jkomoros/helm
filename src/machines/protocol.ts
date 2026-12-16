/**
 * The messages on the WebSocket between home (the helm server) and a linked
 * machine. The machine opens it. See `docs/machines.md`.
 */

/** The headers a machine names itself and proves it with, on the upgrade. */
export const MACHINE_HEADER = "x-helm-machine";
export const MACHINE_KEY_HEADER = "x-helm-machine-key";

/** How often a machine checks that home is still there. */
export const HEARTBEAT_MS = 20_000;

/** A command as home sends it. */
export interface RemoteCommand {
  id: string;
  /** The session that asked. */
  sessionId: string;
  command: string;
  /** Left out, the user's home directory. May start with `~/`. */
  cwd?: string;
  /** The machine stops it after this long, link or no link. */
  timeoutMs: number;
}

/** How a command ended. */
export interface CommandResult {
  id: string;
  /** Null when it was killed, or never started. */
  exitCode: number | null;
  /** Standard output and error as they came, the middle cut out if long. */
  output: string;
  /** Why it did not run to its own end, or did not start. */
  cutShort: "timeout" | "stopped" | "not-started" | null;
}

export type HomeMessage =
  | { type: "run"; command: RemoteCommand }
  | { type: "stop"; id: string }
  /** The result has reached the agent, so the machine can forget it. */
  | { type: "collected"; id: string }
  | { type: "pong" };

export type MachineMessage =
  /**
   * Always first. Between them, `running` and `finished` name every command
   * the machine knows of; the results of the finished ones follow.
   */
  | {
    type: "hello";
    host: string;
    running: RemoteCommand[];
    finished: string[];
  }
  /**
   * A command ended. Sent again on each new connection until home says it
   * was collected. It carries the command, for a home that restarted and no
   * longer knows it.
   */
  | { type: "done"; command: RemoteCommand; result: CommandResult }
  | { type: "ping" };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function remoteCommand(value: unknown): RemoteCommand {
  if (
    !isRecord(value) || typeof value.id !== "string" ||
    typeof value.sessionId !== "string" || typeof value.command !== "string" ||
    typeof value.timeoutMs !== "number" ||
    (value.cwd !== undefined && typeof value.cwd !== "string")
  ) throw new Error("malformed command");
  const { id, sessionId, command, cwd, timeoutMs } = value;
  return { id, sessionId, command, timeoutMs, ...(cwd ? { cwd } : {}) };
}

/** Checks a message from home. Throws on anything malformed. */
export function parseHomeMessage(data: unknown): HomeMessage {
  const raw: unknown = typeof data === "string" ? JSON.parse(data) : null;
  if (isRecord(raw)) {
    if (raw.type === "pong") return { type: "pong" };
    if (raw.type === "run") {
      return { type: "run", command: remoteCommand(raw.command) };
    }
    if (
      (raw.type === "stop" || raw.type === "collected") &&
      typeof raw.id === "string"
    ) return { type: raw.type, id: raw.id };
  }
  throw new Error("malformed message from home");
}

/** Checks a message from a machine. Throws on anything malformed. */
export function parseMachineMessage(data: unknown): MachineMessage {
  const raw: unknown = typeof data === "string" ? JSON.parse(data) : null;
  if (isRecord(raw)) {
    if (raw.type === "ping") return { type: "ping" };
    if (
      raw.type === "hello" && typeof raw.host === "string" &&
      Array.isArray(raw.running) && Array.isArray(raw.finished)
    ) {
      return {
        type: "hello",
        host: raw.host.slice(0, 200),
        running: raw.running.map(remoteCommand),
        finished: raw.finished.map(String),
      };
    }
    if (raw.type === "done" && isRecord(raw.result)) {
      const command = remoteCommand(raw.command);
      const { exitCode, output, cutShort } = raw.result;
      if (
        (exitCode === null || typeof exitCode === "number") &&
        typeof output === "string" &&
        (cutShort === null || cutShort === "timeout" ||
          cutShort === "stopped" || cutShort === "not-started")
      ) {
        return {
          type: "done",
          command,
          result: { id: command.id, exitCode, output, cutShort },
        };
      }
    }
  }
  throw new Error("malformed message from a machine");
}

/**
 * Runs home's commands on this Mac. It knows nothing of the connection: a
 * command carries on while the link is down, and its result is kept until
 * home has it.
 */

import { homedir } from "node:os";
import { expandHome } from "../config.ts";
import type { CommandResult, RemoteCommand } from "./protocol.ts";

const HEAD_CHARS = 20_000;
const TAIL_CHARS = 40_000;
/** Between asking a command to end and killing it. */
const KILL_AFTER_MS = 5_000;
/** How long output may still arrive once the shell has ended. */
const DRAIN_MS = 500;
/** Finished commands kept for a home that never collects them. */
const MAX_KEPT = 200;

/**
 * Runs the command, its argument, and beside it a watcher that holds the
 * other end of this program's pipe. However this program ends, the pipe ends
 * with it, and the watcher then kills the whole group: otherwise a command
 * would run on with no limit and nobody able to stop it. A command that ends
 * by itself takes the watcher along, and what it left running is let be.
 */
const SUPERVISE = `
exec 3<&0 </dev/null
(cat <&3; kill -KILL 0) >/dev/null 2>&1 &
watcher=$!
exec 3<&-
/bin/zsh -lc "$1"
code=$?
{ kill -KILL $watcher; wait $watcher; } >/dev/null 2>&1
exit $code`;

/** Keeps the start and the end of what it is given. */
export class OutputBuffer {
  #head = "";
  #tail = "";
  #dropped = 0;

  add(text: string): void {
    const room = HEAD_CHARS - this.#head.length;
    if (room > 0) {
      this.#head += text.slice(0, room);
      text = text.slice(room);
    }
    this.#tail += text;
    const over = this.#tail.length - TAIL_CHARS;
    if (over > 0) {
      this.#tail = this.#tail.slice(over);
      this.#dropped += over;
    }
  }

  toString(): string {
    return this.#dropped === 0
      ? this.#head + this.#tail
      : `${this.#head}\n[… ${this.#dropped} characters left out …]\n${this.#tail}`;
  }
}

interface Running {
  command: RemoteCommand;
  stop(why: "timeout" | "stopped"): void;
  ended: Promise<void>;
}

export interface Finished {
  command: RemoteCommand;
  result: CommandResult;
}

export class Executor {
  #running = new Map<string, Running>();
  #finished = new Map<string, Finished>();
  #onDone: (finished: Finished) => void;

  constructor(onDone: (finished: Finished) => void) {
    this.#onDone = onDone;
  }

  running(): RemoteCommand[] {
    return [...this.#running.values()].map(({ command }) => command);
  }

  /** What has ended and has not been collected, oldest first. */
  finished(): Finished[] {
    return [...this.#finished.values()];
  }

  /** Starts a command. One already known by its id is not run again. */
  run(command: RemoteCommand): void {
    if (this.#running.has(command.id) || this.#finished.has(command.id)) return;
    let child: Deno.ChildProcess;
    try {
      child = new Deno.Command("/bin/sh", {
        args: ["-c", SUPERVISE, "helm", command.command],
        cwd: command.cwd ? expandHome(command.cwd) : homedir(),
        stdin: "piped",
        stdout: "piped",
        stderr: "piped",
        // A process group of its own, so that stopping it stops all of it.
        detached: true,
      }).spawn();
    } catch (error) {
      this.#finish(command, {
        id: command.id,
        exitCode: null,
        output: error instanceof Error ? error.message : String(error),
        cutShort: "not-started",
      });
      return;
    }
    const output = new OutputBuffer();
    let closed = false;
    // Read to the end even after the result is sent: something the command
    // left running would be killed by writing to a closed pipe.
    const drain = async (stream: ReadableStream<Uint8Array>) => {
      const decoder = new TextDecoder();
      try {
        for await (const bytes of stream) {
          const text = decoder.decode(bytes, { stream: true });
          if (!closed) output.add(text);
        }
      } catch {
        // The pipe went with the process.
      }
    };
    const drained = Promise.all([drain(child.stdout), drain(child.stderr)]);

    let cutShort: CommandResult["cutShort"] = null;
    let killTimer: ReturnType<typeof setTimeout> | undefined;
    const signal = (name: Deno.Signal) => {
      try {
        Deno.kill(-child.pid, name);
      } catch {
        // Already gone.
      }
    };
    let over = false;
    const stop = (why: "timeout" | "stopped") => {
      if (cutShort || over) return;
      cutShort = why;
      signal("SIGTERM");
      killTimer = setTimeout(() => signal("SIGKILL"), KILL_AFTER_MS);
    };
    const limit = setTimeout(() => stop("timeout"), command.timeoutMs);

    const ended = (async () => {
      const status = await child.status;
      over = true;
      child.stdin.close().catch(() => {});
      clearTimeout(limit);
      clearTimeout(killTimer);
      // What ignored the request to end does not outlive the shell.
      if (cutShort) signal("SIGKILL");
      let drainTimer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        drained,
        new Promise((resolve) => (drainTimer = setTimeout(resolve, DRAIN_MS))),
      ]);
      clearTimeout(drainTimer);
      closed = true;
      this.#running.delete(command.id);
      this.#finish(command, {
        id: command.id,
        exitCode: status.signal ? null : status.code,
        output: output.toString(),
        cutShort,
      });
    })();
    this.#running.set(command.id, { command, stop, ended });
  }

  stop(id: string): void {
    this.#running.get(id)?.stop("stopped");
  }

  collected(id: string): void {
    this.#finished.delete(id);
  }

  /** Stops everything, and resolves once it has. */
  async stopAll(): Promise<void> {
    const running = [...this.#running.values()];
    for (const { stop } of running) stop("stopped");
    await Promise.all(running.map(({ ended }) => ended));
  }

  #finish(command: RemoteCommand, result: CommandResult): void {
    const finished = { command, result };
    this.#finished.set(command.id, finished);
    for (const id of this.#finished.keys()) {
      if (this.#finished.size <= MAX_KEPT) break;
      this.#finished.delete(id);
    }
    this.#onDone(finished);
  }
}

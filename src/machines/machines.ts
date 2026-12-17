/**
 * Home's end of the links: which machines are connected, and the commands
 * sessions have running on them. It does not decide who may run what; the
 * host does (`docs/machines.md`, Authority).
 */

import type { MachineDescription } from "../host/types.ts";
import type { Enrolment } from "./enrolment.ts";
import {
  type CommandResult,
  HEARTBEAT_MS,
  type HomeMessage,
  parseMachineMessage,
  type RemoteCommand,
} from "./protocol.ts";

/** How long a command waits for a lost link before its caller is told. */
const GRACE_MS = 60_000;
/**
 * A machine speaks every `HEARTBEAT_MS`. One silent this long is asleep or
 * gone, whatever its socket says: behind a proxy, a socket to a Mac that slept
 * stays open.
 */
const SILENCE_MS = 2.5 * HEARTBEAT_MS;
/** Ids of collected commands remembered, in case a machine repeats one. */
const MAX_COLLECTED = 500;

/**
 * `lost`: there is no link, and the command may be running or done. `unknown`:
 * the machine is back and knows nothing of it.
 */
export type Outcome =
  | { state: "done"; result: CommandResult }
  | { state: "lost" }
  | { state: "unknown" };

/** A command as `check_machines` reports it. */
export interface CommandReport {
  machine: string;
  command: RemoteCommand;
  state: "running" | "lost" | "unknown" | "done";
  result: CommandResult | null;
}

interface Tracked {
  machine: string;
  command: RemoteCommand;
  result: CommandResult | null;
  unknown: boolean;
  /** To be stopped once its machine is connected again. */
  stopping: boolean;
  /** The caller still waiting for it, if any. */
  settle: ((outcome: Outcome) => void) | null;
}

interface Link {
  socket: WebSocket;
  host: string;
  /** Which linking of the name its code was from. */
  linkedAt: string | null;
}

export class Machines {
  #enrolment: Enrolment;
  #graceMs: number;
  #silenceMs: number;
  #allows: (sessionId: string, machine: string) => boolean = () => false;
  /** Commands whose results their sessions have had, newest last. */
  #collected = new Set<string>();
  #silences = new Map<WebSocket, ReturnType<typeof setTimeout>>();
  #links = new Map<string, Link>();
  #commands = new Map<string, Tracked>();
  #graces = new Map<string, ReturnType<typeof setTimeout>>();
  #listeners = new Set<() => void>();

  constructor(
    enrolment: Enrolment,
    { graceMs = GRACE_MS, silenceMs = SILENCE_MS }: {
      graceMs?: number;
      silenceMs?: number;
    } = {},
  ) {
    this.#silenceMs = silenceMs;
    this.#enrolment = enrolment;
    this.#graceMs = graceMs;
  }

  /**
   * Says which sessions may use which machines, for what a machine reports
   * after a break: the human may have taken it back meanwhile.
   */
  guard(allows: (sessionId: string, machine: string) => boolean): void {
    this.#allows = allows;
  }

  /**
   * The live link of a machine. One made with the code of a machine since
   * removed is closed, also when the name has been linked again.
   */
  #link(name: string): Link | null {
    const link = this.#links.get(name);
    if (!link) return null;
    if (
      link.linkedAt !== null &&
      link.linkedAt === this.#enrolment.linkedAt(name)
    ) return link;
    this.#drop(name, link.socket);
    return null;
  }

  /** Ends a link now, without waiting for the socket to agree. */
  #drop(name: string, socket: WebSocket): void {
    this.#detach(name, socket);
    socket.close();
  }

  list(): MachineDescription[] {
    let names: string[];
    try {
      names = this.#enrolment.names();
    } catch (error) {
      console.error("helm: the list of machines cannot be read", error);
      return [];
    }
    return names.map((name) => {
      const link = this.#link(name);
      const note = this.#enrolment.note(name);
      return {
        name,
        connected: !!link,
        host: link?.host ?? null,
        ...(note ? { note } : {}),
      };
    });
  }

  /**
   * Whether a grant made then is for the machine linked under that name now,
   * and not for another that had the name before it.
   */
  covers(name: string, grantedAt: string): boolean {
    try {
      const linkedAt = this.#enrolment.linkedAt(name);
      return linkedAt !== null && linkedAt <= grantedAt;
    } catch {
      return false;
    }
  }

  /** Calls `listener` when a machine connects or goes. */
  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** Whether a connection naming itself so is that machine. */
  async authenticate(
    name: string | null,
    key: string | null,
  ): Promise<boolean> {
    try {
      return await this.#enrolment.matches(name, key);
    } catch (error) {
      console.error("helm: the list of machines cannot be read", error);
      return false;
    }
  }

  /** Takes an authenticated machine's socket, not yet open. */
  attach(name: string, socket: WebSocket): void {
    const linkedAt = this.#enrolment.linkedAt(name);
    const heard = () => {
      clearTimeout(this.#silences.get(socket));
      this.#silences.set(
        socket,
        setTimeout(() => this.#drop(name, socket), this.#silenceMs),
      );
    };
    heard();
    socket.onmessage = (event) => {
      if (!this.#silences.has(socket)) return;
      heard();
      try {
        this.#onMessage(name, socket, linkedAt, event.data);
      } catch (error) {
        console.error(`helm: closing the link to ${name}`, error);
        socket.close(1002, "malformed message");
      }
    };
    socket.onerror = (event) => event.preventDefault();
    socket.onclose = () => this.#detach(name, socket);
  }

  #send(name: string, message: HomeMessage): boolean {
    const socket = this.#link(name)?.socket;
    if (socket?.readyState !== WebSocket.OPEN) return false;
    socket.send(JSON.stringify(message));
    return true;
  }

  #onMessage(
    name: string,
    socket: WebSocket,
    linkedAt: string | null,
    data: unknown,
  ): void {
    const message = parseMachineMessage(data);
    if (message.type === "hello") {
      // The newest connection is the machine: one it replaces is a socket
      // the machine has already given up on.
      const before = this.#links.get(name);
      this.#links.set(name, { socket, host: message.host, linkedAt });
      if (before && before.socket !== socket) this.#drop(name, before.socket);
      clearTimeout(this.#graces.get(name));
      this.#graces.delete(name);
      this.#reconcile(name, message.running, message.finished);
      this.#changed();
      return;
    }
    if (this.#links.get(name)?.socket !== socket) return;
    if (message.type === "ping") {
      this.#send(name, { type: "pong" });
      return;
    }
    const { command, result } = message;
    if (this.#collected.has(command.id)) {
      this.#send(name, { type: "collected", id: command.id });
      return;
    }
    const tracked = this.#commands.get(command.id) ??
      this.#track(name, command);
    if (tracked.machine !== name) return;
    tracked.result = result;
    this.#settle(tracked, { state: "done", result });
    // A session that may no longer use the machine will not ask for it.
    if (
      this.#commands.has(command.id) && !this.#allows(command.sessionId, name)
    ) this.#forget(tracked);
  }

  /** Squares what home thinks a machine is running with what it says. */
  #reconcile(
    name: string,
    running: RemoteCommand[],
    finished: string[],
  ): void {
    for (const command of running) {
      const tracked = this.#commands.get(command.id) ??
        this.#track(name, command);
      if (tracked.stopping || !this.#allows(tracked.command.sessionId, name)) {
        this.#send(name, { type: "stop", id: command.id });
      }
    }
    const known = new Set([...running.map(({ id }) => id), ...finished]);
    for (const tracked of this.#commands.values()) {
      if (
        tracked.machine !== name || tracked.result ||
        known.has(tracked.command.id)
      ) continue;
      tracked.unknown = true;
      this.#settle(tracked, { state: "unknown" });
    }
  }

  #track(machine: string, command: RemoteCommand): Tracked {
    const tracked: Tracked = {
      machine,
      command,
      result: null,
      unknown: false,
      stopping: false,
      settle: null,
    };
    this.#commands.set(command.id, tracked);
    return tracked;
  }

  #settle(tracked: Tracked, outcome: Outcome): void {
    const { settle } = tracked;
    if (!settle) return;
    tracked.settle = null;
    if (outcome.state !== "lost") this.#forget(tracked);
    settle(outcome);
  }

  #forget(tracked: Tracked): void {
    this.#commands.delete(tracked.command.id);
    if (tracked.result) {
      this.#collected.add(tracked.command.id);
      if (this.#collected.size > MAX_COLLECTED) {
        this.#collected.delete(this.#collected.values().next().value!);
      }
      this.#send(tracked.machine, {
        type: "collected",
        id: tracked.command.id,
      });
    }
  }

  #detach(name: string, socket: WebSocket): void {
    clearTimeout(this.#silences.get(socket));
    this.#silences.delete(socket);
    if (this.#links.get(name)?.socket !== socket) return;
    this.#links.delete(name);
    this.#graces.set(
      name,
      setTimeout(() => {
        this.#graces.delete(name);
        for (const tracked of this.#commands.values()) {
          if (tracked.machine === name) {
            this.#settle(tracked, { state: "lost" });
          }
        }
      }, this.#graceMs),
    );
    this.#changed();
  }

  #changed(): void {
    for (const listener of this.#listeners) listener();
  }

  /**
   * Runs a command, and resolves when it ends or its machine has been out of
   * reach too long. Throws when it cannot be sent at all.
   */
  run(machine: string, command: RemoteCommand): Promise<Outcome> {
    if (!this.#enrolment.names().includes(machine)) {
      // Removed while connected: this closes the link.
      this.#link(machine);
      throw new Error(`${machine} is not linked to helm.`);
    }
    if (!this.#send(machine, { type: "run", command })) {
      throw new Error(
        `${machine} is not connected. It may be asleep or off the network.`,
      );
    }
    return new Promise((resolve) => {
      this.#track(machine, command).settle = resolve;
    });
  }

  /**
   * What a session has on the machines named that nobody is waiting for. A
   * result reported here is collected, and is not reported again.
   */
  collect(sessionId: string, machines: string[]): CommandReport[] {
    const reports: CommandReport[] = [];
    for (const tracked of [...this.#commands.values()]) {
      const { machine, command, result, unknown } = tracked;
      if (command.sessionId !== sessionId || !machines.includes(machine)) {
        continue;
      }
      reports.push({
        machine,
        command,
        result,
        state: result
          ? "done"
          : unknown
          ? "unknown"
          : this.#link(machine)
          ? "running"
          : "lost",
      });
      if ((result || unknown) && !tracked.settle) this.#forget(tracked);
    }
    return reports;
  }

  /** Stops what a session is running, on one machine or on all. */
  stopSession(sessionId: string, machine?: string): void {
    for (const tracked of this.#commands.values()) {
      if (
        tracked.command.sessionId !== sessionId || tracked.result ||
        (machine !== undefined && tracked.machine !== machine)
      ) continue;
      tracked.stopping = true;
      this.#send(tracked.machine, { type: "stop", id: tracked.command.id });
    }
  }

  close(): void {
    for (const timer of this.#graces.values()) clearTimeout(timer);
    for (const [socket, timer] of this.#silences) {
      clearTimeout(timer);
      socket.onmessage = null;
    }
    this.#silences.clear();
    for (const { socket } of this.#links.values()) {
      socket.onclose = null;
      socket.close(1001, "helm is stopping");
    }
    this.#links.clear();
    this.#listeners.clear();
  }
}

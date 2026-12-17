/**
 * The tools an agent uses another Mac with. What they may reach is the
 * human's to say, per session; see `docs/machines.md`, Authority.
 */

import type { CommandReport, Machines } from "../machines/machines.ts";
import type { CommandResult } from "../machines/protocol.ts";
import type { SessionTool, ToolOutcome } from "./driver.ts";

const DEFAULT_LIMIT_SECONDS = 600;
const MAX_LIMIT_SECONDS = 3600;

export interface MachineToolsOptions {
  machines: Machines;
  sessionId: string;
  /** The machines the session may use at this moment. */
  allowed(): string[];
  /** Why quiet mode defers this command now (docs/quiet.md), or null. */
  deferred?(command: string): string | null;
  newId(): string;
}

function refused(text: string): ToolOutcome {
  return { text, isError: true };
}

function describeResult({ exitCode, output, cutShort }: CommandResult): string {
  const how = cutShort === "timeout"
    ? "Stopped at its time limit."
    : cutShort === "stopped"
    ? "Stopped by the user."
    : cutShort === "not-started"
    ? "It could not be started."
    : exitCode === null
    ? "Killed by a signal."
    : `Exit code ${exitCode}.`;
  return output.trim() ? `${how}\n\n${output}` : `${how} No output.`;
}

function describeReport(report: CommandReport): string {
  const line = `${report.machine}: ${report.command.command}`;
  switch (report.state) {
    case "running":
      return `${line}\nStill running.`;
    case "lost":
      return `${line}\nThe machine is not connected. It may be running or done.`;
    case "unknown":
      return `${line}\nThe machine restarted or never had it. How far it got ` +
        "is unknown: check before repeating it.";
    case "done":
      return `${line}\n${
        report.result ? describeResult(report.result) : "Done."
      }`;
  }
}

export function machineTools(options: MachineToolsOptions): SessionTool[] {
  const { machines, sessionId, allowed, deferred, newId } = options;
  return [
    {
      name: "run_on_machine",
      asksPermission: true,
      description:
        "Runs a shell command on another of the user's Macs and returns its " +
        "output when it ends. Use it only for work the user has sent there, " +
        "or that is plainly about that Mac (they said the thing runs there; " +
        "install an app on the laptop they sit at). Everything else belongs " +
        "on this Mac, with your ordinary tools. A linked Mac is not where " +
        "missing things are: if you cannot find something here, do not " +
        "guess it is on another Mac, and do not ask the user to let you use " +
        "one; ask them where it is, or go without. The command runs as the " +
        "user, in zsh, with no terminal and no input. That Mac has its own " +
        "files: a path here is not the same file there. The user chooses " +
        "which machines this session may use; check_machines lists them.",
      parameters: {
        machine: { type: "string", description: "The machine's name" },
        command: { type: "string", description: "The command, for zsh -lc" },
        cwd: {
          type: "string",
          description:
            "The directory on that machine to run in. Left out, its home " +
            "directory",
          optional: true,
        },
        timeout_seconds: {
          type: "number",
          description:
            `Stops the command after this long. Left out, ${DEFAULT_LIMIT_SECONDS}; ` +
            `at most ${MAX_LIMIT_SECONDS}`,
          optional: true,
        },
      },
      async run(args) {
        const machine = String(args.machine);
        if (!allowed().includes(machine)) {
          return refused(
            `The user has not let this session use ${machine}. Only they ` +
              "can, in helm: the session's ⋯ menu, under “Machines it may " +
              "use”. Ask them only if they sent you to work there; if you " +
              "are looking for something you could not find here, ask them " +
              "where it is instead.",
          );
        }
        const command = String(args.command);
        const held = deferred?.(command);
        if (held) return refused(held);
        const seconds = Math.min(
          Math.max(Number(args.timeout_seconds ?? DEFAULT_LIMIT_SECONDS), 1),
          MAX_LIMIT_SECONDS,
        );
        let outcome;
        try {
          outcome = await machines.run(machine, {
            id: newId(),
            sessionId,
            command,
            ...(args.cwd ? { cwd: String(args.cwd) } : {}),
            timeoutMs: seconds * 1000,
          });
        } catch (error) {
          return refused(
            `Nothing was run. ${
              error instanceof Error ? error.message : String(error)
            }`,
          );
        }
        switch (outcome.state) {
          case "done":
            return {
              text: describeResult(outcome.result),
              ...(outcome.result.exitCode === 0 ? {} : { isError: true }),
            };
          case "lost":
            return refused(
              `helm lost contact with ${machine} while this ran. It may ` +
                "still be running, or done. Do not repeat it: check_machines " +
                "gives its result once the machine is back.",
            );
          case "unknown":
            return refused(
              `${machine} lost track of this command: the link there ` +
                "restarted, or the command never arrived. How far it got is " +
                "unknown. Check before repeating it.",
            );
        }
      },
    },
    {
      name: "check_machines",
      description:
        "Lists the user's other Macs that are linked to helm, with the " +
        "user's note on each, whether this session may use each and whether " +
        "it is connected, and reports commands this session ran there whose " +
        "results it has not had: after a lost connection, or a restart of " +
        "helm. A result is reported once. Being linked does not mean a Mac " +
        "has what you are looking for: use one only where the user sent you.",
      parameters: {},
      run() {
        const mine = allowed();
        const lines = machines.list().map(({ name, connected, host, note }) =>
          `- ${name}${host ? ` (${host})` : ""}${
            note ? ` [the user's note: ${note}]` : ""
          }: ${connected ? "connected" : "not connected"}, ${
            mine.includes(name)
              ? "this session may use it"
              : "the user has not let this session use it"
          }`
        );
        const reports = machines.collect(sessionId, mine).map(describeReport);
        return Promise.resolve({
          text: [
            lines.length > 0 ? lines.join("\n") : "No machine is linked.",
            ...reports,
          ].join("\n\n"),
        });
      },
    },
  ];
}

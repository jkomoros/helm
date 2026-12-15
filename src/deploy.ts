/**
 * How helm gets onto new code by itself. The orchestrator session lands
 * commits in the checkout helm serves and ends its turn; this notices that the
 * checkout has moved, proves the new code starts, and restarts helm onto it at
 * a moment when no session is mid-turn.
 *
 * The orchestrator cannot do the restart: it is a child of the process that
 * has to go away.
 */

import { join } from "node:path";
import { configPath } from "./config.ts";
import type { Command, HostApi, SessionRecord } from "./host/types.ts";

/** The label `scripts/launchd.sh` installs helm under. */
const LAUNCHD_LABEL = "dev.helm.server";
const BOOT_TIMEOUT_MS = 60_000;
const OUTPUT_KEPT = 4000;

/** Whether exiting means being started again, rather than staying down. */
export function isSupervised(): boolean {
  return Deno.env.get("XPC_SERVICE_NAME") === LAUNCHD_LABEL;
}

export interface DeployerOptions {
  host: Pick<HostApi, "listSessions" | "subscribe"> & {
    execute(command: Command): Promise<unknown>;
    /** Puts a line of helm's own in a session's transcript. */
    note(sessionId: string, text: string): void;
  };
  /** The commit this process was started from; null outside a repository. */
  running: string | null;
  supervised: boolean;
  /** The commit the checkout is at now. */
  head: () => string | null;
  /** Tries the checkout's code. Resolves with what went wrong, or null. */
  preflight: () => Promise<string | null>;
  restart: () => void;
}

export class Deployer {
  #options: DeployerOptions;
  #unsubscribe: () => void;
  #busy = false;
  /** Something changed while the last look was still going on. */
  #again = false;
  /** The commit that passed its preflight and waits for a quiet moment. */
  #ready: string | null = null;
  /** The last commit that needs nothing more: refused, or only announced. */
  #settled: string | null = null;
  #stopped = false;

  constructor(options: DeployerOptions) {
    this.#options = options;
    this.#unsubscribe = options.host.subscribe((notification) => {
      if (notification.type !== "session") return;
      // The orchestrator ending a turn is what asks for a deploy. Once one is
      // ready, any session going quiet may be what it was waiting for.
      if (notification.session.role === "orchestrator" || this.#ready) {
        this.#consider();
      }
    });
  }

  stop(): void {
    this.#stopped = true;
    this.#unsubscribe();
  }

  #orchestrator(): SessionRecord | undefined {
    return this.#options.host.listSessions().find((session) =>
      session.role === "orchestrator" && !session.archived
    );
  }

  #working(): SessionRecord[] {
    return this.#options.host.listSessions().filter((session) =>
      session.status === "working" || session.status === "waiting"
    );
  }

  #consider(): void {
    if (this.#stopped) return;
    if (this.#busy) {
      this.#again = true;
      return;
    }
    this.#busy = true;
    this.#again = false;
    this.#run().catch((error) =>
      console.error("helm: considering a deploy failed", error)
    ).finally(() => {
      this.#busy = false;
      if (this.#again) this.#consider();
    });
  }

  async #run(): Promise<void> {
    const { host, running, supervised, head, preflight, restart } =
      this.#options;
    while (!this.#stopped) {
      const orchestrator = this.#orchestrator();
      // Mid-turn, it may have more to land.
      if (!orchestrator || orchestrator.status !== "idle") return;
      const commit = head();
      if (!commit || !running || commit === running) {
        this.#ready = null;
        return;
      }
      if (commit === this.#settled) return;
      const name = commit.slice(0, 7);

      if (commit !== this.#ready) {
        this.#ready = null;
        host.note(orchestrator.id, `Checking ${name} before deploying it`);
        const problem = await preflight();
        if (this.#stopped) return;
        // It moved while being tried, so what was tried is not what would
        // start.
        if (head() !== commit) continue;
        if (problem !== null) {
          this.#settled = commit;
          host.note(orchestrator.id, `${name} failed its checks; not deployed`);
          await host.execute({
            id: crypto.randomUUID(),
            kind: "prompt",
            issuedBy: "helm",
            sessionId: orchestrator.id,
            text: `helm did not deploy ${name}: it failed the checks before ` +
              `a restart. The previous version is still running.\n\n` +
              `\`\`\`\n${problem}\n\`\`\``,
          });
          return;
        }
        if (!supervised) {
          this.#settled = commit;
          host.note(
            orchestrator.id,
            `${name} passed its checks. Nothing would start helm again if it ` +
              "exited, so restart it by hand to deploy.",
          );
          return;
        }
        this.#ready = commit;
        const others = this.#working().filter((session) =>
          session.id !== orchestrator.id
        );
        if (others.length > 0) {
          host.note(
            orchestrator.id,
            `${name} is ready; restarting when these finish: ${
              others.map((session) => session.title).join(", ")
            }`,
          );
        }
      }

      // Nothing is awaited between this look and the restart.
      if (this.#working().length > 0) return;
      host.note(orchestrator.id, `Restarting onto ${name}`);
      this.stop();
      restart();
    }
  }
}

function tail(output: string): string {
  const trimmed = output.trim();
  return trimmed.length > OUTPUT_KEPT
    ? `…${trimmed.slice(-OUTPUT_KEPT)}`
    : trimmed;
}

/**
 * Tries the code in `projectDir` as it stands: its own check and tests, then a
 * real start on a spare port against a copy of the live database, so that a
 * change which cannot start, or cannot open the existing data, is found while
 * the old code is still up to say so.
 */
export async function preflightCheckout(options: {
  projectDir: string;
  copyDatabase: (path: string) => Promise<void>;
}): Promise<string | null> {
  const { projectDir, copyDatabase } = options;
  // Without this, a helm started here would take itself for the launchd one.
  const env = { XPC_SERVICE_NAME: "0", NO_COLOR: "1" };
  const decoder = new TextDecoder();
  for (const task of ["check", "test"]) {
    const { success, stdout, stderr } = await new Deno.Command(
      Deno.execPath(),
      {
        args: ["task", task],
        cwd: projectDir,
        env,
        stdout: "piped",
        stderr: "piped",
      },
    ).output();
    if (!success) {
      return tail(
        `deno task ${task} failed\n${decoder.decode(stdout)}\n${
          decoder.decode(stderr)
        }`,
      );
    }
  }

  // Readable by this user only, and outside the data directory, where a
  // backup would pick the copy up and push it.
  const scratch = await Deno.makeTempDir({ prefix: "helm-preflight-" });
  try {
    await copyDatabase(join(scratch, "helm.db"));
    let raw: Record<string, unknown> = {};
    try {
      raw = JSON.parse(await Deno.readTextFile(configPath(projectDir)));
    } catch (error) {
      if (!(error instanceof Deno.errors.NotFound)) throw error;
    }
    // The trial must not act on the world: it has the owner's real settings,
    // and would push its scratch directory over the real backup.
    delete raw.backupRemote;
    const config = join(scratch, "helm.config.json");
    await Deno.writeTextFile(
      config,
      JSON.stringify({ ...raw, port: 0, dataDir: scratch }),
    );
    return await tryStart(projectDir, { ...env, HELM_CONFIG: config });
  } catch (error) {
    return `The trial start could not be set up: ${error}`;
  } finally {
    await Deno.remove(scratch, { recursive: true }).catch((error) =>
      console.error("helm: removing a preflight directory failed", error)
    );
  }
}

async function tryStart(
  projectDir: string,
  env: Record<string, string>,
): Promise<string | null> {
  // The same command launchd runs.
  const child = new Deno.Command(Deno.execPath(), {
    args: ["task", "start"],
    cwd: projectDir,
    env,
    stdin: "null",
    stdout: "piped",
    stderr: "piped",
  }).spawn();
  let output = "";
  let announce = (_port: number) => {};
  const listening = new Promise<number>((resolve) => (announce = resolve));
  const read = async (stream: ReadableStream<Uint8Array>) => {
    const decoder = new TextDecoder();
    for await (const chunk of stream) {
      output += decoder.decode(chunk, { stream: true });
      // The line `serve()` prints once it is listening.
      const port = /on http:\/\/127\.0\.0\.1:(\d+)\s/.exec(output)?.[1];
      if (port) announce(Number(port));
    }
  };
  const reading = Promise.all([read(child.stdout), read(child.stderr)]);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), BOOT_TIMEOUT_MS);
  });
  let exited = false;
  const status = child.status.then(() => {
    exited = true;
    return null;
  });
  try {
    const port = await Promise.race([listening, status, timeout]);
    if (port === null) {
      return tail(
        `The new code ${
          exited ? "exited" : "did not start listening"
        } in a trial start.\n${output}`,
      );
    }
    for (const path of ["/", "/assets/app.js", "/assets/app.css"]) {
      const response = await fetch(`http://127.0.0.1:${port}${path}`, {
        signal: AbortSignal.timeout(10_000),
      });
      const body = await response.text();
      if (!response.ok || !body) {
        return `In a trial start, ${path} answered ${response.status}.`;
      }
    }
    return null;
  } catch (error) {
    return tail(`The trial start did not answer: ${error}\n${output}`);
  } finally {
    clearTimeout(timer);
    if (!exited) child.kill("SIGTERM");
    const killer = setTimeout(() => {
      if (!exited) child.kill("SIGKILL");
    }, 10_000);
    await status;
    clearTimeout(killer);
    await reading.catch(() => {});
  }
}

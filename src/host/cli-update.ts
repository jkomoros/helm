/**
 * A vendor CLI too old for what a session asked of it (docs/cli-update.md):
 * recognised from the error a turn ended on, the binary on disk looked at
 * for its version, and the vendor's own update command run on the user's
 * tap. The recognising and the reading of versions are pure, so they are
 * tested apart from the host; the looking and running are behind `CliPort`,
 * which the host is given, so a test never runs a real binary.
 */

import { dirname } from "node:path";
import { PROVIDERS } from "./providers.ts";
import type { ProviderId } from "./types.ts";

/** A turn's error that says the CLI is too old. */
export interface OutdatedCli {
  /** The version the failing process runs, if the error said it. */
  running: string | null;
  /** The version the error said is needed, if it said one. */
  required: string | null;
  /** The error, in a line. */
  text: string;
}

const VERSION = String.raw`v?(\d+\.\d+(?:\.\d+)?(?:[-+][\w.]+)?)`;

/**
 * Words that say the CLI itself is too old, matched loosely, since each
 * vendor words it its own way and changes it: Claude Code's "does not
 * support this model; version 2.1.280 or newer is required. Run 'claude
 * update'", Codex's "requires a newer version of Codex. Please upgrade",
 * and the like. Only a turn's error is read, never an agent's own words.
 */
const OUTDATED_WORDS = new RegExp(
  [
    String
      .raw`version\s+${VERSION}\s+or\s+(?:newer|later|higher|above)\s+is\s+required`,
    String
      .raw`(?:requires?|needs?)\s+(?:a\s+)?(?:newer|later|more\s+recent|updated)\s+version`,
    String
      .raw`(?:cli|client|app|version|binary)(?:\s+v?\d[\w.+-]*)?\s+is\s+(?:too\s+old|out\s+of\s+date|outdated|no\s+longer\s+supported|unsupported|deprecated)`,
    String.raw`(?:too\s+old|out\s+of\s+date|outdated)\s+(?:cli|client|version)`,
    String
      .raw`(?:run|try)\s+['"\x60]?(?:claude|codex|agy|gemini)\s+(?:update|upgrade)`,
    String
      .raw`please\s+(?:update|upgrade)\s+(?:to\s+the\s+latest|your\s+(?:cli|client|app)|(?:claude|codex|antigravity|agy|gemini))`,
    String.raw`upgrade\s+to\s+the\s+latest\s+(?:version|app|cli|client)`,
  ].join("|"),
  "i",
);

/** Whether an error says the CLI is too old, and which versions. */
export function parseOutdatedCli(text: string): OutdatedCli | null {
  if (!OUTDATED_WORDS.test(text)) return null;
  const required = new RegExp(
    String
      .raw`${VERSION}\s+or\s+(?:newer|later|higher|above)|(?:requires?|needs?|minimum(?:\s+version)?(?:\s+is)?)\s+(?:version\s+)?${VERSION}`,
    "i",
  ).exec(text);
  const needed = required?.[1] ?? required?.[2] ?? null;
  // The running version follows the agent's name or "version", and is not
  // the one needed: never a model's number ("gpt-5.5").
  const running = new RegExp(
    String
      .raw`(?:claude\s+code|codex(?:-cli)?|antigravity|agy|gemini(?:\s+cli)?|cli|client|version)\s+${VERSION}(?![\w.+-])(?!\s+or\s+(?:newer|later|higher|above))`,
    "i",
  ).exec(text)?.[1] ?? null;
  return {
    running,
    required: needed,
    text: text.replace(/\s+/g, " ").trim().slice(0, 300),
  };
}

/** The first version a `--version` prints: "2.1.207 (Claude Code)". */
export function parseVersion(text: string): string | null {
  return new RegExp(VERSION).exec(text)?.[1] ?? null;
}

/** The binary helm starts for a provider, as last looked at. */
export interface CliBinary {
  /** As configured. */
  executable: string;
  /** What it resolves to, through any link; null if it is not there. */
  resolved: string | null;
  /** What it says its version is; null if it would not say. */
  version: string | null;
  /**
   * What changes when the binary does: its version, where it resolves to,
   * and when that file was written. A process started before it changed
   * runs the old one.
   */
  identity: string;
}

/** What an update command did. */
export interface CliUpdateResult {
  ok: boolean;
  /** Its output, the tail of it. */
  output: string;
}

/** How the host looks at a provider's binary and updates it. */
export interface CliPort {
  /** The binary a provider's sessions start now; null for none. */
  probe(provider: ProviderId): Promise<CliBinary | null>;
  /**
   * Runs the vendor's own update command; null when the provider has none
   * helm knows of, or no binary.
   */
  update(provider: ProviderId): Promise<CliUpdateResult | null>;
}

/** The vendor's own update command for a provider, as words; null if none. */
export function updateCommand(
  provider: ProviderId,
  executable: string | null,
): string | null {
  const args = PROVIDERS[provider]?.update;
  if (!args || !executable) return null;
  return [executable.split("/").at(-1), ...args].join(" ");
}

const PROBE_TIMEOUT_MS = 15_000;
const UPDATE_TIMEOUT_MS = 5 * 60_000;

async function run(
  executable: string,
  args: string[],
  timeoutMs: number,
): Promise<{ ok: boolean; output: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const env = Deno.env.toObject();
    // A binary that lives beside its runtime (npm's node) finds it.
    env.PATH = [dirname(executable), env.PATH].filter(Boolean).join(":");
    const { success, stdout, stderr } = await new Deno.Command(executable, {
      args,
      env,
      stdin: "null",
      stdout: "piped",
      stderr: "piped",
      signal: controller.signal,
    }).output();
    const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
    return {
      ok: success,
      output: `${decode(stdout)}\n${decode(stderr)}`.trim().slice(-2000),
    };
  } catch (error) {
    return {
      ok: false,
      output: controller.signal.aborted
        ? `timed out after ${Math.round(timeoutMs / 1000)}s`
        : error instanceof Error
        ? error.message
        : String(error),
    };
  } finally {
    clearTimeout(timer);
  }
}

/** Looks at a binary: where it resolves to, when written, its version. */
export async function probeBinary(executable: string): Promise<CliBinary> {
  const resolved = await Deno.realPath(executable).catch(() => null);
  const written = resolved
    ? (await Deno.stat(resolved).catch(() => null))?.mtime?.getTime() ?? 0
    : 0;
  const said = resolved
    ? await run(executable, ["--version"], PROBE_TIMEOUT_MS)
    : null;
  const version = said?.ok ? parseVersion(said.output) : null;
  return {
    executable,
    resolved,
    version,
    identity: `${version ?? "?"}|${resolved ?? executable}|${written}`,
  };
}

/** Negative, zero or positive, as `a` is older than, as old as or newer. */
export function compareVersions(a: string, b: string): number {
  const parts = (version: string) =>
    version.split(/[-+]/)[0].split(".").map((part) => Number(part) || 0);
  const left = parts(a);
  const right = parts(b);
  for (let index = 0; index < Math.max(left.length, right.length); index++) {
    const diff = (left[index] ?? 0) - (right[index] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

/**
 * Of the copies of a CLI installed, the newest by `--version`; the first
 * found among equals or where none says; null when none is there. A Mac can
 * hold several (the native installer's, Homebrew's, an npm global), and
 * `claude update` in a shell updates the one that shell finds: taking the
 * first that exists could leave helm on a stale copy for good.
 */
export async function newestBinary(
  candidates: string[],
  probe: (path: string) => Promise<CliBinary> = probeBinary,
): Promise<string | null> {
  const seen = new Set<string>();
  let best: CliBinary | null = null;
  for (const path of candidates) {
    const resolved = await Deno.realPath(path).catch(() => null);
    if (!resolved || seen.has(resolved)) continue;
    seen.add(resolved);
    const binary = await probe(path);
    if (
      !best ||
      (binary.version &&
        (!best.version || compareVersions(binary.version, best.version) > 0))
    ) best = binary;
  }
  return best?.executable ?? null;
}

/** The real port: the configured binaries, run for real. */
export function cliPort(
  executables: Partial<Record<ProviderId, string | null>>,
): CliPort {
  return {
    probe: async (provider) => {
      const executable = executables[provider];
      return executable ? await probeBinary(executable) : null;
    },
    update: async (provider) => {
      const executable = executables[provider];
      const args = PROVIDERS[provider]?.update;
      if (!executable || !args) return null;
      return await run(executable, args, UPDATE_TIMEOUT_MS);
    },
  };
}

/** The prompt that resumes a session a too-old CLI stopped. */
export function outdatedResumePrompt(
  provider: string,
  version: string | null,
  byUser: boolean,
): string {
  const agent = PROVIDERS[provider as ProviderId]?.agent ?? provider;
  if (byUser) {
    return `Resumed by the user: your last turn failed because ${agent} ` +
      "was too old for it, and helm has started it afresh from the binary " +
      "on disk, which may still be too old. Carry on where you stopped.";
  }
  return `Your last turn failed because ${agent} was too old for it. It ` +
    `has been updated${version ? ` to ${version}` : ""}, and helm has ` +
    "started it afresh. Carry on where you stopped.";
}

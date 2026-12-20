/**
 * A change to helm.config.json an agent proposed (`propose_config_change`)
 * and the user applied with one tap.
 *
 * Why it exists: agents must never edit the config themselves, so they used
 * to hand the user a script to run. Those scripts saved their backup beside
 * the config, inside helm's checkout, where every page then showed "Checkout
 * has stray changes", and the user had to copy commands into a terminal.
 * Here the agent proposes edits, helm shows them as a diff, and only the
 * user's Apply writes: the backup goes to helm's data directory, the write is
 * atomic, and nothing lands in the checkout but the config itself.
 */

import { existsSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { resolveConfig } from "../config.ts";
import type {
  ConfigAsk,
  ConfigDiffRow,
  ConfigEdit,
} from "../shared/config-change.ts";

export type { ConfigAsk, ConfigDiffRow, ConfigEdit };

/** What helm needs to read, check and write its config. */
export interface ConfigFiles {
  /** helm.config.json (or `HELM_CONFIG`). */
  file: string;
  /** Where backups go, in helm's data directory. Never the checkout. */
  backupDir: string;
  /** What a relative path in the config is resolved against. */
  baseDir: string;
}

/** Backups kept; the oldest beyond this are removed. */
export const CONFIG_BACKUPS_KEPT = 20;
const MAX_EDITS = 40;
const MAX_SHOWN = 400;

/**
 * Keys that loosen what agents may do or who can reach helm, each with the
 * warning the card shows. By the first segment of the path.
 */
const LOOSENING: Record<string, string> = {
  allowBypassPermissions:
    "allowBypassPermissions lets sessions run with no permission checks.",
  defaultMode: "defaultMode sets how freely a new session may act unasked.",
  defaultSandbox:
    "defaultSandbox decides whether new sessions start sandboxed.",
  allowedLogins: "allowedLogins decides who may use helm from another device.",
  allowedOrigins:
    "allowedOrigins decides which browser origins may call helm's API.",
  port: "port changes where helm listens.",
  dataDir: "dataDir moves helm's database and its local key.",
  browser: "browser gives sessions helm's own web browser.",
  bus: "bus sets the limits on what agents may do without you.",
};

export class ConfigChangeError extends Error {}

/** A path's segments: keys as strings, array indexes as numbers. */
export function parsePath(path: string): (string | number)[] {
  const segments: (string | number)[] = [];
  let i = 0;
  const fail = (why: string): never => {
    throw new ConfigChangeError(`path ${JSON.stringify(path)}: ${why}`);
  };
  while (i < path.length) {
    if (path[i] === "[") {
      const close = path[i + 1] === '"'
        ? findQuoteEnd(path, i + 1) + 1
        : path.indexOf("]", i);
      if (close <= i || path[close] !== "]") fail("an unclosed [");
      const inner = path.slice(i + 1, close);
      if (/^\d+$/.test(inner)) segments.push(Number(inner));
      else if (inner.startsWith('"')) {
        try {
          segments.push(JSON.parse(inner));
        } catch {
          fail("a bad quoted key");
        }
      } else fail("brackets hold an index or a quoted key");
      i = close + 1;
      if (path[i] === ".") i++;
      continue;
    }
    let end = i;
    while (end < path.length && path[end] !== "." && path[end] !== "[") end++;
    const key = path.slice(i, end);
    if (!key) fail("an empty key");
    segments.push(key);
    i = path[end] === "." ? end + 1 : end;
    if (path[end] === "." && i === path.length) fail("an empty key");
  }
  if (segments.length === 0) fail("it is empty");
  // Not keys of the config, but ways into every object's prototype.
  if (
    segments.some((s) =>
      s === "__proto__" || s === "constructor" || s === "prototype"
    )
  ) {
    fail("__proto__, constructor and prototype are not config keys");
  }
  return segments;
}

function findQuoteEnd(path: string, open: number): number {
  for (let i = open + 1; i < path.length; i++) {
    if (path[i] === "\\") i++;
    else if (path[i] === '"') return i;
  }
  return -1;
}

type Json = Record<string, unknown> | unknown[];

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The value at `segments`, or undefined. */
function get(root: unknown, segments: (string | number)[]): unknown {
  let at: unknown = root;
  for (const segment of segments) {
    if (Array.isArray(at) && typeof segment === "number") at = at[segment];
    else if (isObject(at) && typeof segment === "string") {
      at = Object.hasOwn(at, segment) ? at[segment] : undefined;
    } else return undefined;
  }
  return at;
}

/** `raw` with the edits applied, in order. `raw` itself is not changed. */
export function applyEdits(
  raw: Record<string, unknown>,
  edits: readonly ConfigEdit[],
): Record<string, unknown> {
  const out = structuredClone(raw);
  for (const edit of edits) {
    const segments = parsePath(edit.path);
    let at: Json = out;
    for (let i = 0; i < segments.length - 1; i++) {
      const segment = segments[i];
      let next = Array.isArray(at) && typeof segment === "number"
        ? at[segment]
        : isObject(at) && typeof segment === "string"
        ? at[segment]
        : fail(edit.path, segments.slice(0, i).join("."));
      if (next === undefined) {
        if (edit.remove) break;
        next = typeof segments[i + 1] === "number" ? [] : {};
        set(at, segment, next, edit.path);
      }
      if (typeof next !== "object" || next === null) {
        fail(edit.path, segments.slice(0, i + 1).join("."));
      }
      at = next as Json;
    }
    const last = segments[segments.length - 1];
    if (edit.remove) {
      if (Array.isArray(at) && typeof last === "number") {
        if (last < at.length) at.splice(last, 1);
      } else if (isObject(at) && typeof last === "string") delete at[last];
      continue;
    }
    if (edit.value === undefined) {
      throw new ConfigChangeError(
        `edit of ${edit.path} has no value; give one, or remove: true.`,
      );
    }
    set(at, last, structuredClone(edit.value), edit.path);
  }
  return out;
}

function set(at: Json, key: string | number, value: unknown, path: string) {
  if (Array.isArray(at) && typeof key === "number") {
    if (key > at.length) {
      throw new ConfigChangeError(
        `${path}: index ${key} is past the end of the list (${at.length}).`,
      );
    }
    at[key] = value;
  } else if (isObject(at) && typeof key === "string") at[key] = value;
  else {
    throw new ConfigChangeError(
      `${path}: ${
        typeof key === "number"
          ? "an index into an object"
          : "a key into a list"
      }.`,
    );
  }
}

function fail(path: string, at: string): never {
  throw new ConfigChangeError(
    `${path}: ${at || "the config"} is not an object or list to go into.`,
  );
}

function shown(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  const text = JSON.stringify(value);
  return text.length > MAX_SHOWN ? `${text.slice(0, MAX_SHOWN - 1)}…` : text;
}

/** The changed keys, before and after, one row per distinct edited path. */
export function diffEdits(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
  edits: readonly ConfigEdit[],
): ConfigDiffRow[] {
  const rows: ConfigDiffRow[] = [];
  const seen = new Set<string>();
  for (const edit of edits) {
    const segments = parsePath(edit.path);
    const key = JSON.stringify(segments);
    if (seen.has(key)) continue;
    seen.add(key);
    const was = shown(get(before, segments));
    const now = shown(get(after, segments));
    if (was === now) continue;
    rows.push({
      path: edit.path,
      ...(was !== undefined ? { before: was } : {}),
      ...(now !== undefined ? { after: now } : {}),
    });
  }
  return rows;
}

/**
 * Sections of the config whose values helm runs as shell commands, as the
 * user and outside any sandbox (ref readers, deploy targets, the indicator,
 * remote CPU watches, red CI checks, lifecycle checks).
 */
const RUNS_COMMANDS = new Set([
  "selfPark",
  "indicator",
  "cpuWatch",
  "redCi",
  "lifecycle",
  "lifecycleWatch",
  "quiet",
]);

/** A warning line for each loosening key the edits touch. */
export function warningsFor(edits: readonly ConfigEdit[]): string[] {
  const out = new Set<string>();
  for (const edit of edits) {
    const segments = parsePath(edit.path);
    const first = segments[0];
    if (typeof first === "string" && Object.hasOwn(LOOSENING, first)) {
      out.add(LOOSENING[first]);
    }
    if (
      typeof first === "string" && RUNS_COMMANDS.has(first) &&
      edit.remove !== true
    ) {
      out.add(
        `${first} holds commands helm runs as you, outside any sandbox: ` +
          "read every one before you apply.",
      );
    }
  }
  return [...out];
}

/** The edits an agent gave, checked for shape. */
export function readEdits(value: unknown): ConfigEdit[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new ConfigChangeError(
      "edits must be a non-empty list of {path, value} or {path, remove: true}.",
    );
  }
  if (value.length > MAX_EDITS) {
    throw new ConfigChangeError(`at most ${MAX_EDITS} edits at once.`);
  }
  return value.map((edit, i) => {
    if (!isObject(edit) || typeof edit.path !== "string") {
      throw new ConfigChangeError(`edit ${i + 1} has no path.`);
    }
    parsePath(edit.path);
    if (edit.remove === true) return { path: edit.path, remove: true };
    if (!Object.hasOwn(edit, "value") || edit.value === undefined) {
      throw new ConfigChangeError(
        `edit ${i + 1} (${edit.path}) has no value; give one, or remove: true.`,
      );
    }
    return { path: edit.path, value: edit.value };
  });
}

/** The config on disk, as JSON; an absent file is an empty one. */
export function readRaw(file: string): Record<string, unknown> {
  if (!existsSync(file)) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(Deno.readTextFileSync(file));
  } catch (error) {
    throw new ConfigChangeError(
      `${basename(file)} does not parse as JSON now: ${
        error instanceof Error ? error.message : error
      }`,
    );
  }
  if (!isObject(parsed)) {
    throw new ConfigChangeError(`${basename(file)} must hold a JSON object.`);
  }
  return parsed;
}

/** Why helm would not start on `raw`, or null when it would. */
export function configProblem(
  raw: Record<string, unknown>,
  baseDir: string,
): string | null {
  try {
    resolveConfig(raw, baseDir);
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

/**
 * The card for `edits` against the config on disk now. Throws when the edits
 * are malformed, change nothing, or leave a config helm would not start on.
 */
export function previewChange(
  files: ConfigFiles,
  edits: readonly ConfigEdit[],
): ConfigAsk {
  const before = readRaw(files.file);
  const after = applyEdits(before, edits);
  const diff = diffEdits(before, after, edits);
  if (diff.length === 0) {
    throw new ConfigChangeError("those edits change nothing in the config.");
  }
  const problem = configProblem(after, files.baseDir);
  if (problem !== null) {
    throw new ConfigChangeError(`helm would not start on it: ${problem}`);
  }
  return {
    id: crypto.randomUUID(),
    edits: [...edits],
    diff,
    warnings: warningsFor(edits),
  };
}

/**
 * The user's Apply: the edits again, on the config as it is now, checked;
 * the file as it was copied into `backupDir`, the newest
 * `CONFIG_BACKUPS_KEPT` kept; then the new file written beside the old and
 * renamed over it, so a reader never sees half of it. Returns the backup's
 * path, or null when there was no file to back up.
 */
export function applyChange(
  files: ConfigFiles,
  edits: readonly ConfigEdit[],
  now: Date = new Date(),
  /** The diff the user saw: refused if the file has moved since. */
  shown?: readonly ConfigDiffRow[],
): { backup: string | null; diff: ConfigDiffRow[] } {
  const before = readRaw(files.file);
  const after = applyEdits(before, edits);
  const diff = diffEdits(before, after, edits);
  if (shown && JSON.stringify(diff) !== JSON.stringify(shown)) {
    throw new ConfigChangeError(
      "helm.config.json changed since this was proposed, so it would not " +
        "do what the card shows. Ask the agent to propose it again.",
    );
  }
  const problem = configProblem(after, files.baseDir);
  if (problem !== null) {
    throw new ConfigChangeError(`helm would not start on it: ${problem}`);
  }
  let backup: string | null = null;
  let mode: number | undefined;
  if (existsSync(files.file)) {
    Deno.mkdirSync(files.backupDir, { recursive: true });
    const stamp = now.toISOString().replace(/[:.]/g, "-");
    backup = join(files.backupDir, `${basename(files.file)}.${stamp}`);
    Deno.copyFileSync(files.file, backup);
    mode = Deno.statSync(files.file).mode ?? undefined;
    pruneBackups(files.backupDir, basename(files.file));
  }
  const temp = join(
    dirname(files.file),
    `.${basename(files.file)}.${crypto.randomUUID().slice(0, 8)}.tmp`,
  );
  try {
    Deno.writeTextFileSync(temp, `${JSON.stringify(after, null, 2)}\n`, {
      ...(mode !== undefined ? { mode: mode & 0o777 } : {}),
    });
    Deno.renameSync(temp, files.file);
  } catch (error) {
    try {
      Deno.removeSync(temp);
    } catch { /* never written */ }
    throw error;
  }
  return { backup, diff };
}

/** Removes the oldest backups of `name` beyond `CONFIG_BACKUPS_KEPT`. */
function pruneBackups(dir: string, name: string): void {
  const prefix = `${name}.`;
  const backups = [...Deno.readDirSync(dir)]
    .filter((entry) => entry.isFile && entry.name.startsWith(prefix))
    .map((entry) => entry.name)
    // ISO stamps sort by time.
    .sort();
  for (const old of backups.slice(0, -CONFIG_BACKUPS_KEPT)) {
    Deno.removeSync(join(dir, old));
  }
}

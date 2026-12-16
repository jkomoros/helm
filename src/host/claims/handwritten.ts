/**
 * The hand-written instruction files (CLAUDE.md, AGENTS.md and their kin)
 * that a session's provider loads for its directory, read so that the
 * generated instructions do not say again what they already say. helm only
 * reads them; it never writes to one.
 *
 * Which files: only those the provider surely loads at start for its
 * directory. Claude Code reads CLAUDE.md files from the working directory
 * up. Codex reads one file per directory, `AGENTS.override.md` or else
 * `AGENTS.md`, from the repository's top down to the working directory, and
 * at most `project_doc_max_bytes` of them all together (32 KiB by default;
 * both seen in the strings of codex-cli 0.163.0). Antigravity's binary names
 * `GEMINI.md` and `AGENTS.md` as rule files without saying where it looks,
 * so only those in the working directory are read. A file in a subdirectory
 * below the working directory is loaded only once the agent works there, so
 * it does not count: dropping a line for it would lose the line everywhere
 * else in the repository.
 *
 * What is skipped: anything inside a provider's login directory, such as the
 * user's global `~/.claude/CLAUDE.md` or a `project_doc_max_bytes` set in
 * `~/.codex/config.toml`. helm reads nothing in a profile but a session's
 * transcript (CLAUDE.md, rule 1), and does not so much as look at a path
 * inside one. So a line the global file already says is still given.
 * `@path` imports inside a file are not followed.
 *
 * How "already says" is matched, provisionally: in code, never by a model (a
 * model call costs quota, and the claims agents are off by default), and as
 * strictly as is still useful. A line is a duplicate only when one sentence
 * or list item of a file is the same text once case, punctuation, spacing
 * and a trailing claim id are set aside, and no heading or lead-in above it
 * holds a negation or a condition ("## Don't", "When releasing:"). Words in
 * another order, a different number, a negation or a condition on one side
 * only: all are different steers. A miss only repeats a line the agent
 * already has; a wrong drop would lose a steer.
 */

import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";

export interface HandWritten {
  path: string;
  text: string;
}

/** Bigger than any instruction file anyone means; skipped whole. */
const MAX_FILE = 256 * 1024;
/** Codex's `project_doc_max_bytes` when the profile does not set it. */
export const CODEX_MAX_BYTES = 32 * 1024;

function inside(path: string, dir: string): boolean {
  return path === dir || path.startsWith(dir.endsWith(sep) ? dir : dir + sep);
}

function real(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

/**
 * The directories from `cwd` up, nearest first, ending below the root and
 * short of any login directory: nothing inside one is looked at.
 */
function ancestors(cwd: string, fenced: (path: string) => boolean): string[] {
  const dirs: string[] = [];
  for (let dir = resolve(cwd); dirname(dir) !== dir; dir = dirname(dir)) {
    if (fenced(dir)) break;
    dirs.push(dir);
  }
  return dirs;
}

function readFile(path: string, fenced: (path: string) => boolean) {
  // Said lexically first, so that nothing inside a login directory is so
  // much as looked at; then by where a link leads.
  if (fenced(path)) return null;
  try {
    const stat = statSync(path);
    if (!stat.isFile() || stat.size > MAX_FILE) return null;
    const target = real(path);
    if (fenced(target)) return null;
    return { target, bytes: readFileSync(path) };
  } catch {
    // Not there, or not readable: nothing the provider is given either.
    return null;
  }
}

/**
 * The hand-written files a session of `provider` in `cwd` is given, outer
 * first. `profiles` are login directories, never read inside.
 */
export function handWrittenFiles(
  session: { cwd: string; provider: string },
  profiles: string[],
): HandWritten[] {
  const fences = profiles.flatMap((dir) => [resolve(dir), real(dir)]);
  const fenced = (path: string) => fences.some((fence) => inside(path, fence));
  const up = ancestors(session.cwd, fenced);
  const found: HandWritten[] = [];
  const seen = new Set<string>();
  const take = (path: string, limit = Infinity): boolean => {
    const file = readFile(path, fenced);
    if (!file || seen.has(file.target)) return file !== null;
    seen.add(file.target);
    const bytes = file.bytes.subarray(0, Math.max(0, limit));
    found.push({ path, text: new TextDecoder().decode(bytes) });
    return true;
  };
  switch (session.provider) {
    case "claude":
      for (const dir of [...up].reverse()) {
        for (
          const name of ["CLAUDE.md", ".claude/CLAUDE.md", "CLAUDE.local.md"]
        ) {
          take(join(dir, name));
        }
      }
      break;
    case "codex": {
      // From the repository's top, the nearest with `.git`, down.
      const top = up.findIndex((dir) => existsSync(join(dir, ".git")));
      const dirs = top < 0 ? up.slice(0, 1) : up.slice(0, top + 1);
      let budget = CODEX_MAX_BYTES;
      for (const dir of dirs.reverse()) {
        if (budget <= 0) break;
        for (const name of ["AGENTS.override.md", "AGENTS.md"]) {
          const before = found.length;
          if (!take(join(dir, name), budget)) continue;
          const added = found[before];
          if (added) budget -= new TextEncoder().encode(added.text).length;
          break;
        }
      }
      break;
    }
    case "antigravity":
      for (const name of ["GEMINI.md", "AGENTS.md"]) {
        if (up[0]) take(join(up[0], name));
      }
      break;
  }
  return found;
}

// Matching

const NEGATION =
  /\b(not|no|never|none|nothing|nor|without|avoid|cannot|don't|dont|doesn't|isn't|aren't|won't|shouldn't|mustn't|can't)\b|n't\b/;
const CONDITION =
  /\b(if|when|whenever|unless|only|except|before|after|until|while|once|where|wherever)\b/;

/** Text as compared: lowercased, no markup, punctuation or trailing id. */
export function normalize(text: string): string {
  return text.toLowerCase().replace(/[‘’]/g, "'")
    .replace(/\s*\[[\w.-]+\]\s*$/, "")
    .replace(/[^a-z0-9'\s]+/g, " ").replace(/'(?![a-z])|(?<![a-z])'/g, " ")
    .replace(/\s+/g, " ").trim();
}

/** Whether a text holds a negation or a condition. */
function narrows(text: string): boolean {
  const said = normalize(text);
  return NEGATION.test(said) || CONDITION.test(said);
}

/** One sentence or list item of a file, with whether what is above narrows it. */
interface Unit {
  text: string;
  narrowed: boolean;
}

/**
 * A file as sentences and list items, each knowing whether a heading or a
 * lead-in ending in a colon above it holds a negation or a condition.
 */
function units(text: string): Unit[] {
  const out: Unit[] = [];
  const headings: { level: number; narrows: boolean }[] = [];
  let leadIn = false;
  let block: string[] = [];
  let item = false;
  const flush = () => {
    if (block.length === 0) return;
    const whole = block.join(" ");
    const narrowed = headings.some((heading) => heading.narrows) ||
      (item && leadIn);
    out.push({ text: whole, narrowed });
    for (const sentence of whole.split(/(?<=[.!?])\s+/)) {
      if (sentence !== whole) out.push({ text: sentence, narrowed });
    }
    if (!item) leadIn = /:\s*$/.test(whole) && narrows(whole);
    block = [];
  };
  let fence = false;
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (/^(```|~~~)/.test(trimmed)) {
      flush();
      fence = !fence;
      continue;
    }
    if (fence) continue;
    const heading = /^(#{1,6})\s+(.*)$/.exec(trimmed);
    if (heading) {
      flush();
      const level = heading[1].length;
      while (headings.length && headings.at(-1)!.level >= level) headings.pop();
      headings.push({ level, narrows: narrows(heading[2]) });
      leadIn = false;
      continue;
    }
    if (!trimmed) {
      flush();
      item = false;
      continue;
    }
    const bullet = /^(?:[-*+]|\d+[.)])\s+(.*)$/.exec(trimmed);
    if (bullet) {
      flush();
      item = true;
      block.push(bullet[1]);
      continue;
    }
    if (!item && block.length === 0) item = false;
    block.push(trimmed.replace(/^>\s*/, ""));
  }
  flush();
  return out;
}

/** A file's units, worked out once for many lines. */
export interface Prepared {
  path: string;
  units: { said: string; narrowed: boolean }[];
}

export function prepare(files: HandWritten[]): Prepared[] {
  return files.map(({ path, text }) => ({
    path,
    units: units(text).map((unit) => ({
      said: normalize(unit.text),
      narrowed: unit.narrowed,
    })),
  }));
}

/** The file that already says `line`, if one does. */
export function alreadySaid(line: string, files: Prepared[]): string | null {
  const said = normalize(line);
  if (!said) return null;
  for (const file of files) {
    if (file.units.some((unit) => !unit.narrowed && unit.said === said)) {
      return file.path;
    }
  }
  return null;
}

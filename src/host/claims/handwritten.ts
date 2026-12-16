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
 * inside one, under any spelling or case, the working directory and links
 * included. So a line the global file already says is still given.
 * `@path` imports inside a file are not followed.
 *
 * How "already says" is matched, provisionally: in code, never by a model (a
 * model call costs quota, and the claims agents are off by default), and as
 * strictly as is still useful. A line is a duplicate only when one top-level
 * sentence or list item of a file is the same text once case, runs of
 * whitespace, one final period and a trailing claim id are set aside; every
 * other character must match. A nested, struck-through or commented line
 * never counts, nor one after a narrowing line in its section (see
 * `candidates`). A miss only repeats a line the agent already has; a wrong
 * drop would lose a steer.
 */

import { lstatSync, readFileSync, readlinkSync, realpathSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";

export interface HandWritten {
  path: string;
  text: string;
}

/** Bigger than any instruction file anyone means; skipped whole. */
const MAX_FILE = 256 * 1024;
/** Codex's `project_doc_max_bytes` when the profile does not set it. */
export const CODEX_MAX_BYTES = 32 * 1024;
/** The most links followed from one name. */
const MAX_LINKS = 8;

/**
 * Whether `path` is `dir` or inside it, in any case: the Mac's file system
 * takes `~/.Claude` for `~/.claude`.
 */
function inside(path: string, dir: string): boolean {
  const [p, d] = [path.toLowerCase(), dir.toLowerCase()];
  return p === d || p.startsWith(d.endsWith(sep) ? d : d + sep);
}

/**
 * Where a name really leads, worked out one directory at a time: each step,
 * and each link's target, is checked against the fences before it is looked
 * at, so nothing inside a login directory is ever stat'd. Null when it is
 * not there, loops, or leads into one.
 */
function realPath(
  path: string,
  fenced: (path: string) => boolean,
): string | null {
  let rest = resolve(path).split(sep).filter(Boolean);
  let at: string = sep;
  let hops = 0;
  while (rest.length > 0) {
    const next = join(at, rest[0]);
    rest = rest.slice(1);
    if (fenced(next)) return null;
    try {
      if (!lstatSync(next).isSymbolicLink()) {
        at = next;
        continue;
      }
      if (++hops > MAX_LINKS) return null;
      const target = resolve(at, readlinkSync(next));
      if (fenced(target)) return null;
      rest = [...target.split(sep).filter(Boolean), ...rest];
      at = sep;
    } catch {
      return null;
    }
  }
  return fenced(at) ? null : at;
}

/**
 * The directories from the real `cwd` up, nearest first, ending below the
 * root and short of any login directory: nothing inside one is looked at.
 */
function ancestors(cwd: string, fenced: (path: string) => boolean): string[] {
  const start = realPath(cwd, fenced);
  if (start === null) return [];
  const dirs: string[] = [];
  for (let dir = start; dirname(dir) !== dir; dir = dirname(dir)) {
    if (fenced(dir)) return [];
    dirs.push(dir);
  }
  return dirs;
}

function readFile(path: string, fenced: (path: string) => boolean) {
  const target = realPath(path, fenced);
  if (target === null) return null;
  try {
    const stat = lstatSync(target);
    if (!stat.isFile() || stat.size > MAX_FILE) return null;
    return { target, bytes: readFileSync(target) };
  } catch {
    // Not readable: nothing the provider is given either.
    return null;
  }
}

/** Whether something is at a name in a directory, looking only outside fences. */
function exists(path: string, fenced: (path: string) => boolean): boolean {
  if (fenced(path)) return false;
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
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
  const fences = profiles.flatMap((dir) => {
    try {
      return [resolve(dir), realpathSync(dir)];
    } catch {
      return [resolve(dir)];
    }
  });
  const fenced = (path: string) => fences.some((fence) => inside(path, fence));
  const up = ancestors(session.cwd, fenced);
  const found: HandWritten[] = [];
  const seen = new Set<string>();
  const take = (path: string, limit = Infinity): boolean => {
    const file = readFile(path, fenced);
    if (!file || seen.has(file.target)) return file !== null;
    seen.add(file.target);
    const bytes = file.bytes.subarray(0, Math.max(0, limit));
    found.push({ path: file.target, text: new TextDecoder().decode(bytes) });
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
      const top = up.findIndex((dir) => exists(join(dir, ".git"), fenced));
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

/** Words that narrow or reverse what comes after them, in a line as written. */
const NARROWING = new RegExp(
  "\\b(not|no|never|none|nothing|nor|without|avoid\\w*|cannot|don'?t|" +
    "doesn'?t|isn'?t|aren'?t|won'?t|shouldn'?t|mustn'?t|can'?t|stop|" +
    "if|when|whenever|unless|only|except|before|after|until|while|once|" +
    "where|wherever|instead)\\b|n't\\b",
  "i",
);

/**
 * Text as compared: lowercased, runs of whitespace made one space, and one
 * trailing period and a trailing claim id set aside. Nothing else: markup,
 * signs and symbols must be the same on both sides.
 */
export function normalize(text: string): string {
  return text.replace(/[‘’]/g, "'").toLowerCase()
    .replace(/\s+/g, " ").trim()
    .replace(/\s*\[[\w.-]+\]$/, "").replace(/\.$/, "").trim();
}

/**
 * The sentences and list items of a file that may count as saying a line:
 * top-level only, and none that is struck through, in a code block or an
 * HTML comment, or anywhere after a line that could narrow it. Such a line
 * is a heading (`#` or underlined), a bold line, or a line ending in a
 * colon, whose words hold a negation or a condition; it narrows the rest of
 * its section. When unsure, a line does not count.
 */
function candidates(text: string): string[] {
  const lines = text.split(/\r?\n/);
  const out: string[] = [];
  /** Headings open now, and whether each narrows what is under it. */
  const headings: { level: number; narrows: boolean }[] = [];
  let narrowed = false;
  let block: string[] = [];
  let blockOk = true;
  let fence = false;
  let comment = false;
  const flush = () => {
    if (block.length > 0 && blockOk && !narrowed) {
      const whole = block.join(" ");
      out.push(whole);
      for (const sentence of whole.split(/(?<=[.!?])\s+/)) {
        if (sentence !== whole) out.push(sentence);
      }
    }
    block = [];
    blockOk = true;
  };
  const heading = (level: number, words: string) => {
    flush();
    while (headings.length && headings.at(-1)!.level >= level) headings.pop();
    headings.push({ level, narrows: NARROWING.test(words) });
    // A new section: narrowed only by a heading above it that narrows.
    narrowed = headings.some((open) => open.narrows);
  };
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    const trimmed = line.trim();
    if (comment || trimmed.startsWith("<!--")) {
      flush();
      comment = !/-->/.test(
        trimmed.startsWith("<!--") ? trimmed.slice(4) : trimmed,
      );
      continue;
    }
    if (/<!--/.test(trimmed)) {
      // A comment that opens mid-line hides the rest: the line counts not.
      blockOk = false;
      comment = !/<!--[\s\S]*-->/.test(trimmed);
    }
    if (/^(```|~~~)/.test(trimmed)) {
      flush();
      fence = !fence;
      continue;
    }
    if (fence) continue;
    const atx = /^(#{1,6})\s+(.*)$/.exec(trimmed);
    if (atx) {
      heading(atx[1].length, atx[2]);
      continue;
    }
    const under = lines[index + 1]?.trim() ?? "";
    if (
      trimmed && block.length === 0 && /^(=+|-+)$/.test(under) &&
      !/^([-*+]|\d+[.)])\s/.test(trimmed)
    ) {
      heading(under.startsWith("=") ? 1 : 2, trimmed);
      index++;
      continue;
    }
    if (!trimmed) {
      flush();
      continue;
    }
    if (/^([-*_]\s*){3,}$/.test(trimmed)) {
      flush();
      continue;
    }
    const nested = /^\s+([-*+]|\d+[.)])\s/.test(line);
    const bullet = /^([-*+]|\d+[.)])\s+(.*)$/.exec(trimmed);
    const words = bullet ? bullet[2] : trimmed.replace(/^>\s*/, "");
    const bold = /^(\*\*|__).*(\*\*|__)\W*$/.test(words);
    const colon = /:\W*$/.test(words);
    if (nested) {
      // Never counted, and what follows it in its item is not either.
      blockOk = false;
    } else if (bullet) {
      flush();
      block.push(words);
    } else {
      block.push(words);
    }
    if (/~~/.test(words)) blockOk = false;
    if ((bold || colon) && NARROWING.test(words)) {
      blockOk = false;
      flush();
      narrowed = true;
    }
  }
  flush();
  return out;
}

/** A file's candidate texts, worked out once for many lines. */
export interface Prepared {
  path: string;
  said: Set<string>;
}

export function prepare(files: HandWritten[]): Prepared[] {
  return files.map(({ path, text }) => ({
    path,
    said: new Set(candidates(text).map(normalize).filter(Boolean)),
  }));
}

/** The file that already says `line`, if one does. */
export function alreadySaid(line: string, files: Prepared[]): string | null {
  const said = normalize(line);
  if (!said) return null;
  return files.find((file) => file.said.has(said))?.path ?? null;
}

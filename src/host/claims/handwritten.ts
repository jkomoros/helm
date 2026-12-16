/**
 * The hand-written instruction files (CLAUDE.md, AGENTS.md and their kin)
 * that a session's provider loads for its directory, read so that the
 * generated instructions do not say again what they already say. helm only
 * reads them; it never writes to one.
 *
 * Which files: those in the session's directory and the directories above it
 * that its provider reads at start. Claude Code reads CLAUDE.md files from
 * the working directory up; Codex and Antigravity read AGENTS.md from the
 * repository's top down to the working directory. A file in a subdirectory
 * below the working directory is loaded only once the agent works there, so
 * it does not count: dropping a line for it would lose the line everywhere
 * else in the repository.
 *
 * What is skipped: anything inside a provider's login directory, such as the
 * user's global `~/.claude/CLAUDE.md`. helm reads nothing in a profile but a
 * session's transcript (CLAUDE.md, rule 1); reading the global file would
 * need the user's say-so. So a line the global file already says is still
 * given. `@path` imports inside a file are not followed.
 *
 * How "already says" is matched: deterministically, in code, never by a
 * model (a model call costs quota, and the claims agents are off by
 * default). Both texts are reduced to their content words, lowercased and
 * lightly stemmed. A line is a duplicate when its words appear in order in a
 * file, or when one sentence of a file holds at least `COVERAGE` of the
 * line's content words and the same negations. The match is tuned to miss
 * rather than to drop wrongly: a miss only repeats a line the agent already
 * has, while a wrong drop loses a steer.
 */

import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";

export interface HandWritten {
  path: string;
  text: string;
}

/** The files each provider loads, per directory, in the order it does. */
const FILES: Record<string, string[]> = {
  claude: ["CLAUDE.md", ".claude/CLAUDE.md", "CLAUDE.local.md"],
  codex: ["AGENTS.override.md", "AGENTS.md"],
  antigravity: ["GEMINI.md", "AGENTS.md"],
};

/** Bigger than any instruction file anyone means; skipped whole. */
const MAX_FILE = 256 * 1024;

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

/** The directories from `cwd` up, nearest first, ending at the root. */
function ancestors(cwd: string): string[] {
  const dirs: string[] = [];
  for (let dir = resolve(cwd);; dir = dirname(dir)) {
    dirs.push(dir);
    if (dirname(dir) === dir) return dirs;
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
  const names = FILES[session.provider];
  if (!names) return [];
  const up = ancestors(session.cwd);
  // Codex and Antigravity look no higher than the repository's top.
  const top = up.findIndex((dir) => existsSync(join(dir, ".git")));
  const dirs = session.provider === "claude" || top < 0
    ? (session.provider === "claude" ? up.slice(0, -1) : up.slice(0, 1))
    : up.slice(0, top + 1);
  const fenced = profiles.flatMap((dir) => [resolve(dir), real(dir)]);
  const found: HandWritten[] = [];
  const seen = new Set<string>();
  for (const dir of dirs.reverse()) {
    for (const name of names) {
      const path = join(dir, name);
      const target = real(path);
      if (seen.has(target)) continue;
      if (
        fenced.some((fence) => inside(path, fence) || inside(target, fence))
      ) {
        continue;
      }
      try {
        const stat = statSync(path);
        if (!stat.isFile() || stat.size > MAX_FILE) continue;
        seen.add(target);
        found.push({ path, text: readFileSync(path, "utf8") });
      } catch {
        // Not there, or not readable: nothing the provider is given either.
      }
    }
  }
  return found;
}

// Matching

/** A line's share of content words one sentence must hold. */
export const COVERAGE = 0.8;
/** Fewer content words than this, and only the words in order will do. */
const MIN_WORDS = 3;

const STOP = new Set(
  ("a an the and or but if then so to of in on at by for with from into " +
    "as is are be been being was were it its this that these those there " +
    "here you your yours we our i me my he she they them their do does " +
    "did done have has had will would should shall can could may might " +
    "must please always any all each every some when whenever while " +
    "which what who how just also only very more most than up out about " +
    "over before after again once too own same such other").split(" "),
);

const NEGATION = new Set([
  "not",
  "no",
  "never",
  "without",
  "nor",
  "none",
  "nothing",
  "avoid",
  "instead",
]);

function stem(word: string): string {
  for (const suffix of ["ing", "ed", "es", "s"]) {
    if (word.length > suffix.length + 3 && word.endsWith(suffix)) {
      return word.slice(0, -suffix.length);
    }
  }
  return word;
}

/** The content words of a text, in order. */
export function words(text: string): string[] {
  return text.toLowerCase().replace(/[‘’]/g, "'")
    .replace(/n't\b/g, " not").replace(/\bcannot\b/g, "can not")
    .split(/[^a-z0-9]+/).filter((word) => word && !STOP.has(word))
    .map(stem);
}

/**
 * A file as sentences: wrapped lines joined back into their paragraph or
 * list item first, then split where a sentence ends.
 */
function sentences(text: string): string[] {
  const blocks: string[] = [];
  let current: string[] = [];
  const flush = () => {
    if (current.length) blocks.push(current.join(" "));
    current = [];
  };
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || /^```/.test(trimmed)) {
      flush();
      continue;
    }
    if (/^(#{1,6}\s|[-*+]\s|\d+[.)]\s|>)/.test(trimmed)) flush();
    current.push(trimmed);
    if (/^#{1,6}\s/.test(trimmed)) flush();
  }
  flush();
  return blocks.flatMap((block) => block.split(/(?<=[.!?;:])\s+/));
}

function contains(haystack: string[], needle: string[]): boolean {
  outer: for (let at = 0; at + needle.length <= haystack.length; at++) {
    for (let index = 0; index < needle.length; index++) {
      if (haystack[at + index] !== needle[index]) continue outer;
    }
    return true;
  }
  return false;
}

/** A file's words, worked out once for many lines. */
export interface Prepared {
  path: string;
  all: string[];
  sentences: Set<string>[];
}

export function prepare(files: HandWritten[]): Prepared[] {
  return files.map(({ path, text }) => ({
    path,
    all: words(text),
    sentences: sentences(text).map((sentence) => new Set(words(sentence))),
  }));
}

/** The file that already says `line`, if one does. */
export function alreadySaid(line: string, files: Prepared[]): string | null {
  const said = words(line);
  if (said.length === 0) return null;
  const distinct = new Set(said);
  const negations = [...distinct].filter((word) => NEGATION.has(word));
  for (const file of files) {
    if (contains(file.all, said)) return file.path;
    if (distinct.size < MIN_WORDS) continue;
    for (const sentence of file.sentences) {
      const theirs = [...sentence].filter((word) => NEGATION.has(word));
      if (
        theirs.length !== negations.length ||
        negations.some((word) => !sentence.has(word))
      ) continue;
      let held = 0;
      for (const word of distinct) if (sentence.has(word)) held++;
      if (held / distinct.size >= COVERAGE) return file.path;
    }
  }
  return null;
}

/**
 * The user's allow-list for shell commands from Codex and Antigravity
 * sessions: "Always allow…" on a permission card saves a rule, and a later
 * request whose command the rule covers is allowed without asking. Rules
 * are helm's own, kept in its store: nothing is written to a provider's
 * settings, and only the user's click in the page adds one. Claude sessions
 * are untouched: Claude keeps its own permission rules.
 *
 * Matching is conservative. A command is split on `&&`, `||`, `;`, `|`,
 * `&` and new lines, and every part must be a plain `cd <dir>` or begin
 * with a rule's words, whole words only. Anything the matcher cannot read
 * plainly (a substitution, a variable, a subshell, a redirection other than
 * to `/dev/null` or between streams, an escape) is asked about as before.
 *
 * No Node imports: the page suggests a rule with the same code.
 */

import type { ProviderId } from "./types.ts";

export interface AllowRule {
  id: string;
  /** The provider whose sessions it covers. Never Claude. */
  provider: ProviderId;
  /** The words a command must begin with, as the user wrote them. */
  prefix: string;
  /**
   * When set, only a command running in this directory or below it, as
   * its `cd`s or the request's own directory say.
   */
  directory: string | null;
  createdAt: string;
}

/** One part of a command between operators, as the words the shell sees. */
type Words = string[];

/** Redirections that write no file. */
const HARMLESS_REDIRECTS = new Set([
  "2>&1",
  "1>&2",
  ">&2",
  ">/dev/null",
  "1>/dev/null",
  "2>/dev/null",
]);

/**
 * The words of each part of `command`, or null when any of it is more than
 * plain words, quotes and the operators that join commands.
 */
export function commandParts(command: string): Words[] | null {
  const parts: Words[] = [];
  let words: Words = [];
  let word: string | null = null;
  const endWord = () => {
    if (word !== null) words.push(word);
    word = null;
  };
  const endPart = () => {
    endWord();
    if (words.length > 0) parts.push(words);
    words = [];
  };
  for (let at = 0; at < command.length; at++) {
    const char = command[at];
    if (char === "'") {
      const close = command.indexOf("'", at + 1);
      if (close < 0) return null;
      word = (word ?? "") + command.slice(at + 1, close);
      at = close;
    } else if (char === '"') {
      const close = command.indexOf('"', at + 1);
      if (close < 0) return null;
      const inside = command.slice(at + 1, close);
      if (/[$`\\!]/.test(inside)) return null;
      word = (word ?? "") + inside;
      at = close;
    } else if (char === ">") {
      // The whole token, from where its word began: `2>&1`, `>/dev/null`.
      if (word !== null && !/^\d$/.test(word)) return null;
      let end = at;
      while (end < command.length && !/[\s;|]/.test(command[end])) end++;
      if (!HARMLESS_REDIRECTS.has((word ?? "") + command.slice(at, end))) {
        return null;
      }
      word = null;
      at = end - 1;
    } else if (char === " " || char === "\t") {
      endWord();
    } else if (char === "\n" || char === ";") {
      endPart();
    } else if (char === "&") {
      if (command[at + 1] === "&") at++;
      else if (command[at + 1] === ">") return null;
      endPart();
    } else if (char === "|") {
      if (command[at + 1] === "|") at++;
      else if (command[at + 1] === "&") return null;
      endPart();
    } else if (/[$`\\(){}<#\r]/.test(char)) {
      // Substitutions, variables, escapes, subshells, groups, input
      // redirection and comments: none is read here.
      return null;
    } else {
      word = (word ?? "") + char;
    }
  }
  endPart();
  return parts;
}

/** The words of a rule's prefix, or null when it is not plain words. */
export function prefixWords(prefix: string): Words | null {
  const parts = commandParts(prefix.trim());
  if (!parts || parts.length !== 1) return null;
  // A prefix of a redirection alone, say, has no words of its own.
  const [words] = parts;
  return words.length > 0 ? words : null;
}

/** Shells a command may be handed to as a script. */
const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh", "fish"]);

/** Whether `word` names a shell, by itself or by its path. */
function isShell(word: string): boolean {
  return SHELLS.has(word.slice(word.lastIndexOf("/") + 1));
}

/** The flags that hand a shell its script, with a login shell's or not. */
const SCRIPT_FLAGS = ["-c", "-lc", "-cl", "-l -c"];

/**
 * The parts of `command`, with a shell's script read in its place: Codex
 * runs every command as `/bin/zsh -lc '<command>'`, and a rule is for the
 * command, not for the shell. Null as `commandParts` is, or when the script
 * itself cannot be read.
 */
export function scriptParts(command: string, depth = 0): Words[] | null {
  const parts = commandParts(command);
  if (!parts || parts.length !== 1 || depth > 3) return parts;
  const [words] = parts;
  if (words.length < 3 || !isShell(words[0])) return parts;
  const flags = words.slice(1, -1).join(" ");
  if (!SCRIPT_FLAGS.includes(flags)) return parts;
  return scriptParts(words[words.length - 1], depth + 1);
}

/**
 * Whether a rule's words would cover any command at all: a shell and its
 * flags alone, before the script (`/bin/zsh`, `bash -c`), which Codex's
 * wrapper would make every command begin with.
 */
function coversAnything(words: Words): boolean {
  return isShell(words[0]) &&
    words.slice(1).every((word) => word.startsWith("-"));
}

/** `path` made absolute against `from`, with `.` and `..` resolved. */
function resolvePath(
  path: string,
  from: string | null,
  home: string | null,
): string | null {
  let full: string;
  // `cd -` and other flags lead somewhere this cannot know.
  if (path.startsWith("-")) return null;
  if (path === "~" || path.startsWith("~/")) {
    if (!home) return null;
    full = home + path.slice(1);
  } else if (path.startsWith("/")) full = path;
  else if (path.startsWith("~") || !from) return null;
  else full = `${from}/${path}`;
  const out: string[] = [];
  for (const piece of full.split("/")) {
    if (piece === "" || piece === ".") continue;
    if (piece === "..") out.pop();
    else out.push(piece);
  }
  return `/${out.join("/")}`;
}

function within(dir: string, root: string): boolean {
  const base = root.length > 1 ? root.replace(/\/+$/, "") : root;
  return dir === base || dir.startsWith(base === "/" ? "/" : `${base}/`);
}

export interface Where {
  /** The directory the command starts in, when known. */
  cwd: string | null;
  /** The home directory `~` names, when known. */
  home: string | null;
}

/**
 * The rule that allows `command` from a session of `provider`, or null if
 * any part of it is not covered. A command of `cd`s alone is not allowed:
 * a rule covers a command, not a walk.
 */
export function allowedBy(
  rules: readonly AllowRule[],
  provider: ProviderId,
  command: string,
  where: Where,
): AllowRule | null {
  if (provider === "claude") return null;
  const parts = scriptParts(command);
  if (!parts || parts.length === 0) return null;
  const mine = rules.flatMap((rule) => {
    if (rule.provider !== provider) return [];
    const words = prefixWords(rule.prefix);
    // A rule saved for a shell alone, before helm read the script, would
    // let anything through: it covers nothing.
    return words && !coversAnything(words) ? [{ rule, words }] : [];
  });
  let dir = where.cwd;
  let used: AllowRule | null = null;
  for (const words of parts) {
    if (words[0] === "cd") {
      if (words.length > 2) return null;
      dir = words.length === 1
        ? where.home
        : resolvePath(words[1], dir, where.home);
      continue;
    }
    const match = mine.find(({ rule, words: prefix }) =>
      prefix.length <= words.length &&
      prefix.every((word, index) => words[index] === word) &&
      (rule.directory === null ||
        (dir !== null && within(dir, rule.directory)))
    );
    if (!match) return null;
    used ??= match.rule;
  }
  return used;
}

/** What "Always allow…" offers, for the user to edit. */
export interface RuleSuggestion {
  prefix: string;
  /** The directory the command runs in, when the request says. */
  directory: string | null;
}

/**
 * A rule for the first part of `command` that is not a `cd`: its program
 * and up to two words naming what it does (with any flags between them),
 * leaving off what varies from call to call. Null for a command the matcher
 * could never allow.
 */
export function suggestRule(
  command: string,
  where: Where,
): RuleSuggestion | null {
  const parts = scriptParts(command);
  if (!parts) return null;
  let dir = where.cwd;
  for (const words of parts) {
    if (words[0] === "cd" && words.length <= 2) {
      dir = words.length === 1
        ? where.home
        : resolvePath(words[1], dir, where.home);
      continue;
    }
    const kept = [words[0]];
    let named = 0;
    for (const word of words.slice(1)) {
      if (named >= 2) break;
      if (word.startsWith("-") && /^-[\w-]+$/.test(word)) {
        kept.push(word);
        continue;
      }
      // A path, a file, a value or text: the part that varies.
      if (!/^[a-z][\w:-]*$/i.test(word)) break;
      kept.push(word);
      named++;
    }
    // Flags at the end are the call's, not the command's.
    while (kept.length > 1 && kept[kept.length - 1].startsWith("-")) {
      kept.pop();
    }
    return { prefix: kept.join(" "), directory: dir };
  }
  return null;
}

/** Checks a rule the user wrote, throwing a message for them. */
export function checkRule(prefix: string, directory: string | null): void {
  if (prefix.length > 500) throw new Error("That prefix is too long.");
  const words = prefixWords(prefix);
  if (!words) {
    throw new Error(
      "Give the words a command begins with: no operators, variables or " +
        "redirections.",
    );
  }
  if (words[0] === "cd") throw new Error("A rule cannot be for cd.");
  if (coversAnything(words)) {
    throw new Error(
      "A rule for a shell alone would allow every command: give the " +
        "command it runs.",
    );
  }
  if (directory !== null && !directory.startsWith("/")) {
    throw new Error("Give an absolute directory.");
  }
}

/** The command of a held shell request, if it is one a rule could cover. */
export function shellCommand(
  tool: string,
  input: Record<string, unknown>,
): string | null {
  return tool === "Shell" && typeof input.command === "string"
    ? input.command
    : null;
}

/** The directory a shell request says it runs in. */
export function shellCwd(input: Record<string, unknown>): string | null {
  for (const key of ["cwd", "Cwd"]) {
    const value = input[key];
    if (typeof value === "string" && value.startsWith("/")) return value;
  }
  return null;
}

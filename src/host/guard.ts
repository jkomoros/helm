/**
 * Keeps agents' hands off helm's live checkout: the directory the running
 * helm was started from, and what launchd would start again if it exited.
 * Work on helm goes through a linked worktree and lands with
 * `git merge --ff-only`.
 *
 * The Claude driver asks this before every file edit and shell command, as a
 * PreToolUse hook, for every session, the orchestrator included.
 *
 * - Edit, Write, MultiEdit and NotebookEdit are refused when the file they
 *   name resolves inside the checkout, through `..` and symbolic links. This
 *   is enforced.
 * - Bash is best-effort: a command is read as the shell would split it, well
 *   enough for the usual cases. One that works in the checkout (by `cd`, by
 *   starting there, or by `git -C`) may run read-only git and reading tools
 *   only; anywhere, redirecting into the checkout or naming a file there to
 *   `rm`, `mv`, `touch`, `sed -i` and the like is refused, as is copying into
 *   it. Command substitution, variables, scripts and other programs' own
 *   file writes are not seen.
 */

import { existsSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";

/** The tools whose `file_path` (or `notebook_path`) names what they write. */
export const FILE_TOOLS = ["Edit", "Write", "MultiEdit", "NotebookEdit"];

/** Whether `path` is `dir` or inside it. Both absolute and normalized. */
export function within(path: string, dir: string): boolean {
  return path === dir || path.startsWith(dir.endsWith("/") ? dir : `${dir}/`);
}

/**
 * Where `path` really is: resolved against `cwd`, `..` taken out, and every
 * symbolic link in the part that exists followed. A file not made yet is
 * placed in the real directory it would be made in.
 */
export function realPath(path: string, cwd: string): string {
  const expanded = path === "~"
    ? homedir()
    : path.startsWith("~/")
    ? join(homedir(), path.slice(2))
    : path;
  let rest: string[] = [];
  let head = resolve(cwd, expanded);
  for (;;) {
    try {
      return join(realpathSync(head), ...rest);
    } catch {
      const parent = dirname(head);
      if (parent === head) return resolve(cwd, expanded);
      rest = [basename(head), ...rest];
      head = parent;
    }
  }
}

export class CheckoutGuard {
  readonly dir: string;
  #real: string;

  constructor(dir: string) {
    this.dir = resolve(dir);
    this.#real = existsSync(dir) ? realpathSync(dir) : this.dir;
  }

  /** Whether `path`, as `cwd` would resolve it, is inside the checkout. */
  inside(path: string, cwd: string): boolean {
    const real = realPath(path, cwd);
    return within(real, this.#real) || within(real, this.dir);
  }

  /** What an agent is told when it is refused. */
  refusal(what: string): string {
    return `helm refused this: ${what} ${this.dir}, helm's live checkout. ` +
      `That checkout is what the running helm starts from, so no session ` +
      `changes files in it. Work in a linked worktree of it instead (for ` +
      `example \`git -C ${this.dir} worktree add -b <branch> ` +
      `~/Code/worktrees/${basename(this.dir)}/<branch>\`), and land with ` +
      `\`git -C ${this.dir} merge --ff-only <branch>\`.`;
  }

  /**
   * Why a tool call may not run, or null when it may. `cwd` is the
   * directory the agent's shell is in.
   */
  verdict(tool: string, input: unknown, cwd: string): string | null {
    if (typeof input !== "object" || input === null) return null;
    const fields = input as Record<string, unknown>;
    if (FILE_TOOLS.includes(tool)) {
      const path = fields.file_path ?? fields.notebook_path;
      if (typeof path !== "string" || !path) return null;
      return this.inside(path, cwd)
        ? this.refusal(`${tool} of ${path} writes inside`)
        : null;
    }
    if (tool === "Bash" && typeof fields.command === "string") {
      const problem = this.bash(fields.command, cwd);
      return problem ? this.refusal(problem) : null;
    }
    return null;
  }

  /** What in a shell command touches the checkout, or null. */
  bash(command: string, cwd: string): string | null {
    let tokens: Token[];
    try {
      tokens = tokenize(command);
    } catch {
      // Unbalanced quoting: the shell would refuse it too, unless it was
      // meant otherwise. Judged as far as it reads.
      tokens = tokenize(command, true);
    }
    return this.#segments(tokens, cwd);
  }

  #segments(tokens: Token[], start: string): string | null {
    let dir = start;
    const stack: string[] = [];
    const dirs: string[] = [];
    let words: string[] = [];
    let redirects: string[] = [];
    const flush = (): string | null => {
      const outcome = this.#segment(words, redirects, dir, dirs);
      words = [];
      redirects = [];
      if (typeof outcome === "string") return outcome;
      if (outcome) dir = outcome.dir;
      return null;
    };
    for (const token of tokens) {
      if (token.type === "word") {
        words.push(token.value);
      } else if (token.type === "redirect") {
        redirects.push(token.target);
      } else {
        const problem = flush();
        if (problem) return problem;
        // A subshell's `cd` ends with it.
        if (token.value === "(") stack.push(dir);
        if (token.value === ")") dir = stack.pop() ?? dir;
      }
    }
    return flush();
  }

  /**
   * One simple command. Returns why it is refused, or where the shell is
   * after it.
   */
  #segment(
    raw: string[],
    redirects: string[],
    dir: string,
    dirs: string[],
  ): string | { dir: string } | null {
    for (const target of redirects) {
      if (/^(&?\d*|-)$/.test(target) || target === "/dev/null") continue;
      if (this.inside(target, dir)) {
        return `the command redirects output to ${target}, inside`;
      }
    }
    const words = unwrap(raw);
    if (words.length === 0) return null;
    const name = basename(words[0]);
    const args = words.slice(1);
    const here = this.inside(dir, dir);
    switch (name) {
      case "cd":
      case "pushd": {
        const target = args.find((arg) => !arg.startsWith("-"));
        if (name === "pushd") dirs.push(dir);
        if (target === undefined) return { dir: homedir() };
        return { dir: realPath(target, dir) };
      }
      case "popd":
        return { dir: dirs.pop() ?? dir };
      case "bash":
      case "sh":
      case "zsh": {
        const index = args.indexOf("-c");
        if (index < 0 || args[index + 1] === undefined) break;
        return this.bash(args[index + 1], dir);
      }
      case "git":
        return this.#git(args, dir);
    }
    const target = WRITERS[name]?.(args);
    if (target) {
      const named = target.find((path) => this.inside(path, dir));
      if (named !== undefined) {
        return `\`${name}\` changes ${named}, inside`;
      }
    }
    if (here && !reads(name, args)) {
      return `\`${name}\` would run in`;
    }
    return null;
  }

  #git(args: string[], start: string): string | null {
    let dir = start;
    let elsewhere = false;
    let index = 0;
    while (index < args.length && args[index].startsWith("-")) {
      const option = args[index];
      if (option === "-C") {
        dir = realPath(args[index + 1] ?? ".", dir);
        index += 2;
      } else if (option === "-c") {
        index += 2;
      } else if (/^--(git-dir|work-tree)(=|$)/.test(option)) {
        const value = option.includes("=")
          ? option.slice(option.indexOf("=") + 1)
          : args[++index] ?? "";
        if (this.inside(value, dir)) elsewhere = true;
        index++;
      } else {
        index++;
      }
    }
    if (!this.inside(dir, dir) && !elsewhere) return null;
    const command = args[index];
    const rest = args.slice(index + 1);
    if (command === undefined) return null;
    if (readOnlyGit(command, rest)) {
      // A worktree goes beside the checkout, not in it.
      if (command === "worktree" && rest[0] === "add") {
        const path = rest.slice(1).filter((arg, at, all) =>
          !arg.startsWith("-") && !["-b", "-B"].includes(all[at - 1])
        )[0];
        if (path !== undefined && this.inside(path, dir)) {
          return `\`git worktree add ${path}\` puts a worktree inside`;
        }
      }
      return null;
    }
    return `\`git ${command}\` would change`;
  }
}

/** A shell token: a word, an operator between commands, or a redirection. */
export type Token =
  | { type: "word"; value: string }
  | { type: "op"; value: string }
  | { type: "redirect"; target: string };

const OPERATORS = ["&&", "||", "|&", ";;", ";", "|", "&", "(", ")", "\n"];

/**
 * Splits a command the way a POSIX shell would, near enough: quotes and
 * escapes, operators, redirections and here-documents. What is inside
 * `$(...)` or backticks stays part of its word.
 */
export function tokenize(command: string, lenient = false): Token[] {
  const tokens: Token[] = [];
  let word = "";
  let inWord = false;
  let redirect: string | null = null;
  const heredocs: { tag: string; strip: boolean }[] = [];
  let index = 0;
  const end = () => {
    if (!inWord) return;
    if (redirect !== null) {
      if (redirect.startsWith("<<")) {
        heredocs.push({ tag: word, strip: redirect === "<<-" });
      } else if (redirect.startsWith(">") || redirect === "&>") {
        tokens.push({ type: "redirect", target: word });
      }
      redirect = null;
    } else {
      tokens.push({ type: "word", value: word });
    }
    word = "";
    inWord = false;
  };
  const skipHeredocs = () => {
    for (const { tag, strip } of heredocs.splice(0)) {
      for (;;) {
        if (index >= command.length) return;
        const next = command.indexOf("\n", index);
        const line = command.slice(index, next < 0 ? undefined : next);
        index = next < 0 ? command.length : next + 1;
        if ((strip ? line.replace(/^\t+/, "") : line) === tag) break;
      }
    }
  };
  while (index < command.length) {
    const char = command[index];
    if (char === "'") {
      const close = command.indexOf("'", index + 1);
      if (close < 0) {
        if (!lenient) throw new Error("unclosed quote");
        word += command.slice(index + 1);
        inWord = true;
        index = command.length;
        continue;
      }
      word += command.slice(index + 1, close);
      inWord = true;
      index = close + 1;
      continue;
    }
    if (char === '"') {
      index++;
      inWord = true;
      while (index < command.length && command[index] !== '"') {
        if (command[index] === "\\" && '"\\$`\n'.includes(command[index + 1])) {
          if (command[index + 1] !== "\n") word += command[index + 1];
          index += 2;
        } else {
          word += command[index++];
        }
      }
      if (index >= command.length && !lenient) {
        throw new Error("unclosed quote");
      }
      index++;
      continue;
    }
    if (char === "\\") {
      if (command[index + 1] !== "\n") word += command[index + 1] ?? "";
      inWord = true;
      index += 2;
      continue;
    }
    if (char === "$" && command[index + 1] === "(") {
      // Kept whole: its commands are not looked at.
      let depth = 0;
      const from = index;
      for (; index < command.length; index++) {
        if (command[index] === "(") depth++;
        if (command[index] === ")" && --depth === 0) break;
      }
      word += command.slice(from, ++index);
      inWord = true;
      continue;
    }
    if (char === "`") {
      const close = command.indexOf("`", index + 1);
      const to = close < 0 ? command.length : close + 1;
      word += command.slice(index, to);
      inWord = true;
      index = to;
      continue;
    }
    if (char === "#" && !inWord) {
      const next = command.indexOf("\n", index);
      index = next < 0 ? command.length : next;
      continue;
    }
    if (char === " " || char === "\t") {
      end();
      index++;
      continue;
    }
    if (
      char === ">" || char === "<" ||
      (char === "&" && command[index + 1] === ">")
    ) {
      // A file descriptor's number belongs to the redirection.
      if (inWord && /^\d+$/.test(word) && redirect === null) {
        word = "";
        inWord = false;
      } else {
        end();
      }
      const op = /^(<<-|<<<|<<|<>|>>|>&|>\||<&|&>>|&>|>|<)/.exec(
        command.slice(index),
      )![0];
      index += op.length;
      redirect = op.startsWith("&>") ? "&>" : op;
      if (op === "<<<") redirect = "<";
      continue;
    }
    const op = OPERATORS.find((each) => command.startsWith(each, index));
    if (op) {
      end();
      tokens.push({ type: "op", value: op });
      index += op.length;
      if (op === "\n") skipHeredocs();
      continue;
    }
    word += char;
    inWord = true;
    index++;
  }
  end();
  return tokens;
}

/** The command after leading assignments and the wrappers that run it. */
function unwrap(words: string[]): string[] {
  let rest = words;
  for (;;) {
    while (rest.length > 0 && /^[A-Za-z_][A-Za-z0-9_]*=/.test(rest[0])) {
      rest = rest.slice(1);
    }
    const name = rest[0] && basename(rest[0]);
    if (name === "env") {
      rest = rest.slice(1);
      while (rest[0]?.startsWith("-")) rest = rest.slice(1);
      continue;
    }
    if (
      name === "command" || name === "time" || name === "nohup" ||
      name === "exec" || name === "nice" || name === "builtin"
    ) {
      rest = rest.slice(1);
      while (rest[0]?.startsWith("-")) rest = rest.slice(1);
      continue;
    }
    return rest;
  }
}

function operands(args: string[]): string[] {
  const after = args.indexOf("--");
  return [
    ...(after < 0 ? args : args.slice(0, after)).filter((arg) =>
      !arg.startsWith("-")
    ),
    ...(after < 0 ? [] : args.slice(after + 1)),
  ];
}

/** The last operand, or a `-t` target: where a copy goes. */
function destination(args: string[]): string[] {
  const flag = args.findIndex((arg) => arg === "-t");
  if (flag >= 0 && args[flag + 1]) return [args[flag + 1]];
  const target = args.find((arg) => arg.startsWith("--target-directory="));
  if (target) return [target.slice(target.indexOf("=") + 1)];
  const all = operands(args);
  return all.length > 1 ? [all[all.length - 1]] : [];
}

function inPlace(args: string[]): boolean {
  return args.some((arg) =>
    /^-[a-zA-Z]*[iI]/.test(arg) || arg.startsWith("--in-place")
  );
}

/** Commands that change the files they name, and which of their arguments. */
const WRITERS: Record<string, (args: string[]) => string[]> = {
  rm: operands,
  rmdir: operands,
  mv: operands,
  touch: operands,
  mkdir: operands,
  tee: operands,
  truncate: operands,
  chmod: (args) => operands(args).slice(1),
  chown: (args) => operands(args).slice(1),
  unlink: operands,
  shred: operands,
  cp: destination,
  ln: destination,
  install: destination,
  rsync: destination,
  ditto: destination,
  sed: (args) => inPlace(args) ? operands(args).slice(1) : [],
  perl: (args) => inPlace(args) ? operands(args).slice(1) : [],
  patch: () => [],
};

/** Tools that only read, and may run in the checkout. */
const READERS = new Set([
  "cat",
  "head",
  "tail",
  "less",
  "more",
  "ls",
  "pwd",
  "echo",
  "printf",
  "grep",
  "egrep",
  "fgrep",
  "rg",
  "wc",
  "file",
  "stat",
  "du",
  "df",
  "tree",
  "diff",
  "cmp",
  "comm",
  "uniq",
  "cut",
  "tr",
  "jq",
  "which",
  "type",
  "basename",
  "dirname",
  "realpath",
  "readlink",
  "test",
  "[",
  "true",
  "false",
  "date",
  "sleep",
  "xxd",
  "od",
  "hexdump",
  "md5",
  "shasum",
  "sha256sum",
  "column",
  "nl",
  "fold",
  "wait",
  // Processes and the machine, none of which can change anything.
  "ps",
  "pgrep",
  "lsof",
  "printenv",
  "uname",
  "whoami",
  "id",
  "groups",
  "uptime",
  "sw_vers",
  "arch",
  "vm_stat",
  "netstat",
  "getconf",
  "locale",
  "tty",
]);

const FIND_WRITES = new Set([
  "-delete",
  "-exec",
  "-execdir",
  "-ok",
  "-okdir",
  "-fprint",
  "-fprint0",
  "-fprintf",
  "-fls",
]);

/** gh subcommands that change local files. */
const GH_WRITES = [
  "pr checkout",
  "repo clone",
  "repo sync",
  "release download",
  "run download",
  "gist clone",
];

function reads(name: string, args: string[]): boolean {
  if (READERS.has(name)) return true;
  switch (name) {
    case "sort":
      return !args.some((arg) => arg === "-o" || arg.startsWith("--output"));
    case "find":
      return !args.some((arg) => FIND_WRITES.has(arg));
    case "sed":
      return !inPlace(args);
    case "hostname":
      // A name given sets it.
      return operands(args).length === 0;
    case "sysctl":
      // `-w`, or a `name=value`, sets one.
      return !args.some((arg) => arg.startsWith("-w") || arg.includes("="));
    case "plutil":
      // Printing and checking only: every other mode rewrites the file.
      return ["-p", "-lint", "-help"].includes(args[0]) &&
        !args.some((arg) =>
          ["-convert", "-insert", "-replace", "-remove", "-extract", "-o"]
            .includes(arg)
        );
    case "defaults":
      return ["read", "read-type", "domains", "find"].includes(args[0]);
    case "launchctl":
      return ["list", "print", "print-disabled", "blame"].includes(args[0]);
    case "deno":
      return args.length === 1 &&
        ["--version", "-V", "--help", "-h"].includes(args[0]);
    case "gh": {
      const sub = operands(args).slice(0, 2).join(" ");
      return !GH_WRITES.includes(sub);
    }
  }
  return false;
}

/** git subcommands that read, and the few that write only beside the tree. */
function readOnlyGit(command: string, args: string[]): boolean {
  const flags = args.filter((arg) => arg.startsWith("-"));
  const positional = operands(args);
  const writesFile = args.some((arg) => arg.startsWith("--output"));
  switch (command) {
    case "status":
    case "show":
    case "log":
    case "diff":
    case "rev-parse":
    case "rev-list":
    case "fetch":
    case "ls-files":
    case "ls-tree":
    case "blame":
    case "for-each-ref":
    case "describe":
    case "shortlog":
    case "cat-file":
    case "grep":
    case "merge-base":
    case "name-rev":
    case "show-ref":
    case "help":
    case "version":
    // Moves refs on the remote only.
    case "push":
      return !writesFile;
    case "reflog":
      return !["expire", "delete"].includes(positional[0]);
    case "remote":
      return positional.length === 0 ||
        ["show", "get-url"].includes(positional[0]);
    case "config":
      return flags.some((flag) =>
        ["--get", "--get-all", "--get-regexp", "--list", "-l"].includes(flag)
      );
    case "symbolic-ref":
      return positional.length <= 1;
    case "stash":
      return ["list", "show"].includes(positional[0]);
    case "branch":
      // Listing, and deleting a branch that is merged.
      return !flags.some((flag) =>
        ["-D", "-f", "--force", "-m", "-M", "-c", "-C", "--set-upstream-to"]
          .includes(flag) || flag.startsWith("--set-upstream-to=")
      ) && (positional.length === 0 ||
        flags.some((flag) =>
          ["-d", "--delete", "--list", "-l", "--contains", "--merged"].includes(
            flag,
          )
        ));
    case "worktree":
      return ["list", "add", "prune"].includes(positional[0]) ||
        (positional[0] === "remove" &&
          !flags.some((flag) => flag === "-f" || flag === "--force"));
    case "merge":
      // Fast-forward only: the checkout moves to a commit that was landed
      // whole, as a deploy expects.
      return flags.includes("--ff-only") &&
        !flags.some((flag) =>
          ["--abort", "--continue", "--quit"].includes(flag)
        );
  }
  return false;
}

/** Where a session's tools start, for a hook given no directory. */
export function hookCwd(input: { cwd?: unknown }, fallback: string): string {
  return typeof input.cwd === "string" && isAbsolute(input.cwd)
    ? input.cwd
    : fallback;
}

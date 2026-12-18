/**
 * Keeps agents' hands off helm's live checkout: the directory the running
 * helm serves, and holds the deploy directory (`.deploy`) whose copies of
 * commits helm runs and launchd starts again if it exits.
 * Work on helm goes through a linked worktree and lands through a pull
 * request, squash-merged on GitHub; the checkout then takes it with
 * `git pull --ff-only`. So main moves in one way only: from origin.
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
 *   it, and removing or moving a directory it is in. What runs inside
 *   `$(...)`, backticks, `<(...)`, `eval`, `bash -c`, `xargs`, `find -exec`,
 *   loops and wrappers (`sudo`, `timeout`) is judged as a command of its own.
 *   Variables set in the command are followed. A path the guard cannot read
 *   (a variable it does not know, a substitution's output, a glob) is taken
 *   to be in the checkout when what can be read of it leads there or above
 *   it, or when the command starts in the checkout or names it. Scripts,
 *   a program piped to a shell elsewhere, and other programs' own file
 *   writes are not seen.
 * - Also best-effort: in helm's repository (the checkout or any linked
 *   worktree of it), nothing pushes to main or moves main locally. In the
 *   checkout, main moves only by `git pull --ff-only` or
 *   `git merge --ff-only origin/main`. Pushing other branches goes ahead.
 * - `gh pr merge` in the checkout without `--repo` is refused: gh would
 *   switch and pull branches there itself.
 */

import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir, tmpdir, userInfo } from "node:os";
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
  /** The branch the checkout serves, which moves only from origin. */
  readonly main: string;
  #real: string;
  #common: string;

  constructor(dir: string, main = "main") {
    this.dir = resolve(dir);
    this.main = main;
    this.#real = existsSync(dir) ? realpathSync(dir) : this.dir;
    this.#common = realPath(".git", this.#real);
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
      `~/Code/worktrees/${basename(this.dir)}/<branch>\`). ${this.main} ` +
      `changes only through a pull request: push the branch, \`gh pr create\`, ` +
      `\`gh pr merge --squash\`, then ` +
      `\`git -C ${this.dir} pull --ff-only origin ${this.main}\`.`;
  }

  /**
   * Whether `dir` is in helm's repository, the checkout or a linked worktree
   * of it, by the files git keeps there; with the branch it has checked out.
   */
  repository(dir: string): { branch: string | null } | null {
    const found = gitDirs(realPath(dir, dir));
    if (!found || realPath(found.common, dir) !== this.#common) return null;
    let head = "";
    try {
      head = readFileSync(join(found.gitDir, "HEAD"), "utf8");
    } catch {
      // No HEAD to read: no branch.
    }
    const branch = /^ref: refs\/heads\/(.+)$/m.exec(head)?.[1]?.trim() ?? null;
    return { branch };
  }

  /** Whether `ref` names main as a branch, or may: unread, or a glob. */
  #isMain(ref: string): boolean {
    const name = ref.replace(/^(refs\/)?heads\//, "");
    return name === this.main || name.includes("*") || hasOpaque(name);
  }

  /**
   * What in a git command, run in helm's repository on `branch`, moves
   * main other than from origin, or null.
   */
  #movesMain(
    command: string,
    args: string[],
    branch: string | null,
  ): string | null {
    const positional = operands(args);
    const flags = args.filter((arg) => arg.startsWith("-"));
    switch (command) {
      case "push":
        return this.#push(args, branch);
      case "update-ref": {
        const ref = positional[0];
        return ref !== undefined && this.#isMain(ref)
          ? `\`git update-ref ${ref}\` would move ${this.main} in the repository of`
          : null;
      }
      case "branch":
        return flags.some((flag) =>
            ["-f", "--force", "-m", "-M", "-c", "-C", "-d", "-D", "--delete"]
              .includes(flag)
          ) && positional.some((name) => this.#isMain(name))
          ? `\`git branch\` would move ${this.main} in the repository of`
          : null;
      case "fetch":
        // A refspec that writes a local branch.
        return positional.slice(1).some((spec) => {
            const colon = spec.indexOf(":");
            return colon >= 0 && this.#isMain(spec.slice(colon + 1));
          })
          ? `\`git fetch\` into ${this.main} would move it in the repository of`
          : null;
    }
    return null;
  }

  #push(args: string[], branch: string | null): string | null {
    const valued = [
      "-o",
      "--push-option",
      "--repo",
      "--receive-pack",
      "--exec",
    ];
    const positional: string[] = [];
    for (let index = 0; index < args.length; index++) {
      const arg = args[index];
      if (arg === "--") {
        positional.push(...args.slice(index + 1));
        break;
      }
      if (valued.includes(arg)) {
        index++;
      } else if (["--all", "--mirror", "--branches"].includes(arg)) {
        return `\`git push ${arg}\` would push ${this.main} from the repository of`;
      } else if (!arg.startsWith("-")) {
        positional.push(arg);
      }
    }
    const refspecs = positional.slice(1);
    // No refspec: the branch checked out goes to its namesake.
    if (refspecs.length === 0) {
      return branch === this.main
        ? `\`git push\` on ${this.main} would push it from the repository of`
        : null;
    }
    for (const refspec of refspecs) {
      const spec = refspec.replace(/^\+/, "");
      const colon = spec.indexOf(":");
      let target = colon < 0 ? spec : spec.slice(colon + 1);
      // A branch alone goes to its namesake: one the guard cannot read is
      // taken to be the one checked out.
      if (
        colon < 0 && (target === "HEAD" || target === "@" || hasOpaque(target))
      ) {
        target = branch ?? "";
      }
      if (this.#isMain(target)) {
        return `\`git push ${refspec}\` would move ${this.main} on the remote ` +
          `without a pull request, from the repository of`;
      }
    }
    return null;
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
    return this.#run(command, {
      dir: cwd,
      vars: new Map(),
      suspicious: this.inside(cwd, cwd) || this.#mentions(command) ||
        this.#names(command, cwd),
      depth: 0,
      previous: cwd,
    });
  }

  /** Whether a literal word of the command, read from `cwd`, is inside. */
  #names(command: string, cwd: string): boolean {
    return tokenize(command, true).some((token) =>
      token.type === "word" && !/[$\u{E000}\u{E001}]/u.test(token.value) &&
      !token.value.startsWith("-") && this.inside(token.value, cwd)
    );
  }

  /**
   * Whether a command names the checkout in so many words: then a path in
   * it the guard cannot read (`"$X"`, `$(...)`) may well be in the checkout.
   */
  #mentions(command: string): boolean {
    const spellings = [this.dir, this.#real];
    for (const dir of [this.dir, this.#real]) {
      const home = homedir();
      if (within(dir, home) && dir !== home) {
        const rest = dir.slice(home.length + 1);
        spellings.push(`~/${rest}`, `$HOME/${rest}`, `\${HOME}/${rest}`);
      }
    }
    // Ways to the checkout from a worktree of it, through git or `$PWD`.
    if (
      /--git-common-dir|--git-dir\b|worktree\s+list|\$\{PWD[%#/]/.test(command)
    ) {
      return true;
    }
    const bare = command.replace(/["'\\]/g, "");
    return spellings.some((spelling) => {
      const pattern = new RegExp(
        `${
          spelling.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
        }(?=$|[/\\s;&|()<>\`'"}])`,
      );
      return pattern.test(command) || pattern.test(bare);
    });
  }

  #run(command: string, context: Context): string | null {
    if (context.depth > 8) {
      return "a command nested too deep to read would run in or near";
    }
    let tokens: Token[];
    try {
      tokens = tokenize(command);
    } catch {
      // Unbalanced quoting: the shell would refuse it too, unless it was
      // meant otherwise. Judged as far as it reads.
      tokens = tokenize(command, true);
    }
    return this.#segments(tokens, context);
  }

  #segments(tokens: Token[], context: Context): string | null {
    const stack: { dir: string; vars: Map<string, string> }[] = [];
    const dirs: string[] = [];
    let words: string[] = [];
    let redirects: string[] = [];
    const flush = (): string | null => {
      const problem = this.#segment(words, redirects, context, dirs);
      words = [];
      redirects = [];
      return problem;
    };
    for (const token of tokens) {
      if (token.type === "word") {
        words.push(token.value);
      } else if (token.type === "redirect") {
        redirects.push(token.target);
      } else if (token.type === "sub") {
        // Runs in a subshell, where the shell is now.
        const problem = this.#run(token.command, nested(context));
        if (problem) return problem;
      } else {
        const problem = flush();
        if (problem) return problem;
        // A subshell's `cd` and variables end with it.
        if (token.value === "(") {
          stack.push({ dir: context.dir, vars: new Map(context.vars) });
        }
        if (token.value === ")") {
          const outer = stack.pop();
          if (outer) Object.assign(context, outer);
        }
      }
    }
    return flush();
  }

  /** A word with the variables the guard knows put in, the rest OPAQUE. */
  #expand(word: string, context: Context): string {
    return word.replace(
      /\$(?:\{([^}]*)\}|([A-Za-z_][A-Za-z0-9_]*)|[0-9@*#?$!-])/g,
      (_, braced?: string, plain?: string) => {
        const name = braced ?? plain;
        if (name === undefined || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
          return OPAQUE;
        }
        const known = context.vars.get(name);
        if (known !== undefined) return known;
        if (name === "HOME") return homedir();
        if (name === "TMPDIR") return tmpdir();
        if (name === "OLDPWD") return context.previous;
        if (name === "PWD") return context.dir;
        if (name === "USER" || name === "LOGNAME") return userInfo().username;
        return OPAQUE;
      },
    ).replaceAll(DOLLAR, "$");
  }

  /**
   * Whether a path, as the shell in `dir` would take it, may be inside the
   * checkout (or, with `ancestor`, be a directory the checkout is in). A
   * path with a part the guard cannot read (OPAQUE, or a glob) may be,
   * unless what can be read of it already leads elsewhere.
   */
  #reaches(
    word: string,
    context: Context,
    ancestor = false,
  ): boolean {
    const alternatives = braces(word);
    if (alternatives.length > 1) {
      return alternatives.some((each) =>
        this.#reaches(each, context, ancestor)
      );
    }
    const dir = context.dir;
    const cut = word.search(new RegExp(`[${OPAQUE}*?[]`));
    if (cut < 0) {
      const real = realPath(word, dir);
      return this.#in(real) || (ancestor && within(this.#real, real));
    }
    const prefix = word.slice(0, cut);
    const slash = prefix.lastIndexOf("/");
    // Nothing read of it says where it is.
    if (prefix === "" && context.suspicious) return true;
    const base = slash < 0 ? realPath(".", dir) : realPath(
      prefix.slice(0, slash) || "/",
      dir,
    );
    if (this.#in(base)) return true;
    if (!within(this.#real, base)) return false;
    // The checkout is below what can be read: does the rest lead there?
    const rest = word.slice(slash + 1).split("/").filter(Boolean);
    if (rest.some((part) => part.includes(OPAQUE))) return true;
    const below = this.#real.slice(base.length).split("/").filter(Boolean);
    const matched = rest.every((part, at) =>
      at >= below.length || globMatches(part, below[at])
    );
    return matched && (rest.length >= below.length || ancestor);
  }

  #in(real: string): boolean {
    return within(real, this.#real) || within(real, this.dir);
  }

  /**
   * One simple command. Returns why it is refused, or null; `context.dir`
   * and its variables are left as the shell would have them after it.
   */
  #segment(
    raw: string[],
    rawRedirects: string[],
    context: Context,
    dirs: string[],
  ): string | null {
    for (const target of rawRedirects.map((t) => this.#expand(t, context))) {
      if (/^(&?\d*|-)$/.test(target) || target === "/dev/null") continue;
      if (this.#reaches(target, context)) {
        return `the command redirects output to ${show(target)}, inside`;
      }
    }
    // Only assignments: they set variables in this shell.
    if (
      raw.length > 0 && raw.every((word) => ASSIGNMENT.test(word))
    ) {
      for (const word of raw) assign(this.#expand(word, context), context);
      return null;
    }
    return this.#command(
      raw.map((word) => this.#expand(word, context)),
      context,
      dirs,
    );
  }

  /** A simple command's words, expanded. */
  #command(
    expanded: string[],
    context: Context,
    dirs: string[],
  ): string | null {
    const words = unwrap(expanded);
    if (words.length === 0) return null;
    const name = basename(words[0]);
    const args = words.slice(1);
    const dir = context.dir;
    const here = this.inside(dir, dir);
    switch (name) {
      case "cd":
      case "pushd": {
        const target = args.find((arg) => arg === "-" || !arg.startsWith("-"));
        if (name === "pushd") dirs.push(dir);
        const from = context.dir;
        if (target === undefined) context.dir = homedir();
        else if (target === "-") context.dir = context.previous;
        else if (!hasOpaque(target)) context.dir = realPath(target, dir);
        // Where it goes cannot be read: the checkout if it may be.
        else if (this.#reaches(target, context)) context.dir = this.#real;
        context.previous = from;
        return null;
      }
      case "popd":
        context.dir = dirs.pop() ?? dir;
        return null;
      case "export":
      case "declare":
      case "typeset":
      case "local":
      case "readonly":
        for (const arg of args) {
          if (ASSIGNMENT.test(arg)) assign(arg, context);
        }
        return null;
      case "unset":
        for (const arg of operands(args)) context.vars.set(arg, "");
        return null;
      case "read":
      case "for":
      case "select":
        // Each name it sets is known only when it runs.
        for (const arg of operands(args)) {
          if (arg === "in") break;
          if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(arg)) {
            context.vars.set(arg, OPAQUE);
          }
        }
        return null;
      case "trap":
        // Its first operand runs later, in this shell.
        if (args[0] === undefined || args[0].startsWith("-")) return null;
        return this.#run(args[0], { ...context, depth: context.depth + 1 });
      case "eval":
        return this.#run(args.join(" "), {
          ...context,
          depth: context.depth + 1,
        });
      case "bash":
      case "sh":
      case "zsh":
      case "dash":
      case "ksh": {
        const program = shellProgram(args);
        if (program === null) {
          // A program from stdin or a script, which the guard cannot read.
          return here || context.suspicious
            ? `\`${name}\` runs a program the guard cannot read, in or near`
            : null;
        }
        if (program === undefined) break;
        return this.#run(program, nested(context));
      }
      case "xargs": {
        const { command, replace } = xargsCommand(args);
        return this.#command(
          replace === null
            ? [...command, OPAQUE]
            : command.map((arg) => arg.replaceAll(replace, OPAQUE)),
          { ...context },
          [],
        );
      }
      case "find":
        return this.#find(args, context);
      case "git":
        return this.#git(args, context, [
          ...expanded.filter((word) => /^GIT_(DIR|WORK_TREE)=/.test(word)),
          ...["GIT_DIR", "GIT_WORK_TREE"].flatMap((key) =>
            context.vars.has(key) ? [`${key}=${context.vars.get(key)}`] : []
          ),
        ]);
    }
    if (hasOpaque(name)) {
      // A program the guard cannot name: any path it is given may be written.
      const named = operands(args).find((arg) => this.#reaches(arg, context));
      if (named !== undefined || here) {
        return `a command the guard cannot read would change ${
          show(named ?? dir)
        }, inside`;
      }
      return null;
    }
    const target = WRITERS[name]?.(args);
    if (target) {
      // Removing or moving a directory the checkout is in takes it along.
      const ancestor = name === "rm" || name === "mv";
      const named = target.find((path) =>
        this.#reaches(path, context, ancestor)
      );
      if (named !== undefined) {
        return `\`${name}\` changes ${show(named)}, inside`;
      }
    }
    if (here && !reads(name, args)) {
      return `\`${name}\` would run in`;
    }
    return null;
  }

  /** `find`: what it deletes or runs on, from where it starts. */
  #find(args: string[], context: Context): string | null {
    const first = args.findIndex((arg) => /^[-(!]/.test(arg));
    const starts = first < 0 ? args : args.slice(0, first);
    // It writes if it deletes or prints to a file, or runs what is not a
    // reader.
    const writes = args.some((arg, at) =>
      FIND_WRITES.has(arg) &&
      (!["-exec", "-execdir", "-ok", "-okdir"].includes(arg) ||
        !reads(basename(args[at + 1] ?? ""), args.slice(at + 2)))
    );
    if (writes) {
      const start = (starts.length > 0 ? starts : ["."]).find((path) =>
        this.#reaches(path, context)
      );
      if (start !== undefined) {
        return `\`find\` with \`-exec\` or \`-delete\` from ${
          show(start)
        }, inside`;
      }
    }
    // What `-exec` runs, on paths the guard cannot know.
    for (let at = 0; at < args.length; at++) {
      if (!["-exec", "-execdir", "-ok", "-okdir"].includes(args[at])) continue;
      const stop = args.findIndex((arg, end) =>
        end > at && (arg === ";" || arg === "+")
      );
      const words = args.slice(at + 1, stop < 0 ? undefined : stop)
        .map((arg) => arg.replaceAll("{}", OPAQUE));
      const problem = this.#command(words, { ...context }, []);
      if (problem) return problem;
      at = stop < 0 ? args.length : stop;
    }
    return null;
  }

  #git(
    args: string[],
    context: Context,
    environment: string[] = [],
  ): string | null {
    let dir = context.dir;
    // `GIT_DIR` and `GIT_WORK_TREE`, as `--git-dir` and `--work-tree`.
    let elsewhere = environment.some((word) =>
      this.#reaches(word.slice(word.indexOf("=") + 1), context)
    );
    let index = 0;
    while (index < args.length && args[index].startsWith("-")) {
      const option = args[index];
      if (option === "-C") {
        const target = args[index + 1] ?? ".";
        if (!hasOpaque(target)) dir = realPath(target, dir);
        else if (this.#reaches(target, { ...context, dir })) dir = this.#real;
        index += 2;
      } else if (option === "-c") {
        index += 2;
      } else if (/^--(git-dir|work-tree)(=|$)/.test(option)) {
        const value = option.includes("=")
          ? option.slice(option.indexOf("=") + 1)
          : args[++index] ?? "";
        if (this.#reaches(value, { ...context, dir })) elsewhere = true;
        index++;
      } else {
        index++;
      }
    }
    const command = args[index];
    const rest = args.slice(index + 1);
    if (command === undefined) return null;
    const repository = elsewhere
      ? this.repository(this.dir)
      : this.repository(dir);
    if (repository) {
      const problem = this.#movesMain(command, rest, repository.branch);
      if (problem) return problem;
    }
    if (!this.inside(dir, dir) && !elsewhere) return null;
    if (readOnlyGit(command, rest, this.main)) {
      // A worktree goes beside the checkout, not in it.
      if (command === "worktree" && rest[0] === "add") {
        const path = rest.slice(1).filter((arg, at, all) =>
          !arg.startsWith("-") && !["-b", "-B"].includes(all[at - 1])
        )[0];
        if (path !== undefined && this.#reaches(path, { ...context, dir })) {
          return `\`git worktree add ${show(path)}\` puts a worktree inside`;
        }
      }
      return null;
    }
    return `\`git ${command}\` would change`;
  }
}

/** Where the shell is, and what it knows, as a command is read. */
interface Context {
  dir: string;
  /** Variables set so far; OPAQUE in a value where it cannot be known. */
  vars: Map<string, string>;
  /**
   * Whether the command starts in the checkout or names it: then a path
   * the guard cannot read at all is taken to be in it.
   */
  suspicious: boolean;
  depth: number;
  /** Where `cd -` goes. */
  previous: string;
}

/** A subshell's context: what it changes stays in it. */
function nested(context: Context): Context {
  return { ...context, vars: new Map(context.vars), depth: context.depth + 1 };
}

const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*\+?=/;

function assign(word: string, context: Context) {
  const at = word.indexOf("=");
  const append = word[at - 1] === "+";
  const name = word.slice(0, append ? at - 1 : at);
  const value = word.slice(at + 1);
  context.vars.set(
    name,
    append ? (context.vars.get(name) ?? OPAQUE) + value : value,
  );
}

/** A word's brace expansion, one level at a time: `a{b,c}` is ab and ac. */
function braces(word: string): string[] {
  const found = /\{([^{}]*,[^{}]*)\}/.exec(word);
  if (!found) return [word];
  return found[1].split(",").flatMap((part) =>
    braces(
      word.slice(0, found.index) + part +
        word.slice(found.index + found[0].length),
    )
  );
}

function hasOpaque(word: string): boolean {
  return word.includes(OPAQUE);
}

/**
 * A word for a message, with what cannot be known shown as `…`, and said so
 * when it is a path the guard could not read through.
 */
function show(word: string): string {
  return hasOpaque(word) || /[*?[]/.test(word)
    ? `${word.replaceAll(OPAQUE, "…")} (a variable, substitution or glob ` +
      `the guard cannot read: spell the path out)`
    : word;
}

/** Whether one part of a path matches one part of a glob. */
function globMatches(glob: string, name: string): boolean {
  let pattern = "";
  for (let at = 0; at < glob.length; at++) {
    const char = glob[at];
    if (char === "*") pattern += ".*";
    else if (char === "?") pattern += ".";
    else if (char === "[") {
      const close = glob.indexOf("]", at + 2);
      if (close < 0) pattern += "\\[";
      else {
        pattern += `[${glob.slice(at + 1, close).replace(/^!/, "^")}]`;
        at = close;
      }
    } else pattern += char.replace(/[.+^${}()|\\\]]/g, "\\$&");
  }
  try {
    return new RegExp(`^${pattern}$`).test(name);
  } catch {
    return true;
  }
}

/**
 * The program a shell's arguments give it with `-c` (or `-lc` and the
 * like); null when it reads one from stdin or a script, which the guard
 * cannot read; undefined when it runs none (`--version`).
 */
function shellProgram(args: string[]): string | null | undefined {
  let command = false;
  for (let at = 0; at < args.length; at++) {
    const arg = args[at];
    if (arg === "--" || arg === "-") {
      return command ? args[at + 1] ?? undefined : null;
    }
    if (/^[-+]o$|^[-+]O$/.test(arg)) {
      at++;
      continue;
    }
    if (/^--/.test(arg)) {
      if (["--version", "--help"].includes(arg)) return undefined;
      continue;
    }
    if (/^[-+]/.test(arg)) {
      if (arg.startsWith("-") && arg.slice(1).includes("c")) command = true;
      continue;
    }
    return command ? arg : null;
  }
  return null;
}

/** The command `xargs` runs, and the string `-I` replaces, if any. */
function xargsCommand(args: string[]): {
  command: string[];
  replace: string | null;
} {
  const valued = ["-I", "-J", "-n", "-P", "-L", "-d", "-E", "-s", "-R", "-S"];
  let replace: string | null = null;
  let at = 0;
  for (; at < args.length && args[at].startsWith("-"); at++) {
    const arg = args[at];
    if (arg === "--") {
      at++;
      break;
    }
    if (valued.includes(arg)) {
      if (arg === "-I" || arg === "-J") replace = args[at + 1] ?? null;
      at++;
    } else if (/^-[IJ]./.test(arg)) {
      replace = arg.slice(2);
    } else if (arg.startsWith("--replace")) {
      replace = arg.includes("=") ? arg.slice(arg.indexOf("=") + 1) : "{}";
    }
  }
  const command = args.slice(at);
  return { command: command.length > 0 ? command : ["echo"], replace };
}

/**
 * A shell token: a word, an operator between commands, a redirection, or a
 * command the shell runs to make part of a word (`$(...)`, backticks,
 * `<(...)`), which is judged as a command of its own.
 */
export type Token =
  | { type: "word"; value: string }
  | { type: "op"; value: string }
  | { type: "redirect"; target: string }
  | { type: "sub"; command: string };

const OPERATORS = ["&&", "||", "|&", ";;", ";", "|", "&", "(", ")", "\n"];

/**
 * In a word, what the shell makes only when it runs: a substitution's
 * output, or a variable the guard does not know.
 */
export const OPAQUE = "\u{E001}";
/** In a word, a `$` the shell takes literally (quoted or escaped). */
const DOLLAR = "\u{E000}";

/**
 * Where the `)` that closes the `(` at `open` is, skipping quotes and the
 * lines of here-documents (whose apostrophes and parentheses are text).
 */
function closing(command: string, open: number): number {
  let depth = 0;
  const heredocs: { tag: string; strip: boolean }[] = [];
  for (let index = open; index < command.length; index++) {
    const char = command[index];
    if (char === "\\") {
      index++;
    } else if (char === "'") {
      const close = command.indexOf("'", index + 1);
      index = close < 0 ? command.length : close;
    } else if (char === '"') {
      for (index++; index < command.length && command[index] !== '"'; index++) {
        if (command[index] === "\\") index++;
      }
    } else if (command.startsWith("<<", index) && command[index + 2] !== "<") {
      const found = /^<<(-?)[ \t]*(['"]?)([^\s'";&|<>()]+)\2/.exec(
        command.slice(index),
      );
      if (found) {
        heredocs.push({ tag: found[3], strip: found[1] === "-" });
        index += found[0].length - 1;
      } else {
        index++;
      }
    } else if (char === "\n" && heredocs.length > 0) {
      let at = index + 1;
      for (const { tag, strip } of heredocs.splice(0)) {
        while (at < command.length) {
          const next = command.indexOf("\n", at);
          const line = command.slice(at, next < 0 ? undefined : next);
          at = next < 0 ? command.length : next + 1;
          if ((strip ? line.replace(/^\t+/, "") : line) === tag) break;
        }
      }
      index = at - 1;
    } else if (char === "(") {
      depth++;
    } else if (char === ")" && --depth === 0) {
      return index;
    }
  }
  return command.length;
}

/**
 * What a substitution's output is known to be, as a word the guard
 * expands: where the shell is, or a new directory under the system's
 * temporary one.
 */
function known(command: string): string | null {
  const plain = command.trim();
  if (plain === "pwd" || plain === "git rev-parse --show-toplevel") {
    return "${PWD}";
  }
  if (/^mktemp(\s+-[dtq]+)*$/.test(plain)) { // A new name: never the checkout, or above it.
    return `${tmpdir()}/mktemp.XXXXXXXX`;
  }
  return null;
}

/** Where the backtick that closes the one at `open` is. */
function closingTick(command: string, open: number): number {
  for (let index = open + 1; index < command.length; index++) {
    if (command[index] === "\\") index++;
    else if (command[index] === "`") return index;
  }
  return command.length;
}

/**
 * Splits a command the way a POSIX shell would, near enough: quotes and
 * escapes, operators, redirections and here-documents. A substitution
 * becomes OPAQUE in its word, and a `sub` token of its own, before the word.
 */
export function tokenize(command: string, lenient = false): Token[] {
  const tokens: Token[] = [];
  let word = "";
  let inWord = false;
  let quoted = false;
  let redirect: string | null = null;
  const heredocs: { tag: string; strip: boolean; quoted: boolean }[] = [];
  let index = 0;
  const end = () => {
    if (!inWord) return;
    if (redirect !== null) {
      if (redirect.startsWith("<<")) {
        heredocs.push({ tag: word, strip: redirect === "<<-", quoted });
      } else if (redirect.startsWith(">") || redirect === "&>") {
        tokens.push({ type: "redirect", target: word });
      }
      redirect = null;
    } else {
      tokens.push({ type: "word", value: word });
    }
    word = "";
    inWord = false;
    quoted = false;
  };
  // The substitutions in `text` (an unquoted here-document's lines, an
  // arithmetic expression), each a `sub` token.
  const subsIn = (text: string) => {
    for (let at = 0; at < text.length; at++) {
      if (text[at] === "\\") {
        at++;
      } else if (text.startsWith("$(", at)) {
        const close = closing(text, at + 1);
        if (text[at + 2] === "(") {
          subsIn(text.slice(at + 3, close));
        } else {
          tokens.push({ type: "sub", command: text.slice(at + 2, close) });
        }
        at = close;
      } else if (text[at] === "`") {
        const close = closingTick(text, at);
        tokens.push({
          type: "sub",
          command: text.slice(at + 1, close).replace(/\\([\\`$])/g, "$1"),
        });
        at = close;
      }
    }
  };
  // At `$(`, `$((`, a backtick, `<(` or `>(`: judged apart, OPAQUE here.
  const substitution = () => {
    if (command[index] === "`") {
      const close = closingTick(command, index);
      tokens.push({
        type: "sub",
        command: command.slice(index + 1, close).replace(/\\([\\`$])/g, "$1"),
      });
      index = close + 1;
    } else {
      const close = closing(command, index + 1);
      // `$((` is arithmetic only if it ends `))`; else a subshell in a
      // substitution.
      if (
        command[index] === "$" && command[index + 2] === "(" &&
        closing(command, index + 2) === close - 1
      ) {
        // Arithmetic: not a command, though it may hold one.
        subsIn(command.slice(index + 3, close));
      } else {
        const inner = command.slice(index + 2, close);
        tokens.push({ type: "sub", command: inner });
        index = close + 1;
        word += known(inner) ?? OPAQUE;
        inWord = true;
        return;
      }
      index = close + 1;
    }
    word += OPAQUE;
    inWord = true;
  };
  // At `${`: kept for the guard to expand, substitutions in it taken out.
  const braced = () => {
    word += "${";
    index += 2;
    let depth = 1;
    while (index < command.length) {
      const char = command[index];
      if (char === "`" || command.startsWith("$(", index)) {
        substitution();
        continue;
      }
      if (char === "{") depth++;
      if (char === "}" && --depth === 0) break;
      word += char;
      index++;
    }
    word += "}";
    index++;
    inWord = true;
  };
  const skipHeredocs = () => {
    for (const { tag, strip, quoted } of heredocs.splice(0)) {
      const body: string[] = [];
      for (;;) {
        if (index >= command.length) break;
        const next = command.indexOf("\n", index);
        const line = command.slice(index, next < 0 ? undefined : next);
        index = next < 0 ? command.length : next + 1;
        if ((strip ? line.replace(/^\t+/, "") : line) === tag) break;
        body.push(line);
      }
      // An unquoted tag's lines are expanded, substitutions and all.
      if (!quoted) subsIn(body.join("\n"));
    }
  };
  while (index < command.length) {
    const char = command[index];
    if (
      char === "$" && (command[index + 1] === "'" || command[index + 1] === '"')
    ) {
      // ANSI-C and locale quoting: the quotes, read as plain ones.
      index++;
      continue;
    }
    if (char === "'") {
      const close = command.indexOf("'", index + 1);
      if (close < 0 && !lenient) throw new Error("unclosed quote");
      const to = close < 0 ? command.length : close;
      word += command.slice(index + 1, to).replaceAll("$", DOLLAR);
      inWord = true;
      quoted = true;
      index = to + 1;
      continue;
    }
    if (char === '"') {
      index++;
      inWord = true;
      quoted = true;
      while (index < command.length && command[index] !== '"') {
        if (command[index] === "\\" && '"\\$`\n'.includes(command[index + 1])) {
          const next = command[index + 1];
          if (next !== "\n") word += next === "$" ? DOLLAR : next;
          index += 2;
        } else if (
          command[index] === "`" || command.startsWith("$(", index)
        ) {
          substitution();
        } else if (command.startsWith("${", index)) {
          braced();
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
      const next = command[index + 1];
      if (next !== "\n") word += next === "$" ? DOLLAR : next ?? "";
      inWord = true;
      quoted = true;
      index += 2;
      continue;
    }
    if (
      char === "`" || command.startsWith("$(", index) ||
      ((char === "<" || char === ">") && command[index + 1] === "(")
    ) {
      substitution();
      continue;
    }
    if (command.startsWith("${", index)) {
      braced();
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
  // Here-documents whose lines run to the end, with no newline after.
  if (heredocs.length > 0) skipHeredocs();
  return tokens;
}

/**
 * The wrappers that run the command after them, with their options that
 * take a value, and how many operands they take before it.
 */
const WRAPPERS: Record<string, { valued: string[]; skip?: number }> = {
  env: { valued: ["-u", "-P"] },
  command: { valued: [] },
  builtin: { valued: [] },
  exec: { valued: ["-a"] },
  nohup: { valued: [] },
  time: { valued: [] },
  nice: { valued: ["-n"] },
  sudo: { valued: ["-u", "-g", "-C", "-h", "-p", "-r", "-t", "-U", "-D"] },
  doas: { valued: ["-u", "-C"] },
  caffeinate: { valued: ["-t", "-w"] },
  stdbuf: { valued: ["-i", "-o", "-e"] },
  timeout: { valued: ["-s", "-k", "--signal", "--kill-after"], skip: 1 },
  gtimeout: { valued: ["-s", "-k", "--signal", "--kill-after"], skip: 1 },
};

/** Words that open a compound command before the command in it. */
const RESERVED = new Set([
  "if",
  "then",
  "else",
  "elif",
  "while",
  "until",
  "do",
  "!",
  "{",
]);

/** The command after leading assignments and the wrappers that run it. */
function unwrap(words: string[]): string[] {
  let rest = words;
  for (;;) {
    while (rest.length > 0 && /^[A-Za-z_][A-Za-z0-9_]*=/.test(rest[0])) {
      rest = rest.slice(1);
    }
    if (rest.length > 0 && RESERVED.has(rest[0])) {
      rest = rest.slice(1);
      continue;
    }
    const wrapper = rest[0] !== undefined
      ? WRAPPERS[basename(rest[0])]
      : undefined;
    if (wrapper) {
      rest = rest.slice(1);
      while (rest[0]?.startsWith("-")) {
        if (rest[0] === "--") {
          rest = rest.slice(1);
          break;
        }
        rest = rest.slice(wrapper.valued.includes(rest[0]) ? 2 : 1);
      }
      rest = rest.slice(wrapper.skip ?? 0);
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

/** The values of the options named, as `-o x`, `-ox` or `--output=x`. */
function valueOf(args: string[], names: string[]): string[] {
  const values: string[] = [];
  args.forEach((arg, at) => {
    for (const name of names) {
      if (arg === name && args[at + 1] !== undefined) values.push(args[at + 1]);
      else if (name.startsWith("--") && arg.startsWith(`${name}=`)) {
        values.push(arg.slice(name.length + 1));
      } else if (
        !name.startsWith("--") && arg.startsWith(name) && arg.length > 2 &&
        name.length === 2
      ) {
        values.push(arg.slice(2));
      }
    }
  });
  return values;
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
  install: (args) => args.includes("-d") ? operands(args) : destination(args),
  rsync: destination,
  ditto: destination,
  sed: (args) => inPlace(args) ? operands(args).slice(1) : [],
  perl: (args) => inPlace(args) ? operands(args).slice(1) : [],
  patch: (args) => valueOf(args, ["-d", "--directory", "-o", "--output"]),
  tar: (args) =>
    args.some((arg) => /^-?[a-zA-Z]*x/.test(arg) || arg === "--extract")
      ? [...valueOf(args, ["-C", "--directory"]), "."]
      : valueOf(args, ["-f", "--file"]),
  unzip: (args) => [...valueOf(args, ["-d"]), "."],
  curl: (args) => valueOf(args, ["-o", "--output"]),
  wget: (args) => valueOf(args, ["-O", "--output-document", "-P"]),
  sort: (args) => valueOf(args, ["-o", "--output"]),
  dd: (args) =>
    args.filter((arg) => arg.startsWith("of=")).map((arg) => arg.slice(3)),
  deno: (args) =>
    args[0] === "fmt" && !args.includes("--check")
      ? operands(args.slice(1))
      : [],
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
  "[[",
  // Ends of compound commands, and the no-op.
  ":",
  "done",
  "fi",
  "esac",
  "}",
  "case",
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
      // Merging a pull request from a local repository switches, pulls and
      // deletes branches there; with `--repo` it touches nothing local.
      if (sub === "pr merge") {
        return args.some((arg) =>
          arg === "-R" || arg === "--repo" || arg.startsWith("--repo=")
        );
      }
      return !GH_WRITES.includes(sub);
    }
  }
  return false;
}

/** git subcommands that read, and the few that write only beside the tree. */
function readOnlyGit(command: string, args: string[], main: string): boolean {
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
    // Moves refs on the remote only; one that moves main is refused before.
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
      // Fast-forward only, and only to what origin has: the checkout moves
      // to a commit that was landed whole, through a pull request, as a
      // deploy expects.
      return flags.includes("--ff-only") &&
        !flags.some((flag) =>
          ["--abort", "--continue", "--quit"].includes(flag)
        ) && positional.length === 1 && upstream(positional[0], main);
    case "pull":
      return flags.includes("--ff-only") &&
        !flags.some((flag) =>
          flag === "-r" || flag.startsWith("--rebase") ||
          flag === "--no-ff" || flag === "--squash"
        ) &&
        // From a remote, by name: not from a path to another repository.
        !/[/.:]/.test(positional[0] ?? "") &&
        (positional.length <= 1 ||
          (positional.length === 2 &&
            positional[1].replace(/^refs\/heads\//, "") === main));
  }
  return false;
}

/** Whether `ref` is a remote's copy of `main`, or the upstream. */
function upstream(ref: string, main: string): boolean {
  return ["@{u}", "@{upstream}"].includes(ref) ||
    new RegExp(`^(refs/remotes/)?[^/]+/${main}$`).test(ref);
}

/**
 * The git directory of the repository `dir` is in, and the directory it
 * shares with the repository's other worktrees, as git's files name them.
 */
function gitDirs(dir: string): { gitDir: string; common: string } | null {
  let at = dir;
  for (;;) {
    const dotGit = join(at, ".git");
    try {
      const info = statSync(dotGit);
      if (info.isDirectory()) return { gitDir: dotGit, common: dotGit };
      if (info.isFile()) {
        const line = /^gitdir:\s*(.+)$/m.exec(readFileSync(dotGit, "utf8"));
        if (!line) return null;
        const gitDir = resolve(at, line[1].trim());
        let common = gitDir;
        try {
          common = resolve(
            gitDir,
            readFileSync(join(gitDir, "commondir"), "utf8").trim(),
          );
        } catch {
          // No commondir: a repository of its own.
        }
        return { gitDir, common };
      }
    } catch {
      // Not here: look further up.
    }
    const parent = dirname(at);
    if (parent === at) return null;
    at = parent;
  }
}

/** Where a session's tools start, for a hook given no directory. */
export function hookCwd(input: { cwd?: unknown }, fallback: string): string {
  return typeof input.cwd === "string" && isAbsolute(input.cwd)
    ? input.cwd
    : fallback;
}

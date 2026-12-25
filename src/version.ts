/**
 * The version an open page compares itself against. A page that learns the
 * server now reports a different version reloads, so a restart onto new code
 * reaches every open tab without anyone refreshing. A common live-reload idea.
 */

/** A version that changes on every restart, for a checkout with no commit. */
export function processStartVersion(startedAt = new Date()): string {
  return `local-${startedAt.toISOString()}`;
}

/** The full commit a checkout is at, or null when git cannot say. */
export function headCommit(projectDir: string): string | null {
  try {
    const { success, stdout } = new Deno.Command("git", {
      args: ["-C", projectDir, "rev-parse", "HEAD"],
      stdout: "piped",
      stderr: "null",
    }).outputSync();
    return success && new TextDecoder().decode(stdout).trim() || null;
  } catch {
    return null;
  }
}

/** A checkout's commit, kept to hand: see `headWatch`. */
export interface HeadWatch {
  /** The commit as last read. Costs nothing. */
  commit(): string | null;
  /** Reads it again, off the event loop; resolves with what it is now. */
  refresh(): Promise<string | null>;
}

/**
 * The commit a checkout is at, read once now and again whenever `refresh`
 * is called, so that asking costs nothing in between.
 *
 * `headCommit` runs git and waits for it, which stops everything else helm
 * does meanwhile. The updater asks for the commit on every notification of
 * a session's, many times a second on a busy helm, and under load each
 * asking took tens of milliseconds (docs/perf.md, 2026-12-25). Whoever
 * watches the checkout (main.ts: git's own log of HEAD, and a timer behind
 * it) calls `refresh`.
 */
export function headWatch(projectDir: string): HeadWatch {
  let commit = headCommit(projectDir);
  let newest = 0;
  return {
    commit: () => commit,
    async refresh() {
      const mine = ++newest;
      let read: string | null = null;
      try {
        const { success, stdout } = await new Deno.Command("git", {
          args: ["-C", projectDir, "rev-parse", "HEAD"],
          stdin: "null",
          stdout: "piped",
          stderr: "null",
        }).output();
        read = success && new TextDecoder().decode(stdout).trim() || null;
      } catch {
        read = null;
      }
      // A slower, older read does not put back what a newer one found.
      if (mine === newest) commit = read;
      return commit;
    },
  };
}

/**
 * The commit plus the process start time. The start time is part of it
 * because `deno task dev` restarts onto uncommitted edits, which the commit
 * alone would not show.
 */
export function resolveVersion(
  commit: string | null,
  startedAt = new Date(),
): string {
  const local = processStartVersion(startedAt);
  return commit ? `${commit.slice(0, 7)}-${local}` : local;
}

/**
 * The version an open page compares itself against. A page that learns the
 * server now reports a different version reloads, so a restart onto new code
 * reaches every open tab without anyone refreshing. Same idea as the lib
 * dashboard's `version.ts`.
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

/**
 * The checkout's commit plus the process start time. The start time is part
 * of it because `deno task dev` restarts onto uncommitted edits, which the
 * commit alone would not show.
 */
export function resolveVersion(projectDir: string, startedAt = new Date()) {
  const local = processStartVersion(startedAt);
  const commit = headCommit(projectDir);
  return commit ? `${commit.slice(0, 7)}-${local}` : local;
}

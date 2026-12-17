/**
 * The real path of a directory helm shows, through any symlink: a repository
 * renamed with a link left at its old name is shown, listed and grouped
 * under its new one. Only what is shown: stored sessions keep the path they
 * were started in.
 */

/** How long a path's answer is kept: a link made since is seen soon. */
const KEEP_MS = 60_000;

const known = new Map<string, { real: string | null; at: number }>();

/** `path` with every symlink resolved, or null when it is not there. */
export function realDir(path: string, now = Date.now()): string | null {
  const kept = known.get(path);
  if (kept && now - kept.at < KEEP_MS) return kept.real;
  let real: string | null;
  try {
    real = Deno.realPathSync(path);
  } catch {
    real = null;
  }
  if (known.size > 5000) known.clear();
  known.set(path, { real, at: now });
  return real;
}

/** `path`'s real path, or `path` as it is when it is not there. */
export function shownDir(path: string): string {
  return realDir(path) ?? path;
}

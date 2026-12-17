/**
 * Where the new-session form opens: the directory of the last session the
 * user started from it, with whether that one had a new worktree. Sessions
 * agents start, and every other way a session begins, leave it alone, so it
 * is the user's own last choice and not wherever work happened last.
 */

const KEY = "helm.lastDirectory";

type Storage = Pick<globalThis.Storage, "getItem" | "setItem">;

export interface LastDirectory {
  /** The directory picked on the form: the repository, for a worktree. */
  cwd: string;
  /** Whether "New worktree" was ticked, where the form offered it. */
  worktree?: boolean;
}

/**
 * The last choice kept, or null where there is none or it is unreadable. A
 * path among `aliases` (an old name now a symlink) comes back as the real
 * path it stands for.
 */
export function readLastDirectory(
  storage: Storage | null,
  aliases: Record<string, string> = {},
): LastDirectory | null {
  try {
    const saved = JSON.parse(storage?.getItem(KEY) ?? "null");
    if (typeof saved?.cwd !== "string" || saved.cwd.trim() === "") return null;
    return {
      cwd: Object.hasOwn(aliases, saved.cwd) ? aliases[saved.cwd] : saved.cwd,
      ...(typeof saved.worktree === "boolean"
        ? { worktree: saved.worktree }
        : {}),
    };
  } catch {
    return null;
  }
}

export function writeLastDirectory(
  storage: Storage | null,
  last: LastDirectory,
): void {
  if (last.cwd.trim() === "") return;
  try {
    storage?.setItem(KEY, JSON.stringify(last));
  } catch {
    // Storage refused: the form opens as it did before.
  }
}

/**
 * The directory the form opens on: the user's last choice, else the open
 * session's repository, else none (the form then takes its first folder).
 */
export function openingDirectory(
  last: LastDirectory | null,
  openSessionRepo: string | null,
): string | null {
  return last?.cwd ?? openSessionRepo;
}

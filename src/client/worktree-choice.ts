import type { DirectoryInfo } from "../host/types.ts";

/**
 * Whether "New worktree" is ticked on the new-session form: always in helm's
 * own checkout; else as the user ticked it for this directory, or as a
 * template set it; else the repository's default (`worktreeDefault`).
 */
export function worktreeTicked(
  info: Pick<DirectoryInfo, "helm" | "worktreeDefault">,
  saved: unknown,
): boolean {
  if (info.helm) return true;
  return typeof saved === "boolean" ? saved : info.worktreeDefault;
}

/**
 * What the form remembers of the switch with the last directory: only a
 * choice against the repository's default, so the default, as the user sets
 * it, holds the next time. Undefined: nothing to remember.
 */
export function rememberedWorktree(
  info: Pick<DirectoryInfo, "repoRoot" | "helm" | "worktreeDefault"> | null,
  ticked: boolean,
): boolean | undefined {
  if (!info?.repoRoot || info.helm) return undefined;
  return ticked !== info.worktreeDefault ? ticked : undefined;
}

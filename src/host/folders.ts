/**
 * Help with the new-session form's typed directory: the folders a path being
 * typed could go on to, or near matches for one that is not there, and the
 * Mac's own folder dialog for when typing is the wrong tool.
 */

import { basename, dirname, isAbsolute, join } from "node:path";
import { expandHome } from "../config.ts";

/** Folders suggested at once: enough to choose from, few enough to read. */
export const FOLDER_SUGGESTIONS = 8;

/**
 * The folders `typed` could mean, spelled as typed (a leading `~` stays).
 * Ending in `/`, the folders in it; otherwise those beside it whose names
 * start with its last part, then those whose names hold it, then those a
 * typo or two away. A typed folder that is there also offers what is in it.
 * Hidden folders only when the last part starts with a dot.
 */
export function folderSuggestions(
  typed: string,
  limit = FOLDER_SUGGESTIONS,
): string[] {
  let raw = typed.trim();
  if (raw === "~") raw = "~/";
  if (!raw || !isAbsolute(expandHome(raw))) return [];
  const open = raw.endsWith("/");
  const parent = open ? raw.replace(/\/+$/, "") : dirname(raw);
  const base = open ? "" : basename(raw);
  const spell = (name: string) =>
    parent === "" || parent === "/" ? `/${name}` : `${parent}/${name}`;
  const wanted = base.toLowerCase();
  const names = subfolders(expandHome(parent || "/"))
    .filter((name) => !name.startsWith(".") || base.startsWith("."));
  const starts: string[] = [];
  const holds: string[] = [];
  const near: [string, number][] = [];
  for (const name of names) {
    const lower = name.toLowerCase();
    if (name === base) continue;
    if (lower.startsWith(wanted)) starts.push(name);
    else if (wanted.length >= 2 && lower.includes(wanted)) holds.push(name);
    else if (wanted.length >= 4) {
      const distance = editDistance(wanted, lower);
      if (distance <= (wanted.length >= 8 ? 2 : 1)) near.push([name, distance]);
    }
  }
  const byName = (a: string, b: string) => a.localeCompare(b);
  const inside = !open && base && names.includes(base)
    ? subfolders(expandHome(raw)).filter((name) => !name.startsWith("."))
      .sort(byName).map((name) => `${raw}/${name}`)
    : [];
  return [
    // The shortest first: what was typed is most of it.
    ...starts.sort((a, b) => (base ? a.length - b.length : 0) || byName(a, b))
      .map(spell),
    ...holds.sort(byName).map(spell),
    ...near.sort((a, b) => a[1] - b[1] || byName(a[0], b[0]))
      .map(([name]) => spell(name)),
    ...inside,
  ].slice(0, limit);
}

/** The names of the folders in `dir`, a link to one included. */
function subfolders(dir: string): string[] {
  try {
    return [...Deno.readDirSync(dir)].filter((entry) => {
      if (entry.isDirectory) return true;
      if (!entry.isSymlink) return false;
      try {
        return Deno.statSync(join(dir, entry.name)).isDirectory;
      } catch {
        return false;
      }
    }).map((entry) => entry.name);
  } catch {
    return [];
  }
}

/** Levenshtein distance: the single-character edits from `a` to `b`. */
export function editDistance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) {
      next[j] = Math.min(
        row[j] + 1,
        next[j - 1] + 1,
        row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    row = next;
  }
  return row[b.length];
}

/**
 * The Mac's own folder dialog, brought to the front, opened at `near` when
 * that is a folder. The chosen folder's path is printed; cancelling fails.
 */
export const FOLDER_DIALOG = [
  "osascript",
  "-e",
  "on run argv",
  "-e",
  "activate",
  "-e",
  'set question to "Choose the folder for the new session"',
  "-e",
  "if (count of argv) > 0 then",
  "-e",
  "return POSIX path of (choose folder with prompt question default location " +
  "(POSIX file (item 1 of argv)))",
  "-e",
  "end if",
  "-e",
  "return POSIX path of (choose folder with prompt question)",
  "-e",
  "end run",
];

/**
 * Runs the folder dialog (`command`, with `near` after it when that is a
 * folder) and gives the folder chosen, or null when the user cancelled or
 * the dialog could not open.
 */
export async function chooseFolder(
  command: readonly string[],
  near?: string,
): Promise<string | null> {
  const [program, ...args] = command;
  const start = near ? expandHome(near.trim()) : "";
  let isFolder = false;
  try {
    isFolder = isAbsolute(start) && Deno.statSync(start).isDirectory;
  } catch {
    isFolder = false;
  }
  try {
    const { success, stdout } = await new Deno.Command(program, {
      args: isFolder ? [...args, start] : args,
      stdin: "null",
      stdout: "piped",
      stderr: "null",
    }).output();
    if (!success) return null;
    const path = new TextDecoder().decode(stdout).trim();
    if (!path) return null;
    return path === "/" ? path : path.replace(/\/+$/, "");
  } catch {
    return null;
  }
}

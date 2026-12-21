/**
 * helm's tracked files stay generic: nothing in them names the owner's own
 * projects, repositories, people, accounts or machines (CLAUDE.md, "Working
 * here"). Those live in local config only.
 *
 * The list of strings to look for is itself personal, so it is not tracked:
 * one per line (`#` starts a comment) in `.personal-strings` at the root of
 * this checkout or of the primary checkout it is a worktree of, or in the
 * file `HELM_PERSONAL_STRINGS` names. Each is matched as a whole word, in any
 * case. Without a list, only the home directory's path is looked for.
 * `LICENSE` is left out: a copyright line has to name its holder.
 */

import { assertEquals } from "@std/assert";
import { dirname, isAbsolute, join, resolve } from "node:path";

const root = resolve(dirname(new URL(import.meta.url).pathname), "..");

async function git(...args: string[]): Promise<string> {
  const { stdout } = await new Deno.Command("git", {
    args: ["-C", root, ...args],
    stdout: "piped",
    stderr: "null",
  }).output();
  return new TextDecoder().decode(stdout);
}

function readList(path: string): string[] | null {
  try {
    return Deno.readTextFileSync(path).split("\n")
      .map((line) => line.replace(/#.*/, "").trim())
      .filter(Boolean);
  } catch {
    return null;
  }
}

async function personalStrings(): Promise<string[]> {
  const named = Deno.env.get("HELM_PERSONAL_STRINGS");
  const common = (await git("rev-parse", "--git-common-dir")).trim();
  const primary = common
    ? dirname(isAbsolute(common) ? common : join(root, common))
    : root;
  const list = (named ? readList(named) : null) ??
    readList(join(root, ".personal-strings")) ??
    readList(join(primary, ".personal-strings")) ?? [];
  const home = Deno.env.get("HOME");
  return home && home.split("/").filter(Boolean).length >= 2
    ? [...list, home]
    : list;
}

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

Deno.test("tracked files name nothing personal", async () => {
  const strings = await personalStrings();
  if (strings.length === 0) return;
  const pattern = new RegExp(
    `(?<![\\w-])(?:${strings.map(escape).join("|")})(?![\\w-])`,
    "i",
  );
  const files = (await git("ls-files", "-z")).split("\0").filter(Boolean);
  const found: string[] = [];
  for (const file of files) {
    if (file === "LICENSE") continue;
    let text: string;
    try {
      text = Deno.readTextFileSync(join(root, file));
    } catch {
      continue; // Deleted in the working tree, or not text.
    }
    for (const [index, line] of text.split("\n").entries()) {
      if (pattern.test(line)) {
        found.push(`${file}:${index + 1}: ${line.trim()}`);
      }
    }
  }
  assertEquals(found, [], "personal strings in tracked files");
});

/**
 * A file helm serves for an HTML page an agent's message names
 * (`html-files.ts`): the page itself and what it loads beside it.
 *
 * The rule, with symlinks resolved and `..` refused before anything is read:
 *
 * 1. A file of a web type (`webFileType`) inside a directory the session
 *    works in: the same roots as its images (`local-images.ts`).
 * 2. Under a temporary directory (/tmp, macOS's /private/tmp, $TMPDIR),
 *    where agents leave previews: a file inside the directory of an HTML
 *    file the session's own messages named, as long as that directory is not
 *    the temporary directory itself; there, only the named file. So a
 *    message naming `/tmp/demo/index.html` opens `/tmp/demo/` and below,
 *    and never the rest of /tmp.
 *
 * Anything else is as if it were not there.
 */

import { tmpdir } from "node:os";
import { dirname, isAbsolute, normalize, relative } from "node:path";
import { webFileType } from "./html-files.ts";

/** The largest file served: a page and its assets are far smaller. */
export const MAX_LOCAL_FILE = 50 * 1024 * 1024;

/** A path with links resolved, or undefined if it is not there. */
function real(path: string): string | undefined {
  try {
    return Deno.realPathSync(path);
  } catch {
    return undefined;
  }
}

/** `path` is `root` or under it. Both resolved, or both lexical. */
function inside(path: string, root: string): boolean {
  const rel = relative(root, path);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

/** The temporary directories, as written (not resolved). */
export function tmpRoots(): string[] {
  const roots = ["/tmp", "/private/tmp", tmpdir()]
    .map((root) => root.replace(/\/+$/, ""))
    .filter((root) => root !== "" && isAbsolute(root));
  return [...new Set(roots)];
}

export interface LocalFileScope {
  /** The directories the session works in. */
  roots: string[];
  /** The temporary directories (`tmpRoots`). */
  tmp: string[];
  /**
   * The absolute HTML paths the session's own messages name, among those
   * messages whose text contains `needle`.
   */
  named(needle: string): string[];
}

/** Whether the scope lets `path` (lexical) be served as `resolved`. */
function allowed(path: string, resolved: string, scope: LocalFileScope) {
  const roots = scope.roots.flatMap((root) => {
    const dir = isAbsolute(root) ? real(root) : undefined;
    return dir ? [dir] : [];
  });
  if (roots.some((root) => inside(resolved, root))) return true;
  for (const tmp of scope.tmp) {
    if (path === tmp || !inside(path, tmp)) continue;
    const tmpReal = real(tmp);
    if (!tmpReal) continue;
    // Right in the temporary directory: only a page named itself.
    if (dirname(path) === tmp) {
      if (scope.named(path).includes(path) && inside(resolved, tmpReal)) {
        return true;
      }
      continue;
    }
    // Deeper: the tree of a page named in a directory on the way up.
    for (let dir = dirname(path); dir !== tmp; dir = dirname(dir)) {
      const pages = scope.named(`${dir}/`);
      if (!pages.some((page) => dirname(page) === dir)) continue;
      const dirReal = real(dir);
      if (dirReal && inside(dirReal, tmpReal) && inside(resolved, dirReal)) {
        return true;
      }
    }
  }
  return false;
}

export function readLocalFile(
  path: string,
  scope: LocalFileScope,
  maxBytes = MAX_LOCAL_FILE,
): { data: Uint8Array<ArrayBuffer>; type: string } | undefined {
  if (!isAbsolute(path) || normalize(path) !== path) return undefined;
  if (path.split("/").includes("..") || !webFileType(path)) return undefined;
  const resolved = real(path);
  if (!resolved) return undefined;
  // A link named like a page must lead to a file of a web type.
  const type = webFileType(resolved);
  if (!type) return undefined;
  if (!allowed(path, resolved, scope)) return undefined;
  try {
    const info = Deno.statSync(resolved);
    if (!info.isFile || info.size > maxBytes) return undefined;
    const data = new Uint8Array(Deno.readFileSync(resolved));
    // It may have grown between the two.
    if (data.byteLength > maxBytes) return undefined;
    return { data, type };
  } catch {
    return undefined;
  }
}

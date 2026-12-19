/**
 * A file helm serves for an HTML page an agent's message names
 * (`html-files.ts`): the page itself and what it loads beside it.
 *
 * The rule, one for everywhere: a file of a web type (`webFileType`) inside
 * the directory of an HTML page the session's own messages named, where
 * that directory is
 *
 * - inside a directory the session works in (the roots its images come
 *   from), or
 * - strictly inside a temporary directory (/tmp, macOS's /private/tmp,
 *   $TMPDIR), where agents leave previews, and not a link itself. A page
 *   right in the temporary directory opens alone, never the rest of it.
 *
 * So a message naming `/tmp/demo/index.html` opens `/tmp/demo/` and below,
 * and one naming `<repo>/docs/report.html` opens `<repo>/docs/` and below:
 * not the rest of the repository. No path segment may start with a dot (a
 * `.git`, a `.env.js`). Symlinks are resolved, and must stay inside; `..` is
 * refused before anything is read.
 *
 * Why so narrow: the page runs scripts and may load from the network, and a
 * script it loads cross-origin (`<script src>`) runs in its page, so what is
 * served is what a hostile page could carry off. Agents' text is untrusted.
 */

import { tmpdir } from "node:os";
import { dirname, isAbsolute, normalize, relative } from "node:path";
import { webFileType } from "./html-files.ts";

/** The largest file served: a page and its assets are far smaller. */
export const MAX_LOCAL_FILE = 20 * 1024 * 1024;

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

/** `path` is under `root`, and not `root` itself. */
function strictlyInside(path: string, root: string): boolean {
  return path !== root && inside(path, root);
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
  /** The absolute HTML paths the session's own messages name. */
  pages: ReadonlySet<string>;
}

/** Whether `path` is a link. */
function isLink(path: string): boolean {
  try {
    return Deno.lstatSync(path).isSymlink;
  } catch {
    return true;
  }
}

/**
 * Whether the scope lets `path` (lexical) be served as `resolved`: some
 * named page's directory holds it, and that directory may be opened.
 */
function allowed(path: string, resolved: string, scope: LocalFileScope) {
  const roots = scope.roots.flatMap((root) => {
    const dir = isAbsolute(root) ? real(root) : undefined;
    return dir ? [dir] : [];
  });
  const tmps = scope.tmp.flatMap((tmp) => {
    const dir = real(tmp);
    return dir ? [{ tmp, real: dir }] : [];
  });
  for (const page of scope.pages) {
    if (!isAbsolute(page) || normalize(page) !== page) continue;
    const dir = dirname(page);
    if (!inside(path, dir)) continue;
    const dirReal = real(dir);
    if (!dirReal || !inside(resolved, dirReal)) continue;
    if (roots.some((root) => inside(dirReal, root))) return true;
    for (const { tmp, real: tmpReal } of tmps) {
      if (!inside(dir, tmp) && !inside(dirReal, tmpReal)) continue;
      // Right in the temporary directory: the page alone.
      if (dir === tmp || dirReal === tmpReal) {
        if (path === page && dirname(resolved) === tmpReal) return true;
        continue;
      }
      if (strictlyInside(dirReal, tmpReal) && !isLink(dir)) return true;
    }
  }
  return false;
}

export async function readLocalFile(
  path: string,
  scope: LocalFileScope,
  maxBytes = MAX_LOCAL_FILE,
): Promise<{ data: Uint8Array<ArrayBuffer>; type: string } | undefined> {
  if (!isAbsolute(path) || normalize(path) !== path) return undefined;
  const segments = path.split("/").slice(1);
  if (segments.some((segment) => segment.startsWith("."))) return undefined;
  if (!webFileType(path)) return undefined;
  const resolved = real(path);
  if (!resolved) return undefined;
  // A link named like a page must lead to a file of a web type.
  const type = webFileType(resolved);
  if (!type) return undefined;
  if (!allowed(path, resolved, scope)) return undefined;
  try {
    const info = await Deno.stat(resolved);
    if (!info.isFile || info.size > maxBytes) return undefined;
    const data = new Uint8Array(await Deno.readFile(resolved));
    // It may have grown between the two.
    if (data.byteLength > maxBytes) return undefined;
    return { data, type };
  } catch {
    return undefined;
  }
}

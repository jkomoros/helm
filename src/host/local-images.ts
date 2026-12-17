/**
 * An image an agent's message names by its path, for the page to show. The
 * page asks by session: helm serves the file only if it is an image, not too
 * big, and, symlinks resolved, inside a directory that session works in, or
 * helm's own attachments. Anything else is as if it were not there.
 */

import { isAbsolute, relative } from "node:path";
import { localImageType } from "./images.ts";

/** The largest image served: a screenshot is far smaller. */
export const MAX_LOCAL_IMAGE = 20 * 1024 * 1024;

/** A path with links resolved, or undefined if it is not there. */
function real(path: string): string | undefined {
  try {
    return Deno.realPathSync(path);
  } catch {
    return undefined;
  }
}

/** `path` is `root` or under it. Both resolved already. */
function inside(path: string, root: string): boolean {
  const rel = relative(root, path);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

export function readLocalImage(
  path: string,
  roots: string[],
  maxBytes = MAX_LOCAL_IMAGE,
): { data: Uint8Array<ArrayBuffer>; type: string } | undefined {
  if (!isAbsolute(path) || !localImageType(path)) return undefined;
  const resolved = real(path);
  if (!resolved) return undefined;
  // A link named like an image must lead to one.
  const type = localImageType(resolved);
  if (!type) return undefined;
  const allowed = roots.flatMap((root) => {
    const dir = isAbsolute(root) ? real(root) : undefined;
    return dir ? [dir] : [];
  });
  if (!allowed.some((root) => inside(resolved, root))) return undefined;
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

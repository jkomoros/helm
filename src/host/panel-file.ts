/**
 * A panel's page or data given as a file's path in place of inline text
 * (`docs/agent-panels.md`, Steps 9 and 11): a tool wrote it, and the agent
 * need not emit every byte of it. helm reads the file when the tool is
 * called, and an open panel's again each time its page is served. Nothing
 * watches the file.
 *
 * The file is where panel media may be (`placeInRoots` in `panel-media.ts`):
 * inside the directory the session works in, or its repository, with links
 * resolved. The error says which rule failed, for the agent to read.
 */

import { isAbsolute, relative, resolve } from "node:path";
import { placeInRoots } from "./panel-media.ts";

/**
 * The whole path of `page`, a page a live panel's page asked to go to, if
 * it names an .html file under `root` (the directory of the panel's own
 * page) as written. Whether it is there, and where its links lead, is for
 * `readPanelFile` with `within: root`.
 */
export function panelPagePath(root: string, page: string): string | undefined {
  if (
    page === "" || page.includes("\0") || page.includes("\\") ||
    isAbsolute(page) || !page.endsWith(".html")
  ) return undefined;
  const path = resolve(root, page);
  const rel = relative(root, path);
  return rel === "" || rel.startsWith("..") || isAbsolute(rel)
    ? undefined
    : path;
}

/**
 * The text of the file `path` names; throws with why not. With `within`,
 * the file must also be inside that directory, links resolved.
 */
export async function readPanelFile(
  path: string,
  cwd: string,
  roots: string[],
  maxBytes: number,
  within?: string,
): Promise<string> {
  const no = (why: string) => new Error(`${path}: ${why}`);
  const placed = await placeInRoots(path, cwd, roots);
  if (within !== undefined && "path" in placed) {
    const under = await placeInRoots(path, cwd, [within]);
    if (!("path" in under)) throw no("the file is outside the panel's root.");
  }
  if (!("path" in placed)) {
    throw no(
      {
        outside: "the path is outside your working directory and repository.",
        missing: "no such file.",
        link: "a link in the path leads outside your working directory and " +
          "repository.",
      }[placed.not],
    );
  }
  let file: Deno.FsFile;
  try {
    file = await Deno.open(placed.path, { read: true });
  } catch {
    throw no("the file cannot be read.");
  }
  let bytes: Uint8Array;
  try {
    const info = await file.stat();
    if (!info.isFile) throw no("not a regular file.");
    if (info.size > maxBytes) {
      throw no(`the file is larger than ${maxBytes / 1024} KB.`);
    }
    // One more than allowed, in case it grew since.
    bytes = new Uint8Array(maxBytes + 1);
    let filled = 0;
    while (filled < bytes.length) {
      const read = await file.read(bytes.subarray(filled));
      if (read === null) break;
      filled += read;
    }
    if (filled > maxBytes) {
      throw no(`the file is larger than ${maxBytes / 1024} KB.`);
    }
    bytes = bytes.subarray(0, filled);
  } finally {
    file.close();
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw no("the file is not UTF-8 text.");
  }
}

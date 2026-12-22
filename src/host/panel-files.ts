/**
 * Files a panel's page may read: the ones its agent declared for it
 * (`files` on the panel tools), for a page that must parse what it shows,
 * such as a 3D model (`docs/rich-views.md`, layer 1). Media a page only
 * shows is `panel-media.ts`'s; this is the readable sibling, served to that
 * panel alone (`src/web/panel-files.ts`).
 *
 * The rule, checked when the agent declares and again on every read:
 *
 * - the path is under an entry the agent declared for the panel, as written;
 * - with links resolved, it is inside the session's roots (`placeInRoots`)
 *   and inside the entry it was declared under;
 * - no segment of it, as written or resolved, starts with a dot, so no
 *   `.env`, `.git`, `.ssh` or profile directory is ever read;
 * - its name is of a kind on the list below, and where the kind has a mark
 *   in its first bytes, the bytes carry it.
 *
 * Anything else is as if it were not there, and a path not under an entry
 * as written is refused before the disk is touched.
 */

import { isAbsolute, normalize, relative, resolve } from "node:path";
import { type PanelMediaFile, placeInRoots } from "./panel-media.ts";

/** The most entries one panel may declare. */
export const PANEL_FILES_MAX = 50;

/** A kind of file a page may read: its type, and its mark if it has one. */
interface FileKind {
  type: string;
  mark?: (head: Uint8Array) => boolean;
}

const startsWith = (head: Uint8Array, text: string) =>
  [...text].every((char, index) => head[index] === char.charCodeAt(0));

/**
 * The model formats a viewer reads, the textures beside them, and the
 * code, styles, fonts and data of a viewer the agent brings. Text formats
 * and STL (binary or text, with no reliable mark) go by name; GLB, PLY,
 * 3MF, images and fonts must carry their mark.
 */
const KINDS: Record<string, FileKind> = {
  stl: { type: "model/stl" },
  obj: { type: "model/obj" },
  mtl: { type: "model/mtl" },
  ply: { type: "application/octet-stream", mark: (h) => startsWith(h, "ply") },
  glb: { type: "model/gltf-binary", mark: (h) => startsWith(h, "glTF") },
  gltf: { type: "model/gltf+json" },
  bin: { type: "application/octet-stream" },
  "3mf": { type: "model/3mf", mark: (h) => startsWith(h, "PK\x03\x04") },
  gcode: { type: "text/plain; charset=utf-8" },
  gco: { type: "text/plain; charset=utf-8" },
  pcd: { type: "application/octet-stream" },
  // The textures a glTF or an OBJ's materials name beside them.
  png: { type: "image/png", mark: (h) => startsWith(h, "\x89PNG") },
  jpg: { type: "image/jpeg", mark: (h) => startsWith(h, "\xff\xd8\xff") },
  jpeg: { type: "image/jpeg", mark: (h) => startsWith(h, "\xff\xd8\xff") },
  webp: {
    type: "image/webp",
    mark: (h) => startsWith(h, "RIFF") && startsWith(h.subarray(8), "WEBP"),
  },
  // A viewer the agent brings: its code, its styles and fonts, its data
  // (docs/rich-views.md, slice 4). As every kind here, only what was
  // declared, and the agent could read all of it already.
  js: { type: "text/javascript; charset=utf-8" },
  mjs: { type: "text/javascript; charset=utf-8" },
  css: { type: "text/css; charset=utf-8" },
  json: { type: "application/json" },
  geojson: { type: "application/geo+json" },
  csv: { type: "text/csv; charset=utf-8" },
  tsv: { type: "text/tab-separated-values; charset=utf-8" },
  txt: { type: "text/plain; charset=utf-8" },
  woff: { type: "font/woff", mark: (h) => startsWith(h, "wOFF") },
  woff2: { type: "font/woff2", mark: (h) => startsWith(h, "wOF2") },
};

/** The kind a file's name says it is, if a page may read that kind. */
export function panelFileKind(path: string): FileKind | undefined {
  const ext = extensionOf(path);
  return ext === undefined ? undefined : KINDS[ext];
}

function extensionOf(path: string): string | undefined {
  const base = path.split("/").at(-1) ?? "";
  const dot = base.lastIndexOf(".");
  return dot <= 0 ? undefined : base.slice(dot + 1).toLowerCase();
}

/**
 * The kinds a model and what it names beside it are: what helm's own
 * viewer of a model in a message reads (`model-paths.ts`). No code, styles
 * or data: that viewer runs nothing of the agent's.
 */
export const MODEL_KINDS: ReadonlySet<string> = new Set([
  "stl",
  "obj",
  "mtl",
  "ply",
  "glb",
  "gltf",
  "bin",
  "3mf",
  "gcode",
  "gco",
  "pcd",
  "png",
  "jpg",
  "jpeg",
  "webp",
]);

/** Some segment of the path starts with a dot (`.env`, `.ssh`, `..`). */
export function hasDotSegment(path: string): boolean {
  return path.split("/").some((segment) => segment.startsWith("."));
}

/** `path` is `root` or under it. Both resolved, or both as written. */
function inside(path: string, root: string): boolean {
  const rel = relative(root, path);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

/**
 * Checks what an agent declares for a panel and gives it back whole and
 * normalized, as written; throws with why not, for the agent to read. Each
 * entry is a file or a directory, whole or taken from `cwd`, inside the
 * session's roots.
 */
export async function declarePanelFiles(
  entries: unknown,
  cwd: string,
  roots: string[],
): Promise<string[]> {
  if (!Array.isArray(entries)) {
    throw new Error("files must be a list of paths.");
  }
  if (entries.length > PANEL_FILES_MAX) {
    throw new Error(`files names more than ${PANEL_FILES_MAX} paths.`);
  }
  const declared: string[] = [];
  for (const entry of entries) {
    if (typeof entry !== "string" || entry.trim() === "") {
      throw new Error("Each of files must be a path.");
    }
    // Before normalize, which would fold a `..` away.
    if (hasDotSegment(entry.trim())) {
      throw new Error(
        `${entry}: no part of a path may start with a dot (a .env, a .git, ` +
          "..), so it is not shared with the page.",
      );
    }
    const named = normalize(resolve(cwd, entry.trim()));
    const placed = await placeInRoots(named, cwd, roots);
    if (!("path" in placed)) {
      throw new Error(
        placed.not === "outside"
          ? `${entry} is outside your working directory and repository.`
          : placed.not === "link"
          ? `${entry} is a link that leads outside your working directory ` +
            "and repository."
          : `${entry}: no such file or directory.`,
      );
    }
    if (hasDotSegment(placed.path)) {
      throw new Error(
        `${entry} leads to a path with a part that starts ` +
          "with a dot, so it is not shared with the page.",
      );
    }
    if (!declared.includes(named)) declared.push(named);
  }
  return declared;
}

/** A path with links resolved, or undefined if it is not there. */
async function real(path: string): Promise<string | undefined> {
  try {
    return await Deno.realPath(path);
  } catch {
    return undefined;
  }
}

/**
 * Opens the file `path` names for a panel's page, if the rule above lets
 * it be read. A relative path is taken from `cwd`. `kinds`, when given,
 * narrows the kinds read to those extensions. The caller closes it.
 */
export async function openPanelFile(
  path: string,
  cwd: string,
  roots: string[],
  declared: readonly string[],
  kinds?: ReadonlySet<string>,
): Promise<PanelMediaFile | undefined> {
  if (path === "" || path.includes("\0") || hasDotSegment(path)) {
    return undefined;
  }
  if (!isAbsolute(cwd)) return undefined;
  const named = normalize(resolve(cwd, path));
  const kind = panelFileKind(named);
  if (!kind) return undefined;
  if (kinds && !kinds.has(extensionOf(named)!)) return undefined;
  // Before the disk is asked about the path itself.
  const entries = declared.filter((entry) => inside(named, entry));
  if (entries.length === 0) return undefined;
  const placed = await placeInRoots(named, cwd, roots);
  if (!("path" in placed) || hasDotSegment(placed.path)) return undefined;
  const resolvedEntries = await Promise.all(entries.map(real));
  if (
    !resolvedEntries.some((entry) =>
      entry !== undefined && inside(placed.path, entry)
    )
  ) return undefined;
  let file: Deno.FsFile;
  try {
    file = await Deno.open(placed.path, { read: true });
  } catch {
    return undefined;
  }
  try {
    const info = await file.stat();
    if (!info.isFile) throw new Error("not a file");
    if (kind.mark) {
      const head = new Uint8Array(12);
      let filled = 0;
      while (filled < head.length) {
        const read = await file.read(head.subarray(filled));
        if (read === null) break;
        filled += read;
      }
      if (!kind.mark(head.subarray(0, filled))) throw new Error("no mark");
    }
    return {
      file,
      size: info.size,
      type: kind.type,
      mtime: info.mtime?.getTime(),
    };
  } catch {
    file.close();
    return undefined;
  }
}

/**
 * A media file a panel's page shows by its path (`docs/agent-panels.md`,
 * Step 6): a video, a sound or an image in the directory the panel's session
 * works in, or its repository. Too big to inline in the page, so helm serves
 * it, to that panel alone (`src/web/panel-media.ts`).
 *
 * The rule: the path, with links resolved, is inside one of the roots, and
 * the file's own first bytes say it is media of a kind on the list below.
 * The name decides nothing by itself, so an HTML file or an SVG named
 * `take.mp4` is not served: nothing here can run as script. Anything else is
 * as if it were not there, and the caller answers the same for all of it.
 *
 * A path that is not inside a root as written is refused before the disk is
 * touched, so asking tells nothing of what exists elsewhere. The one way a
 * path inside a root leads out is a link the agent itself put there.
 */

import { isAbsolute, normalize, relative, resolve } from "node:path";

/** An open media file. Whoever is given it closes `file`. */
export interface PanelMediaFile {
  file: Deno.FsFile;
  size: number;
  type: string;
  /**
   * When the file was last written, in ms since the epoch, where the system
   * says: how old a feed's frame really is (`docs/agent-panels.md`, live).
   */
  mtime?: number;
}

/** A path with links resolved, or undefined if it is not there. */
async function real(path: string): Promise<string | undefined> {
  try {
    return await Deno.realPath(path);
  } catch {
    return undefined;
  }
}

/** `path` is `root` or under it. Both resolved, or both as written. */
function inside(path: string, root: string): boolean {
  const rel = relative(root, path);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

const ascii = (bytes: Uint8Array, from: number, to: number) =>
  String.fromCharCode(...bytes.subarray(from, to));

const starts = (bytes: Uint8Array, ...magic: number[]) =>
  magic.every((byte, index) => bytes[index] === byte);

/**
 * The content type of a media file, from its first bytes; undefined for
 * anything not on the list. The name only chooses between types the bytes
 * already allow (sound or picture in one container), and backs the two
 * formats whose mark is too short to trust alone.
 */
export function sniffMedia(head: Uint8Array, name: string): string | undefined {
  const dot = name.lastIndexOf(".");
  const ext = dot < 0 ? "" : name.slice(dot + 1).toLowerCase();
  if (head.length < 12) return undefined;
  if (starts(head, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) {
    return "image/png";
  }
  if (starts(head, 0xff, 0xd8, 0xff)) return "image/jpeg";
  const six = ascii(head, 0, 6);
  if (six === "GIF87a" || six === "GIF89a") return "image/gif";
  const four = ascii(head, 0, 4);
  const next = ascii(head, 4, 8);
  const brand = ascii(head, 8, 12);
  if (four === "RIFF") {
    if (brand === "WEBP") return "image/webp";
    if (brand === "WAVE") return "audio/wav";
    return undefined;
  }
  if (next === "ftyp") {
    if (brand === "avif" || brand === "avis") return "image/avif";
    if (brand === "mif1" || brand === "msf1") {
      return ext === "avif" ? "image/avif" : undefined;
    }
    if (brand.startsWith("hei") || brand.startsWith("hev")) return undefined;
    if (brand === "M4A " || brand === "M4B " || ext === "m4a") {
      return "audio/mp4";
    }
    if (brand === "qt  ") return "video/quicktime";
    return "video/mp4";
  }
  // A QuickTime file older than `ftyp` opens with one of its atoms.
  if (ext === "mov" && ["moov", "mdat", "wide"].includes(next)) {
    return "video/quicktime";
  }
  if (starts(head, 0x1a, 0x45, 0xdf, 0xa3)) {
    return ext === "weba" || ext === "mka" ? "audio/webm" : "video/webm";
  }
  if (four === "OggS") return ext === "ogv" ? "video/ogg" : "audio/ogg";
  if (four === "fLaC") return "audio/flac";
  if (ascii(head, 0, 3) === "ID3") return "audio/mpeg";
  // Two bytes of frame sync are too few alone: the name must agree.
  if (ext === "mp3" && head[0] === 0xff && (head[1] & 0xe6) === 0xe2) {
    return "audio/mpeg";
  }
  if (ext === "aac" && head[0] === 0xff && (head[1] & 0xf6) === 0xf0) {
    return "audio/aac";
  }
  return undefined;
}

/** Where a path leads, or why it may not be read. */
export type Placed =
  | { path: string }
  /** `outside` as written, `missing`, or a `link` that leads out. */
  | { not: "outside" | "missing" | "link" };

/**
 * The real path of the file `path` names, if it is inside one of `roots`
 * with links resolved. A relative path is taken from `cwd`. Shared with a
 * panel's page read from a file (`panel-file.ts`).
 */
export async function placeInRoots(
  path: string,
  cwd: string,
  roots: string[],
): Promise<Placed> {
  if (path === "" || path.includes("\0")) return { not: "missing" };
  if (!isAbsolute(cwd)) return { not: "outside" };
  const named = isAbsolute(path) ? normalize(path) : resolve(cwd, path);
  const written = roots.filter((root) => isAbsolute(root)).map((root) =>
    normalize(root)
  );
  const resolvedRoots = (await Promise.all(written.map(real)))
    .filter((root): root is string => root !== undefined);
  // Before the disk is asked about the path itself.
  if (![...written, ...resolvedRoots].some((root) => inside(named, root))) {
    return { not: "outside" };
  }
  const resolved = await real(named);
  if (!resolved) return { not: "missing" };
  if (!resolvedRoots.some((root) => inside(resolved, root))) {
    return { not: "link" };
  }
  return { path: resolved };
}

/**
 * Opens the media file `path` names, if the rule above lets it be served.
 * A relative path is taken from `cwd`.
 */
export async function openPanelMedia(
  path: string,
  cwd: string,
  roots: string[],
): Promise<PanelMediaFile | undefined> {
  const placed = await placeInRoots(path, cwd, roots);
  if (!("path" in placed)) return undefined;
  const resolved = placed.path;
  let file: Deno.FsFile;
  try {
    file = await Deno.open(resolved, { read: true });
  } catch {
    return undefined;
  }
  try {
    const info = await file.stat();
    if (!info.isFile) throw new Error("not a file");
    const head = new Uint8Array(16);
    let filled = 0;
    while (filled < head.length) {
      const read = await file.read(head.subarray(filled));
      if (read === null) break;
      filled += read;
    }
    const type = sniffMedia(head.subarray(0, filled), resolved);
    if (!type) throw new Error("not media");
    return { file, size: info.size, type, mtime: info.mtime?.getTime() };
  } catch {
    file.close();
    return undefined;
  }
}

/**
 * Why a panel's media path would not be served, said for the agent and the
 * user: `missing`, `outside` the session's directories, a `link` that leads
 * out, or `not-media` (a file whose bytes are not on the list above), with
 * the whole path it was taken as. Undefined when it would be served.
 *
 * Only a panel's own page and its own agent are told, and only of a path
 * that page names: `outside` is decided before the disk is asked, and inside
 * the roots the agent can look for itself.
 */
export interface MediaRefusal {
  why: "missing" | "outside" | "link" | "not-media";
  /** The path as helm took it: a relative one, from the session's cwd. */
  path: string;
}

export async function refusePanelMedia(
  path: string,
  cwd: string,
  roots: string[],
): Promise<MediaRefusal | undefined> {
  const named = isAbsolute(path) || !isAbsolute(cwd)
    ? normalize(path)
    : resolve(cwd, path);
  const placed = await placeInRoots(path, cwd, roots);
  if (!("path" in placed)) return { why: placed.not, path: named };
  const media = await openPanelMedia(path, cwd, roots);
  if (!media) return { why: "not-media", path: named };
  media.file.close();
  return undefined;
}

/** A refusal in words: what the page shows, and the agent reads. */
export function mediaRefusalText(refusal: MediaRefusal): string {
  switch (refusal.why) {
    case "missing":
      return `not found: ${refusal.path}`;
    case "outside":
      return `not allowed (outside the session's directories): ${refusal.path}`;
    case "link":
      return `not allowed (a link that leads outside the session's ` +
        `directories): ${refusal.path}`;
    case "not-media":
      return `not an image, video or sound helm serves (PNG, JPEG, GIF, ` +
        `WebP, AVIF, MP4, WebM, MOV, MP3, WAV, OGG, FLAC, AAC): ${refusal.path}`;
  }
}

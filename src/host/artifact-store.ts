/**
 * The bytes of artifact versions (`docs/artifacts.md`), and reading the file
 * an artifact names under the rules its viewer serves it by.
 *
 * Bytes are kept once per content: `<dataDir>/artifacts/<sha256>`, so a page
 * named in ten messages unchanged costs one copy. The store's
 * `artifact_versions` says which session's artifact holds which bytes. They
 * are local to this Mac: the backup leaves them out.
 */

import { dirname, isAbsolute, join, normalize, resolve } from "node:path";
import { artifactKind } from "./artifacts.ts";
import { webFileType } from "./html-files.ts";
import { localImageType } from "./images.ts";
import type { ArtifactKind } from "./types.ts";

/** The largest file kept as a version. */
export const ARTIFACT_FILE_MAX = 20 * 1024 * 1024;

/** The bytes all versions may hold together, unless the config says. */
export const ARTIFACT_BYTES_DEFAULT = 2 * 1024 * 1024 * 1024;

/** The directory under the data directory that holds them. */
export const ARTIFACTS_DIR = "artifacts";

/** The SHA-256 of some bytes, in hex. */
export async function sha256(data: Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", data));
  return [...digest].map((byte) => byte.toString(16).padStart(2, "0")).join(
    "",
  );
}

/**
 * Bytes by their hash: files in a directory, or held in memory where helm
 * has no data directory (a test).
 */
export class ArtifactBlobs {
  #dir?: string;
  #memory = new Map<string, Uint8Array<ArrayBuffer>>();

  constructor(dir?: string) {
    this.#dir = dir;
  }

  #path(sha: string): string | undefined {
    if (!/^[0-9a-f]{64}$/.test(sha)) return undefined;
    return this.#dir && join(this.#dir, sha.slice(0, 2), sha);
  }

  /** Keeps the bytes; returns their hash. */
  async put(data: Uint8Array<ArrayBuffer>): Promise<string> {
    const sha = await sha256(data);
    const path = this.#path(sha);
    if (!path) {
      this.#memory.set(sha, data);
      return sha;
    }
    try {
      await Deno.stat(path);
      return sha;
    } catch {
      // Not kept yet.
    }
    await Deno.mkdir(dirname(path), { recursive: true });
    // Written beside and renamed, so a half-written file is never read.
    const partial = `${path}.${crypto.randomUUID()}.part`;
    await Deno.writeFile(partial, data);
    await Deno.rename(partial, path);
    return sha;
  }

  async get(sha: string): Promise<Uint8Array<ArrayBuffer> | undefined> {
    const path = this.#path(sha);
    if (!path) return this.#memory.get(sha);
    try {
      return new Uint8Array(await Deno.readFile(path));
    } catch {
      return undefined;
    }
  }

  /** The bytes, read at once: for a reader that cannot wait. */
  getSync(sha: string): Uint8Array<ArrayBuffer> | undefined {
    const path = this.#path(sha);
    if (!path) return this.#memory.get(sha);
    try {
      return new Uint8Array(Deno.readFileSync(path));
    } catch {
      return undefined;
    }
  }

  /** The kept file, open, for a reader that streams it in ranges. */
  async open(
    sha: string,
  ): Promise<{ file: Deno.FsFile; size: number } | undefined> {
    const path = this.#path(sha);
    if (!path) {
      const data = this.#memory.get(sha);
      if (!data) return undefined;
      // Held in memory (a test): handed over through a file of its own.
      const temp = await Deno.makeTempFile({ prefix: "helm-artifact-" });
      await Deno.writeFile(temp, data);
      const file = await Deno.open(temp, { read: true });
      await Deno.remove(temp);
      return { file, size: data.byteLength };
    }
    try {
      const file = await Deno.open(path, { read: true });
      return { file, size: (await file.stat()).size };
    } catch {
      return undefined;
    }
  }

  async delete(sha: string): Promise<void> {
    const path = this.#path(sha);
    if (!path) {
      this.#memory.delete(sha);
      return;
    }
    await Deno.remove(path).catch(() => {});
  }
}

/** A path with links resolved, or undefined if it is not there. */
function real(path: string): string | undefined {
  try {
    return Deno.realPathSync(path);
  } catch {
    return undefined;
  }
}

/** `path` is `root` or under it. */
function inside(path: string, root: string): boolean {
  return path === root ||
    path.startsWith(root.endsWith("/") ? root : `${root}/`);
}

/** The content type a version of this kind is served as. */
export function artifactType(kind: ArtifactKind, path: string): string {
  if (kind === "page") return "text/html; charset=utf-8";
  if (kind === "image") return localImageType(path) ?? "image/png";
  return webFileType(path) ?? "application/octet-stream";
}

/** A file an artifact names, read. */
export interface ArtifactFile {
  /** The whole path, as written. */
  path: string;
  kind: Exclude<ArtifactKind, "panel">;
  type: string;
  data: Uint8Array<ArrayBuffer>;
}

/**
 * Reads the file an artifact names: a page, an image or a model, by its
 * extension, inside the session's directories (a page also strictly inside
 * a temporary directory, as its viewer serves it), with no segment starting with a dot, links resolved
 * and staying inside, of at most `maxBytes`. Throws, saying why, where a
 * viewer would not serve it.
 */
export async function readArtifactFile(
  given: string,
  cwd: string,
  roots: readonly string[],
  tmp: readonly string[],
  maxBytes = ARTIFACT_FILE_MAX,
): Promise<ArtifactFile> {
  const path = isAbsolute(given) ? normalize(given) : resolve(cwd, given);
  if (path.split("/").slice(1).some((part) => part.startsWith("."))) {
    throw new Error(`${given}: no part of the path may start with a dot.`);
  }
  const kind = artifactKind(path);
  if (!kind || kind === "panel") {
    throw new Error(
      `${given}: an artifact is an HTML page, an image or a 3D model, by its ` +
        "extension.",
    );
  }
  const resolved = real(path);
  if (!resolved) throw new Error(`${given}: there is no such file.`);
  if (artifactKind(resolved) !== kind) {
    throw new Error(`${given}: a link must lead to a file of the same kind.`);
  }
  const places = roots.flatMap((root) => {
    const dir = isAbsolute(root) ? real(root) : undefined;
    return dir ? [{ dir, strict: false }] : [];
    // A temporary directory holds previews: pages, as `/local-files/` serves.
  }).concat((kind === "page" ? tmp : []).flatMap((root) => {
    const dir = real(root);
    return dir ? [{ dir, strict: true }] : [];
  }));
  const ok = places.some(({ dir, strict }) =>
    inside(resolved, dir) && (!strict || dirname(resolved) !== dir)
  );
  if (!ok) {
    throw new Error(
      `${given}: only a file in a directory you work in (a page also in a ` +
        "directory of its own under /tmp) can be an artifact.",
    );
  }
  const info = await Deno.stat(resolved);
  if (!info.isFile) throw new Error(`${given}: not a file.`);
  if (info.size > maxBytes) {
    throw new Error(
      `${given}: larger than ${Math.round(maxBytes / 1024 / 1024)} MB.`,
    );
  }
  const data = new Uint8Array(await Deno.readFile(resolved));
  if (data.byteLength > maxBytes) {
    throw new Error(`${given}: it grew past the limit while read.`);
  }
  return { path, kind, type: artifactType(kind, path), data };
}

/**
 * The segment that names a kept version inside a viewer's address:
 * `/dir/@helm-v12/page.html` is version 12 of `/dir/page.html`, and the
 * files the page loads beside it (`/dir/@helm-v12/style.css`) are read from
 * `/dir/` as they are now.
 */
const VERSION_SEGMENT = /^@helm-v(\d+)$/;

/** The address of a kept version of the file at `path`. */
export function versionPath(path: string, id: number): string {
  const at = path.lastIndexOf("/");
  return `${path.slice(0, at)}/@helm-v${id}${path.slice(at)}`;
}

/**
 * The version a viewer's path names, and the file on disk it stands for;
 * undefined if it names none. Only one such segment counts.
 */
export function parseVersionPath(
  path: string,
): { id: number; path: string } | undefined {
  const parts = path.split("/");
  const at = parts.findIndex((part) => VERSION_SEGMENT.test(part));
  if (at < 1) return undefined;
  const id = Number(VERSION_SEGMENT.exec(parts[at])![1]);
  const rest = [...parts.slice(0, at), ...parts.slice(at + 1)];
  if (rest.some((part) => VERSION_SEGMENT.test(part))) return undefined;
  return { id, path: rest.join("/") || "/" };
}

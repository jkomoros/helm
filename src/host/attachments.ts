/**
 * Files sent along with feedback or a message. They are written to the data
 * directory and the agent is told where, so it opens them with its own tools:
 * that works for any kind of file, for every provider, and still works after
 * the session is resumed or moved. A provider that takes images as input of
 * their own (Codex) is given the images that way as well.
 *
 * The page shows what was attached to a message from here too, by each
 * file's `ref`: its directory and name, and nothing above them.
 */

import { Buffer } from "node:buffer";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { imageType } from "./images.ts";
import type { AttachedFile, ProviderId } from "./types.ts";

/** A file as saved: where the agent finds it, and how the page names it. */
export interface SavedAttachment {
  /** The name it was attached under. */
  name: string;
  path: string;
  /** `<directory>/<file>` under `attachments/`, which the page asks for. */
  ref: string;
}

const REF =
  /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/(\d+-[\p{L}\p{N}._-]+)$/u;

/**
 * An attached image, for the page to show, by its `ref`. Nothing that is
 * not an image a browser draws, and nothing outside `attachments/`.
 */
export function readAttachedImage(
  dataDir: string,
  ref: string,
): { data: Uint8Array<ArrayBuffer>; type: string } | undefined {
  const match = REF.exec(ref);
  if (!match) return undefined;
  const type = imageType(match[2]);
  if (!type) return undefined;
  try {
    return {
      data: new Uint8Array(
        readFileSync(join(dataDir, "attachments", match[1], match[2])),
      ),
      type,
    };
  } catch {
    return undefined;
  }
}

/**
 * The lines that tell an agent what was attached. Claude opens a file with
 * its Read tool, images included; the others are told the paths.
 */
export function attachedNote(
  saved: SavedAttachment[],
  provider: ProviderId,
): string {
  const paths = saved.map((file) => file.path).join("\n");
  return provider === "claude"
    ? `[Attached, to open with your Read tool:\n${paths}]`
    : `[Attached, saved at:\n${paths}]`;
}

/**
 * A file name that is safe to create: the sender's, without anything that
 * could lead out of the directory or be mistaken for more than a name.
 */
export function safeName(name: string): string {
  const cleaned = name.split(/[\\/]/).at(-1)!
    .replace(/[^\p{L}\p{N}._-]+/gu, "-")
    .replace(/^[.-]+/, "");
  if (!cleaned) return "file";
  // The end is kept: it holds the extension.
  return cleaned.slice(-80);
}

/** Writes the files to a new directory of their own. */
export function saveAttachments(
  dataDir: string,
  files: AttachedFile[],
): SavedAttachment[] {
  const id = crypto.randomUUID();
  const dir = join(dataDir, "attachments", id);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return files.map((file, index) => {
    // Numbered because every pasted screenshot is called image.png.
    const saved = `${index + 1}-${safeName(file.name)}`;
    const path = join(dir, saved);
    writeFileSync(path, Buffer.from(file.data, "base64"), {
      mode: 0o600,
      flag: "wx",
    });
    return { name: file.name, path, ref: `${id}/${saved}` };
  });
}

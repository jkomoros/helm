/**
 * Files sent along with feedback. They are written to the data directory and
 * the agent is told where, so it opens them with its own tools: that works for
 * any kind of file, and still works after the session is resumed.
 */

import { Buffer } from "node:buffer";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AttachedFile } from "./types.ts";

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

/** Writes the files to a new directory of their own; returns their paths. */
export function saveAttachments(
  dataDir: string,
  files: AttachedFile[],
): string[] {
  const dir = join(dataDir, "attachments", crypto.randomUUID());
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return files.map((file, index) => {
    // Numbered because every pasted screenshot is called image.png.
    const path = join(dir, `${index + 1}-${safeName(file.name)}`);
    writeFileSync(path, Buffer.from(file.data, "base64"), {
      mode: 0o600,
      flag: "wx",
    });
    return path;
  });
}

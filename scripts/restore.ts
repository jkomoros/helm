/**
 * Rebuilds `helm.db` from the text form a backup holds. Run it with a clone
 * of the backup repository as the data directory and helm stopped.
 */

import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { EXPORT_DIR, LFS_DIR } from "../src/backup/backup.ts";
import { restoreDatabase } from "../src/backup/export.ts";
import { loadConfig } from "../src/config.ts";

const { dataDir } = loadConfig(dirname(import.meta.dirname!));
const dbPath = join(dataDir, "helm.db");
restoreDatabase(join(dataDir, EXPORT_DIR), dbPath);
console.log(`Restored ${dbPath}.`);

// Without git-lfs a clone holds small pointer files in place of attachments.
if (existsSync(join(dataDir, LFS_DIR)) && hasPointers(join(dataDir, LFS_DIR))) {
  console.log(
    `Some of ${LFS_DIR}/ are Git LFS pointers. Install git-lfs, then run ` +
      "`git lfs install && git lfs pull` in the data directory.",
  );
}

function hasPointers(dir: string): boolean {
  for (const entry of Deno.readDirSync(dir)) {
    const path = join(dir, entry.name);
    if (entry.isDirectory && hasPointers(path)) return true;
    if (entry.isFile && isPointer(path)) return true;
  }
  return false;
}

function isPointer(path: string): boolean {
  using file = Deno.openSync(path);
  const head = new Uint8Array(40);
  const n = file.readSync(head) ?? 0;
  return new TextDecoder().decode(head.subarray(0, n))
    .startsWith("version https://git-lfs");
}

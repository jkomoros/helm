/**
 * Rebuilds `helm.db` from the text form a backup holds. Run it with a clone
 * of the backup repository as the data directory and helm stopped.
 */

import { dirname, join } from "node:path";
import { EXPORT_DIR } from "../src/backup/backup.ts";
import { restoreDatabase } from "../src/backup/export.ts";
import { loadConfig } from "../src/config.ts";

const { dataDir } = loadConfig(dirname(import.meta.dirname!));
const dbPath = join(dataDir, "helm.db");
restoreDatabase(join(dataDir, EXPORT_DIR), dbPath);
console.log(`Restored ${dbPath}.`);

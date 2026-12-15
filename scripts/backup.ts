/**
 * Backs the data directory up once. helm runs this on a timer when
 * `backupRemote` is configured; `deno task backup` runs it by hand.
 */

import { dirname } from "node:path";
import { backUp } from "../src/backup/backup.ts";
import { loadConfig } from "../src/config.ts";

const { dataDir, backupRemote } = loadConfig(dirname(import.meta.dirname!));
if (!backupRemote) {
  console.error("helm backup: set backupRemote in helm.config.json first.");
  Deno.exit(1);
}
const stamp = new Date().toISOString();
try {
  const result = await backUp({ dataDir, remote: backupRemote });
  if (!result) {
    console.log(`${stamp} helm backup: another one is running.`);
  } else {
    for (const path of result.tooLarge) {
      console.error(`${stamp} helm backup: NOT backed up, too large: ${path}`);
    }
    if (result.needLfs.length > 0) {
      const n = result.needLfs.length;
      console.error(
        `${stamp} helm backup: NOT backed up, ${n} attachment file${
          n === 1 ? "" : "s"
        }: git-lfs is not installed. The first backup after it is takes them.`,
      );
    }
    if (result.committed || result.pushed) {
      console.log(
        `${stamp} helm backup: ${result.committed ?? "pushed earlier commits"}`,
      );
    }
  }
} catch (error) {
  console.error(
    `${stamp} helm backup: ${error instanceof Error ? error.message : error}`,
  );
  Deno.exit(1);
}

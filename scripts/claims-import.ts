/**
 * Loads the claims seed (`claims.json` and `questions.json`) into helm's
 * database: `deno task claims:import [directory]`. Without a directory it
 * reads `claims-seed` in the data directory.
 *
 * This is for a helm that is not running. One that is running holds the
 * database open and has the claims in hand, so a second writer beside it
 * would change them under it and tell no page: this script refuses, and
 * points at the "Load the seed" button in the Claims view, which does the
 * same through the running helm. `--force` loads all the same (waiting for
 * the database rather than failing when helm is writing).
 *
 * A load tells agents nothing: every claim it brings is held until it is
 * affirmed in the Claims view. A later load only adds proposals.
 */

import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { loadConfig } from "../src/config.ts";
import { ClaimsEngine } from "../src/host/claims/engine.ts";
import { ClaimsStore } from "../src/host/claims/store.ts";

async function helmRunning(port: number): Promise<boolean> {
  if (port === 0) return false;
  try {
    (await Deno.connect({ hostname: "127.0.0.1", port })).close();
    return true;
  } catch {
    return false;
  }
}

const args = Deno.args.filter((arg) => arg !== "--force");
const force = args.length !== Deno.args.length;
const { dataDir, port } = loadConfig(dirname(import.meta.dirname!));
const from = args[0] ? resolve(args[0]) : undefined;

if (!force && await helmRunning(port)) {
  console.error(
    `helm claims: helm is running on port ${port} with this database open. ` +
      `Use "Load the seed" in its Claims view, or stop helm first. ` +
      `(--force loads beside it; open pages will not hear of it.)`,
  );
  Deno.exit(1);
}

// Claims keep their own tables, so the script opens the file itself and
// touches nothing of the sessions'.
const store = new DatabaseSync(join(dataDir, "helm.db"));
try {
  store.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 10000");
  const engine = new ClaimsEngine({
    store: new ClaimsStore(store),
    dataDir,
    // A script runs no agents.
    callAgent: () => {
      throw new Error("no agents here");
    },
  });
  const result = await engine.importSeed(from);
  const { active, held, proposed, openQuestions } = engine.summary();
  console.log(
    (result.again
      ? `helm claims: a seed was loaded before, so this one only proposes. `
      : `helm claims: `) +
      `${result.claims} claims, ${result.sources} quotes, ${result.links} ` +
      `links and ${result.questions} questions added (${result.untouched} ` +
      `claims already there left as they were; ${result.notTyped} quotes ` +
      `left out as not typed by you).\n` +
      `None of them is told to agents until you affirm it. Now ${active} ` +
      `active, ${held} held, ${proposed} proposed, ${openQuestions} open ` +
      `questions.`,
  );
} catch (error) {
  console.error(
    `helm claims: ${error instanceof Error ? error.message : error}`,
  );
  Deno.exitCode = 1;
} finally {
  store.close();
}

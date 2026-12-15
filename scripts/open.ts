/**
 * Opens helm in the default browser on this machine, with the local key in
 * the address's fragment. The page keeps the key and removes it from the
 * address; a fragment is never sent to a server. Needed once per browser.
 */

import { join } from "node:path";
import { loadConfig } from "../src/config.ts";
import { loadLocalKey } from "../src/web/auth.ts";

const config = loadConfig(join(import.meta.dirname!, ".."));
Deno.mkdirSync(config.dataDir, { recursive: true });
const key = loadLocalKey(config.dataDir);
const url = `http://127.0.0.1:${config.port}/#key=${key}`;
const { success } = await new Deno.Command("open", { args: [url] }).output();
if (!success) {
  console.error("helm: could not open a browser.");
  Deno.exit(1);
}

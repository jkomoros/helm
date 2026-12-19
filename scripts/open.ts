/**
 * Opens helm in the default browser on this machine.
 *
 * When `tailscale serve` puts helm on the tailnet, this opens that address:
 * the same address works from every other device on the tailnet, so it can be
 * copied to one. Tailscale names the login on every request through it, this
 * Mac's own included, so the page needs no key there.
 *
 * Otherwise it opens the loopback address with the local key in the
 * fragment (or always, with `--local`). The page keeps the key and removes
 * it from the address; a fragment is never sent to a server. Needed once per browser.
 */

import { join } from "node:path";
import { loadConfig } from "../src/config.ts";
import { findTailnetUrl } from "../src/tailnet.ts";
import { loadLocalKey } from "../src/web/auth.ts";

const config = loadConfig(join(import.meta.dirname!, ".."));
// `--local`: the loopback address, never the tailnet one. The Mac app asks
// helm on it before it quits (apps/macos/quit-guard.swift).
let url = Deno.args.includes("--local")
  ? null
  : await findTailnetUrl(config.port);
if (!url) {
  Deno.mkdirSync(config.dataDir, { recursive: true });
  const key = loadLocalKey(config.dataDir);
  url = `http://127.0.0.1:${config.port}/#key=${key}`;
}
if (Deno.args.includes("--print")) {
  console.log(url);
  Deno.exit(0);
}
const { success } = await new Deno.Command("open", { args: [url] }).output();
if (!success) {
  console.error("helm: could not open a browser.");
  Deno.exit(1);
}

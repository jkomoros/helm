/**
 * Manages scoped `/api/v1` workspace tokens stored in `<dataDir>/tokens.json`.
 *
 * Usage:
 *   deno task token create --workspace proj-a --name "my-ui" [--scopes read,sessions:write,needs:resolve]
 *   deno task token list
 *   deno task token revoke <token-id>
 */

import { dirname } from "node:path";
import { loadConfig } from "../src/config.ts";
import {
  isTokenScope,
  TOKEN_SCOPES,
  type TokenScope,
  TokenStore,
} from "../src/web/tokens.ts";

function usage(): never {
  console.error(
    "Usage:\n" +
      "  deno task token create --workspace <slug|*> --name <label> " +
      "[--scopes read,sessions:write,needs:resolve]\n" +
      "  deno task token list\n" +
      "  deno task token revoke <token-id>",
  );
  Deno.exit(1);
}

function flagValue(args: string[], name: string): string | undefined {
  const index = args.indexOf(name);
  if (index === -1 || index + 1 >= args.length) return undefined;
  return args[index + 1];
}

const config = loadConfig(dirname(import.meta.dirname!));
const store = new TokenStore(config.dataDir);
const [command, ...rest] = Deno.args;

if (command === "create") {
  const workspace = flagValue(rest, "--workspace");
  const name = flagValue(rest, "--name") ?? workspace;
  const rawScopes = flagValue(rest, "--scopes") ??
    "read,sessions:write,needs:resolve";
  if (!workspace || !name) usage();
  const parsed = rawScopes.split(",").map((s) => s.trim()).filter(Boolean);
  if (parsed.length === 0 || !parsed.every(isTokenScope)) {
    console.error(
      `Invalid --scopes "${rawScopes}". Allowed: ${TOKEN_SCOPES.join(", ")}`,
    );
    Deno.exit(1);
  }
  const scopes: TokenScope[] = parsed;
  const minted = await store.create({ name, workspace, scopes });
  console.log(
    `Created token ${minted.record.id} for workspace "${minted.record.workspace}" ` +
      `(${minted.record.scopes.join(", ")}).`,
  );
  console.log("Save this secret now — it will not be shown again:");
  console.log(minted.token);
} else if (command === "list") {
  const list = store.list();
  if (list.length === 0) {
    console.log("No API tokens.");
  } else {
    for (const item of list) {
      const state = item.revokedAt ? `revoked ${item.revokedAt}` : "active";
      console.log(
        `${item.id}  workspace=${item.workspace}  scopes=${
          item.scopes.join(",")
        }  name="${item.name}"  (${state})`,
      );
    }
  }
} else if (command === "revoke") {
  const id = rest[0];
  if (!id) usage();
  if (store.revoke(id)) {
    console.log(`Revoked token ${id}.`);
  } else {
    console.error(`No active token with id "${id}".`);
    Deno.exit(1);
  }
} else {
  usage();
}

/**
 * Manages scoped `/api/v1` workspace tokens stored in `<dataDir>/tokens.json`.
 * See docs/api-tokens.md.
 *
 * Usage:
 *   deno task token create --workspace proj-a --name "my-ui" --dir ~/Code/app
 *     [--dir <path>]... [--max-mode plan|ask|edits|auto|bypass]
 *     [--scopes read,sessions:write,needs:resolve]
 *   deno task token confine <token-id> --dir <path> [--dir <path>]...
 *     [--max-mode plan|ask|edits|auto|bypass]
 *   deno task token list
 *   deno task token revoke <token-id>
 */

import { dirname, resolve } from "node:path";
import { expandHome, loadConfig } from "../src/config.ts";
import {
  DEFAULT_MODE_CEILING,
  isTokenScope,
  modeCeilingName,
  predatesConfinement,
  TOKEN_MODE_CEILINGS,
  TOKEN_SCOPES,
  type TokenScope,
  TokenStore,
  type TokenSummary,
} from "../src/web/tokens.ts";

function usage(): never {
  console.error(
    "Usage:\n" +
      "  deno task token create --workspace <slug|*> --name <label>\n" +
      "      [--dir <path>]... [--max-mode plan|ask|edits|auto|bypass]\n" +
      "      [--scopes read,sessions:write,needs:resolve]\n" +
      "  deno task token confine <token-id> --dir <path> [--dir <path>]...\n" +
      "      [--max-mode plan|ask|edits|auto|bypass]\n" +
      "  deno task token list\n" +
      "  deno task token revoke <token-id>\n" +
      "\n" +
      "  --dir       A directory the token may start a session in, or move\n" +
      "              one to: it, everything under it, and the linked\n" +
      "              worktrees of a repository inside it. Repeat for more.\n" +
      "              With none, the token can start no session.\n" +
      "  --max-mode  The widest mode its sessions may have (default: ask).\n" +
      "              bypass needs scope admin, and allowBypassPermissions.\n" +
      "  confine     Sets the directories and ceiling of a token you have\n" +
      "              already, in place of what it had: its secret stays.",
  );
  Deno.exit(1);
}

function flagValue(args: string[], name: string): string | undefined {
  const index = args.indexOf(name);
  if (index === -1 || index + 1 >= args.length) return undefined;
  return args[index + 1];
}

/** Every value of a flag that may be given more than once. */
function flagValues(args: string[], name: string): string[] {
  return args.flatMap((arg, index) =>
    arg === name && index + 1 < args.length ? [args[index + 1]] : []
  );
}

/** The directories named with `--dir`, absolute. */
function dirFlags(args: string[]): string[] {
  return flagValues(args, "--dir").map((d) => resolve(expandHome(d)));
}

/** The width `--max-mode` names; undefined when the flag is not given. */
function ceilingFlag(args: string[]): number | undefined {
  if (!args.includes("--max-mode")) return undefined;
  const named = flagValue(args, "--max-mode") ?? "";
  if (!Object.hasOwn(TOKEN_MODE_CEILINGS, named)) {
    console.error(
      `Invalid --max-mode "${named}". Allowed: ${
        Object.keys(TOKEN_MODE_CEILINGS).join(", ")
      }`,
    );
    Deno.exit(1);
  }
  return TOKEN_MODE_CEILINGS[named as keyof typeof TOKEN_MODE_CEILINGS];
}

/** Where a token may start sessions, in a line. */
function confinement(record: TokenSummary): string {
  const ceiling = `max-mode=${
    modeCeilingName(record.modeCeiling ?? DEFAULT_MODE_CEILING)
  }`;
  if (record.dirs === undefined) {
    return predatesConfinement(record)
      ? `dirs=UNSET: minted before confinement, starts no session until ` +
        `\`deno task token confine ${record.id} --dir <path>\``
      : "dirs=none";
  }
  return `dirs=${record.dirs.join(",") || "none"}  ${ceiling}`;
}

/** Runs a store call, printing what it refuses and exiting. */
function orExit<T>(run: () => T): T {
  try {
    return run();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    Deno.exit(1);
  }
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
  const modeCeiling = ceilingFlag(rest);
  const minted = await store.create({
    name,
    workspace,
    scopes,
    dirs: dirFlags(rest),
    ...(modeCeiling !== undefined ? { modeCeiling } : {}),
  }).catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    Deno.exit(1);
  });
  console.log(
    `Created token ${minted.record.id} for workspace "${minted.record.workspace}" ` +
      `(${minted.record.scopes.join(", ")}).`,
  );
  console.log(
    minted.record.dirs?.length
      ? `It may start sessions in: ${minted.record.dirs.join(", ")} ` +
        `(max mode ${modeCeilingName(minted.record.modeCeiling!)}).`
      : "It can start no session: no --dir was given.",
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
        }  ${confinement(item)}  name="${item.name}"  (${state})`,
      );
    }
  }
} else if (command === "confine") {
  const id = rest[0];
  const dirs = dirFlags(rest);
  if (!id || id.startsWith("--") || dirs.length === 0) usage();
  const modeCeiling = ceilingFlag(rest);
  const record = orExit(() =>
    store.confine(id, {
      dirs,
      ...(modeCeiling !== undefined ? { modeCeiling } : {}),
    })
  );
  if (!record) {
    console.error(`No active token with id "${id}".`);
    Deno.exit(1);
  }
  console.log(`Token ${id}: ${confinement(record)}`);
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

/**
 * Links Macs. On home, the Mac helm runs on:
 *
 *   deno task machine add <name>       links a Mac, and prints its code
 *   deno task machine remove <name>
 *   deno task machine list
 *   deno task machine note <name> [text]   what agents are told of it
 *
 * On the other Mac:
 *
 *   curl -fsSL <home's address>/join | bash    does all of it
 *
 * or, from a checkout of helm there:
 *
 *   deno task machine join <home's address>    asks for the code
 *   deno task machine run                      the link itself
 *
 * See docs/machines.md.
 */

import { homedir, hostname } from "node:os";
import { dirname, join } from "node:path";
import { loadConfig } from "../src/config.ts";
import { Enrolment, newCode, parseCode } from "../src/machines/enrolment.ts";
import { JOIN_HEADER, machineName } from "../src/machines/join.ts";
import {
  homeAddress,
  type LinkConfig,
  MachineLink,
  whyRefused,
} from "../src/machines/link.ts";

const LINK_FILE = join(homedir(), ".config/helm/machine.json");

function fail(message: string): never {
  console.error(message);
  Deno.exit(1);
}

function enrolment(): Enrolment {
  const { dataDir } = loadConfig(dirname(import.meta.dirname!));
  Deno.mkdirSync(dataDir, { recursive: true });
  return new Enrolment(dataDir);
}

function existingLink(): LinkConfig | null {
  try {
    return JSON.parse(Deno.readTextFileSync(LINK_FILE));
  } catch {
    return null;
  }
}

function readLink(): LinkConfig {
  return existingLink() ??
    fail("This Mac is not linked. Run `deno task machine join` first.");
}

/** What its owner calls this Mac; its hostname can be whatever a router says. */
function computerName(): string {
  const { success, stdout } = new Deno.Command("/usr/sbin/scutil", {
    args: ["--get", "ComputerName"],
  }).outputSync();
  return success ? new TextDecoder().decode(stdout).trim() : hostname();
}

function saveLink(config: LinkConfig): void {
  Deno.mkdirSync(dirname(LINK_FILE), { recursive: true, mode: 0o700 });
  Deno.writeTextFileSync(LINK_FILE, `${JSON.stringify(config, null, 2)}\n`, {
    mode: 0o600,
  });
  Deno.chmodSync(LINK_FILE, 0o600);
}

const [action, argument, wanted] = Deno.args;
switch (action) {
  case "add": {
    if (!argument) {
      fail("Which name? For example: deno task machine add laptop");
    }
    try {
      const code = await enrolment().add(argument);
      console.log(`Linked ${argument}. On that Mac, in a helm checkout, run

  deno task machine join <this helm's https address>

and paste this code, which is not shown again and lets its holder act as
${argument}:

  ${code}
`);
    } catch (error) {
      fail((error as Error).message);
    }
    break;
  }
  case "remove":
    if (!argument || !enrolment().remove(argument)) {
      fail(`No machine is linked as ${argument ?? "(no name given)"}.`);
    }
    console.log(`${argument} is no longer linked.`);
    break;
  case "list": {
    const linked = enrolment();
    console.log(
      linked.names().map((name) => {
        const note = linked.note(name);
        return note ? `${name}: ${note}` : name;
      }).join("\n") || "No machine is linked.",
    );
    break;
  }
  case "note": {
    // The rest of the line, so the note needs no quotes.
    const text = Deno.args.slice(2).join(" ");
    if (!argument || !enrolment().setNote(argument, text)) {
      fail(`No machine is linked as ${argument ?? "(no name given)"}.`);
    }
    console.log(
      text.trim()
        ? `Agents are told of ${argument}: ${text.trim()}`
        : `${argument} has no note.`,
    );
    break;
  }
  case "join": {
    if (!argument) fail("Give home's address, as you open helm in a browser.");
    try {
      const home = homeAddress(argument);
      // Asked for, not an argument: arguments end up in the shell's history.
      const code = prompt(`The code from \`machine add\` on ${home}:`);
      const config: LinkConfig = { home, ...parseCode(code ?? "") };
      const why = await whyRefused(config);
      if (why) fail(`Not linked. Home says: ${why}`);
      saveLink(config);
      console.log(`Linked as ${config.name}. Agents on ${home} that you let use
${config.name} can now run commands on this Mac while this runs:

  deno task machine run                  in this terminal
  scripts/launchd.sh install machine     always`);
    } catch (error) {
      fail((error as Error).message);
    }
    break;
  }
  case "enrol": {
    // The join script's step: home links this Mac on the word of the
    // Tailscale login it comes with, so there is no code to carry over.
    try {
      const home = homeAddress(argument ?? "");
      const before = existingLink();
      const code =
        before?.home === home && (wanted ?? before.name) === before.name
          ? `${before.name}.${before.key}`
          : newCode(wanted ?? machineName(computerName()));
      const config: LinkConfig = { home, ...parseCode(code) };
      // Kept before it is sent: should the answer be lost, the next run asks
      // again with the same code, which home takes as the same Mac.
      saveLink(config);
      const response = await fetch(`${home}/join/enrol`, {
        method: "POST",
        headers: { [JOIN_HEADER]: "1" },
        body: code,
        redirect: "error",
      });
      const text = await response.text();
      if (!response.ok) {
        if (before) saveLink(before);
        else Deno.removeSync(LINK_FILE);
        fail(`Not linked. Home says: ${text}`);
      }
      console.log(`Linked as ${config.name}.`);
    } catch (error) {
      fail((error as Error).message);
    }
    break;
  }
  case "run": {
    const link = new MachineLink(readLink(), {
      log: (line) => console.log(`${new Date().toISOString()} ${line}`),
    });
    const stop = async () => {
      await link.stop();
      Deno.exit(0);
    };
    Deno.addSignalListener("SIGINT", stop);
    Deno.addSignalListener("SIGTERM", stop);
    link.start();
    break;
  }
  default:
    console.error(
      "deno task machine add|remove <name> | note <name> [text] | list | " +
        "join <address> | run",
    );
    Deno.exit(2);
}

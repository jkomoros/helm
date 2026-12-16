/**
 * Which machines are linked to this helm: names and hashes of their codes, in
 * `machines.json` in the data directory. `deno task machine` writes it while
 * helm runs, so it is read each time it is asked about.
 */

import { join } from "node:path";
import { keyMatches } from "../web/auth.ts";

const FILE = "machines.json";

export const MACHINE_NAME = /^[a-z0-9][a-z0-9-]{0,30}$/;

interface Entry {
  keyHash: string;
  addedAt: string;
}

async function hash(key: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(key),
  );
  return new Uint8Array(digest).toHex();
}

export class Enrolment {
  #path: string;

  constructor(dataDir: string) {
    this.#path = join(dataDir, FILE);
  }

  /** Throws on a file it cannot make sense of, rather than see no machine. */
  #read(): Record<string, Entry> {
    let text: string;
    try {
      text = Deno.readTextFileSync(this.#path);
    } catch (error) {
      if (error instanceof Deno.errors.NotFound) return {};
      throw error;
    }
    return JSON.parse(text);
  }

  #write(entries: Record<string, Entry>): void {
    const temporary = `${this.#path}.new`;
    Deno.writeTextFileSync(
      temporary,
      `${JSON.stringify(entries, null, 2)}\n`,
      { mode: 0o600 },
    );
    Deno.renameSync(temporary, this.#path);
  }

  names(): string[] {
    return Object.keys(this.#read()).sort();
  }

  /** When a machine was linked; null when it is not. */
  linkedAt(name: string): string | null {
    const entries = this.#read();
    return Object.hasOwn(entries, name) ? entries[name].addedAt : null;
  }

  /** Links a machine, and returns the code to give it. It is not kept. */
  async add(name: string): Promise<string> {
    if (!MACHINE_NAME.test(name)) {
      throw new Error("A name is lower-case letters, digits and dashes.");
    }
    const entries = this.#read();
    if (Object.hasOwn(entries, name)) {
      throw new Error(`${name} is already linked. Remove it first.`);
    }
    const key = crypto.getRandomValues(new Uint8Array(32)).toHex();
    entries[name] = {
      keyHash: await hash(key),
      addedAt: new Date().toISOString(),
    };
    this.#write(entries);
    return `${name}.${key}`;
  }

  remove(name: string): boolean {
    const entries = this.#read();
    if (!Object.hasOwn(entries, name)) return false;
    delete entries[name];
    this.#write(entries);
    return true;
  }

  async matches(name: string | null, key: string | null): Promise<boolean> {
    if (!name || !key) return false;
    const entries = this.#read();
    return Object.hasOwn(entries, name) &&
      keyMatches(await hash(key), entries[name].keyHash);
  }
}

/** Splits a code into the name and key it holds. */
export function parseCode(code: string): { name: string; key: string } {
  const match = /^([a-z0-9-]+)\.([0-9a-f]{64})$/.exec(code.trim());
  if (!match) throw new Error("That is not a machine code.");
  return { name: match[1], key: match[2] };
}

/**
 * Which machines are linked to this helm: names and hashes of their codes, in
 * `machines.json` in the data directory. `deno task machine` writes it while
 * helm runs, so it is read each time it is asked about.
 */

import { join } from "node:path";
import { keyMatches } from "../shared/keys.ts";

const FILE = "machines.json";

export const MACHINE_NAME = /^[a-z0-9][a-z0-9-]{0,30}$/;

interface Entry {
  keyHash: string;
  addedAt: string;
  /** What the user says of the machine, for agents. */
  note?: string;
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
    const code = newCode(name);
    if (this.linkedAt(name) !== null) throw alreadyLinked(name);
    await this.enrol(code);
    return code;
  }

  /**
   * Links a machine by a code it made itself. Asking again with the same code
   * changes nothing, so a machine that lost the answer can ask again.
   */
  async enrol(code: string): Promise<void> {
    const { name, key } = parseCode(code);
    if (!MACHINE_NAME.test(name)) throw new Error(NAME_RULE);
    const keyHash = await hash(key);
    // Nothing waits between the read and the write: two may join at once.
    const entries = this.#read();
    if (Object.hasOwn(entries, name)) {
      if (keyMatches(keyHash, entries[name].keyHash)) return;
      throw alreadyLinked(name);
    }
    entries[name] = { keyHash, addedAt: new Date().toISOString() };
    this.#write(entries);
  }

  /** The user's note on a machine; null when there is none. */
  note(name: string): string | null {
    const entries = this.#read();
    return Object.hasOwn(entries, name) ? entries[name].note ?? null : null;
  }

  /** Sets a machine's note, or clears it with "". False when not linked. */
  setNote(name: string, note: string): boolean {
    const entries = this.#read();
    if (!Object.hasOwn(entries, name)) return false;
    const text = note.replace(/\s+/g, " ").trim().slice(0, 300);
    if (text) entries[name].note = text;
    else delete entries[name].note;
    this.#write(entries);
    return true;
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

const NAME_RULE =
  "A machine's name is lower-case letters, digits and dashes, 31 at most.";

const alreadyLinked = (name: string) =>
  new Error(
    `${name} is already linked. Remove it first, where helm runs, with ` +
      `\`deno task machine remove ${name}\`, or use another name.`,
  );

/** A fresh code for a machine: its name, and a key nobody has seen. */
export function newCode(name: string): string {
  if (!MACHINE_NAME.test(name)) throw new Error(NAME_RULE);
  return `${name}.${crypto.getRandomValues(new Uint8Array(32)).toHex()}`;
}

/** Splits a code into the name and key it holds. */
export function parseCode(code: string): { name: string; key: string } {
  const match = /^([a-z0-9-]+)\.([0-9a-f]{64})$/.exec(code.trim());
  if (!match) throw new Error("That is not a machine code.");
  return { name: match[1], key: match[2] };
}

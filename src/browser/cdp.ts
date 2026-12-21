/**
 * The Chrome DevTools Protocol, over Chrome's debugging pipe: file
 * descriptor 3 to Chrome and 4 from it, each message JSON ended by a NUL.
 *
 * A pipe and not a debugging port: a port on loopback takes any local
 * process, and whoever connects drives a browser the user is signed in to.
 * The pipe belongs to the process that started Chrome.
 */

import { type ChildProcess, spawn } from "node:child_process";
import type { Readable, Writable } from "node:stream";

type Json = Record<string, unknown>;

/**
 * How long a command waits for an answer. Longer than any act waits on
 * purpose (a screenshot gives up at 20 s), shorter than the browser's ceiling
 * on one operation (`TURN_MAX_MS`), so a stuck act has failed before anyone
 * else's turn comes.
 */
export const COMMAND_MS = 25_000;
type Listener = (params: Json, sessionId?: string) => void;

/** One connection to a browser. `sessionId` is CDP's, naming a tab. */
export class Cdp {
  #nextId = 1;
  #pending = new Map<
    number,
    {
      resolve(value: Json): void;
      reject(error: Error): void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();
  #timeoutMs: number;
  #listeners = new Map<string, Set<Listener>>();
  #write: (text: string) => void;
  #closed = false;

  /**
   * `timeoutMs`: how long a command waits for Chrome's answer before it
   * fails. A tab whose renderer hangs never answers; without a deadline the
   * act that sent it would wait forever, and could go on to act much later,
   * when someone else has the browser.
   */
  constructor(write: (text: string) => void, timeoutMs = COMMAND_MS) {
    this.#write = write;
    this.#timeoutMs = timeoutMs;
  }

  /** Takes one whole message from Chrome. */
  receive(text: string): void {
    const message = JSON.parse(text);
    if (typeof message.id === "number") {
      const waiting = this.#pending.get(message.id);
      this.#pending.delete(message.id);
      clearTimeout(waiting?.timer);
      if (message.error) {
        waiting?.reject(
          new Error(String(message.error.message ?? "Chrome refused it")),
        );
      } else waiting?.resolve(message.result ?? {});
      return;
    }
    for (const listener of this.#listeners.get(message.method) ?? []) {
      listener(message.params ?? {}, message.sessionId);
    }
  }

  send(method: string, params: Json = {}, sessionId?: string): Promise<Json> {
    if (this.#closed) return Promise.reject(new Error("Chrome has gone"));
    const id = this.#nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!this.#pending.delete(id)) return;
        reject(new Error(`Chrome did not answer ${method}`));
      }, this.#timeoutMs);
      this.#pending.set(id, { resolve, reject, timer });
      this.#write(JSON.stringify({
        id,
        method,
        params,
        ...(sessionId ? { sessionId } : {}),
      }));
    });
  }

  /** Listens for an event; the function returned stops listening. */
  on(method: string, listener: Listener): () => void {
    if (!this.#listeners.has(method)) this.#listeners.set(method, new Set());
    this.#listeners.get(method)!.add(listener);
    return () => this.#listeners.get(method)?.delete(listener);
  }

  /** Chrome is gone: everything still waiting fails. */
  close(): void {
    this.#closed = true;
    for (const waiting of this.#pending.values()) {
      clearTimeout(waiting.timer);
      waiting.reject(new Error("Chrome has gone"));
    }
    this.#pending.clear();
  }
}

/** A running Chrome and the connection to it. */
export interface Launched {
  cdp: Cdp;
  /** Resolves when the process has exited, however it did. */
  exited: Promise<void>;
  /** Asks Chrome to quit, and kills it if it does not. */
  close(): Promise<void>;
}

export interface LaunchOptions {
  executable: string;
  /** Chrome's `--user-data-dir`: helm's own, never the user's. */
  profileDir: string;
}

/**
 * The switches Chrome starts with. A page sees an ordinary Chrome: nothing
 * here changes what a page can do or measure, but for the one switch that
 * stops the pipe itself from setting `navigator.webdriver`, and those that
 * keep the tab drawn and its timers running while nobody can see the window.
 */
export function chromeArgs(profileDir: string): string[] {
  return [
    `--user-data-dir=${profileDir}`,
    "--remote-debugging-pipe",
    "--disable-blink-features=AutomationControlled",
    "--no-first-run",
    "--no-default-browser-check",
    // A window Chrome opens as it starts comes to the front of the Mac,
    // over whatever the user is doing. helm opens the tab itself, behind.
    "--no-startup-window",
    // The Mac is left with its windows covered, or its display asleep, while
    // agents work on. Chrome would take the window for hidden, stop drawing
    // the tab (so a screenshot waits for a frame that never comes) and slow
    // its timers to a crawl.
    "--disable-features=CalculateNativeWinOcclusion",
    "--disable-backgrounding-occluded-windows",
    "--disable-renderer-backgrounding",
    "--disable-background-timer-throttling",
  ];
}

const QUIT_GRACE_MS = 5000;

export function launch(options: LaunchOptions): Launched {
  const child: ChildProcess = spawn(
    options.executable,
    chromeArgs(options.profileDir),
    { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] },
  );
  const toChrome = child.stdio[3] as Writable;
  const fromChrome = child.stdio[4] as Readable;
  // A write after Chrome has gone must not bring helm down with it.
  toChrome.on("error", () => {});
  const cdp = new Cdp((text) => toChrome.write(text + "\0"));
  let buffered = "";
  const decoder = new TextDecoder();
  fromChrome.on("data", (chunk: Uint8Array) => {
    buffered += decoder.decode(chunk, { stream: true });
    let end: number;
    while ((end = buffered.indexOf("\0")) !== -1) {
      const message = buffered.slice(0, end);
      buffered = buffered.slice(end + 1);
      try {
        cdp.receive(message);
      } catch { /* not a message: nothing to do with it */ }
    }
  });
  const exited = new Promise<void>((resolve) => {
    child.once("exit", () => {
      cdp.close();
      resolve();
    });
    child.once("error", () => {
      cdp.close();
      resolve();
    });
  });
  return {
    cdp,
    exited,
    async close() {
      cdp.send("Browser.close").catch(() => {});
      const timer = setTimeout(() => child.kill("SIGKILL"), QUIT_GRACE_MS);
      await exited;
      clearTimeout(timer);
    },
  };
}

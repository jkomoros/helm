/**
 * Copies a database file to a new file, on a thread of its own.
 *
 * Why not `node:sqlite`'s `backup()` on the store's own connection: it holds
 * the event loop from its first page to its last. A 400 MB file took 4.5 s
 * in which no timer ran, and helm's own file is several times that, so every
 * update's trial start (`preflightCheckout` in `deploy.ts`) froze helm, pages
 * and all, for as long as the copy took (docs/perf.md, 2026-12-25).
 *
 * Here a worker opens the file read-only and backs it up from there, in one
 * step: one read transaction, so the copy is of a single moment however much
 * helm writes meanwhile. In steps it would start over each time helm wrote,
 * and never end on a busy helm. (`VACUUM INTO` would do as well, but attaches
 * a database, which Deno refuses without every permission.)
 */

import { backup, DatabaseSync } from "node:sqlite";

/** More pages than a database has: the whole of it in one step. */
const ALL_PAGES = 2 ** 31 - 1;

interface Ask {
  from: string;
  to: string;
}

/** Resolves once `to` holds a consistent copy of the database at `from`. */
export function copyDatabase(from: string, to: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(import.meta.url, { type: "module" });
    const end = (error?: unknown) => {
      worker.terminate();
      if (error === undefined) resolve();
      else reject(error instanceof Error ? error : new Error(String(error)));
    };
    worker.onmessage = ({ data }: MessageEvent<{ error?: string }>) =>
      end(data.error);
    worker.onerror = (event) => {
      event.preventDefault();
      end(event.message);
    };
    worker.postMessage({ from, to } satisfies Ask);
  });
}

// This module is its own worker: on that thread, it does the copy it is asked.
const scope = globalThis as unknown as {
  WorkerGlobalScope?: unknown;
  onmessage: ((event: MessageEvent<Ask>) => void) | null;
  postMessage(message: { error?: string }): void;
};
if (typeof scope.WorkerGlobalScope !== "undefined") {
  scope.onmessage = async ({ data }) => {
    try {
      const db = new DatabaseSync(data.from, { readOnly: true });
      try {
        // Waits out a writer's checkpoint rather than failing on it.
        db.exec("PRAGMA busy_timeout = 10000");
        await backup(db, data.to, { rate: ALL_PAGES });
      } finally {
        db.close();
      }
      scope.postMessage({});
    } catch (error) {
      scope.postMessage({
        error: error instanceof Error ? error.message : String(error),
      });
    }
  };
}

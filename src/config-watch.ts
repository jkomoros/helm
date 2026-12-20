/**
 * Notices helm.config.json changing on disk. Most of the config is read only
 * as helm starts (which drivers exist, the browser, the port), so nothing is
 * reloaded in place: the pages offer a restart instead (`Deployer`
 * `configChanged`). What is compared is the parsed JSON, so a change of
 * spacing alone offers nothing, and a file that would not load is said to,
 * since a restart onto it would not come back.
 */

import { basename, dirname } from "node:path";

const SETTLE_MS = 500;

/** The config's contents, compared: the parsed JSON, else the raw text. */
export function configFingerprint(path: string): string {
  let text: string;
  try {
    text = Deno.readTextFileSync(path);
  } catch (error) {
    if (error instanceof Deno.errors.NotFound) return "";
    throw error;
  }
  try {
    return JSON.stringify(JSON.parse(text));
  } catch {
    return text;
  }
}

export interface ConfigState {
  /** It differs from what this process started with. */
  changed: boolean;
  /** Why it would not load, or null. */
  error: string | null;
}

/** How the config at `path` stands against `started`, its fingerprint then. */
export function configState(
  path: string,
  started: string,
  load: () => unknown,
): ConfigState {
  let fingerprint: string;
  try {
    fingerprint = configFingerprint(path);
  } catch (error) {
    return { changed: true, error: String(error) };
  }
  if (fingerprint === started) return { changed: false, error: null };
  try {
    load();
    return { changed: true, error: null };
  } catch (error) {
    return {
      changed: true,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

/**
 * Calls `report` soon after the config at `path` changes, with how it stands
 * against `started`. The directory is watched, not the file: an editor that
 * saves by renaming a new file over the old one would end a watch on it.
 * Returns how to stop.
 */
export function watchConfig(
  path: string,
  started: string,
  load: () => unknown,
  report: (state: ConfigState) => void,
): () => void {
  let watcher: Deno.FsWatcher;
  try {
    watcher = Deno.watchFs(dirname(path), { recursive: false });
  } catch (error) {
    console.error("helm: cannot watch the config for changes", error);
    return () => {};
  }
  const name = basename(path);
  let timer: ReturnType<typeof setTimeout> | undefined;
  (async () => {
    for await (const event of watcher) {
      if (!event.paths.some((changed) => basename(changed) === name)) {
        continue;
      }
      clearTimeout(timer);
      timer = setTimeout(
        () => report(configState(path, started, load)),
        SETTLE_MS,
      );
    }
  })().catch((error) =>
    console.error("helm: watching the config stopped", error)
  );
  return () => {
    clearTimeout(timer);
    watcher.close();
  };
}

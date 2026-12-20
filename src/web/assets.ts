/**
 * What the server hands a page: its script, styles and icons, under one
 * version. They can be rebuilt from the checkout while helm runs, so a change
 * to the page alone reaches the pages without restarting the process that
 * runs the sessions.
 *
 * Which files are the page's alone is not a list kept by hand: a file is the
 * page's when the server's own module graph does not reach it (see
 * `serverModules`).
 */

import { join } from "node:path";
import { bundleClient } from "./bundle.ts";
import { processStartVersion } from "../version.ts";
import { readVendor, type Vendor } from "./vendor.ts";

export interface PageFiles {
  /** The bundled page script. */
  script: string;
  styles: string;
  /** The tab's icon, an SVG. */
  favicon?: string;
  /** The icon a phone puts on its home screen, a PNG. */
  touchIcon?: Uint8Array<ArrayBuffer>;
  /** The libraries panels' pages import (`vendor.ts`). */
  vendor?: Vendor;
}

/** Builds the page from the checkout as it stands. */
export async function buildPage(projectDir: string): Promise<PageFiles> {
  const [script, styles, favicon, touchIcon, vendor] = await Promise.all([
    bundleClient(join(projectDir, "src/client/main.ts")),
    Deno.readTextFile(join(projectDir, "src/client/styles.css")),
    Deno.readTextFile(join(projectDir, "src/web/favicon.svg")),
    Deno.readFile(join(projectDir, "src/web/apple-touch-icon.png")),
    readVendor(projectDir),
  ]);
  for (const problem of vendor.problems) {
    console.error(`helm: vendor/ not served: ${problem}`);
  }
  return { script, styles, favicon, touchIcon, vendor };
}

function same(a: PageFiles, b: PageFiles): boolean {
  const bytes = (x?: Uint8Array) => x ? Array.from(x).join(",") : "";
  return a.script === b.script && a.styles === b.styles &&
    a.favicon === b.favicon && bytes(a.touchIcon) === bytes(b.touchIcon) &&
    (a.vendor?.digest ?? "") === (b.vendor?.digest ?? "");
}

export class PageAssets {
  #files: PageFiles;
  #version: string;
  #listeners = new Set<() => void>();

  constructor(files: PageFiles, version: string) {
    this.#files = files;
    this.#version = version;
  }

  get files(): PageFiles {
    return this.#files;
  }

  /** What a page compares itself against, and reloads on a change of. */
  get version(): string {
    return this.#version;
  }

  /**
   * Serves these files from now on, under a new version, and tells every
   * listener. Files the same as those served change nothing, and return false.
   */
  replace(files: PageFiles, commit: string | null): boolean {
    if (same(files, this.#files)) return false;
    this.#files = files;
    const local = processStartVersion();
    this.#version = commit ? `${commit.slice(0, 7)}-${local}` : local;
    for (const listener of this.#listeners) listener();
    return true;
  }

  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }
}

/**
 * The files under `projectDir` that the server process loads as modules,
 * relative to it. A change to any of them needs a restart; a change to
 * nothing but other files does not.
 */
export async function serverModules(projectDir: string): Promise<Set<string>> {
  const { success, stdout, stderr } = await new Deno.Command(Deno.execPath(), {
    args: ["info", "--json", "main.ts"],
    cwd: projectDir,
    stdout: "piped",
    stderr: "piped",
  }).output();
  if (!success) {
    throw new Error(
      `Reading the server's module graph failed:\n${
        new TextDecoder().decode(stderr)
      }`,
    );
  }
  const graph = JSON.parse(new TextDecoder().decode(stdout)) as {
    modules: { specifier: string }[];
  };
  const root = new URL(`file://${projectDir.replace(/\/?$/, "/")}`).href;
  const files = new Set<string>();
  for (const { specifier } of graph.modules) {
    if (specifier.startsWith(root)) {
      files.add(decodeURIComponent(specifier.slice(root.length)));
    }
  }
  return files;
}

/**
 * Whether the changed files (relative paths) can reach the pages without a
 * restart: none is a module the server loads, and each is the page's or is
 * not run by helm at all (tests, scripts that start as their own process,
 * documents). Anything else, configuration and lock files included, restarts.
 */
export function pageOnly(
  changed: readonly string[],
  server: ReadonlySet<string>,
): boolean {
  return changed.every((path) =>
    !server.has(path) && (
      path.startsWith("src/client/") ||
      path === "src/web/favicon.svg" ||
      path === "src/web/apple-touch-icon.png" ||
      path.startsWith("test/") ||
      path.startsWith("docs/") ||
      path.startsWith("scripts/") ||
      path.startsWith("apps/") ||
      path.startsWith("vendor/") ||
      path.endsWith(".md")
    )
  );
}

/** Rebuilds the page whenever a file under `src/client` changes. For dev. */
export function watchPage(
  projectDir: string,
  assets: PageAssets,
  commit: () => string | null,
): () => void {
  const watcher = Deno.watchFs([
    join(projectDir, "src/client"),
    join(projectDir, "src/web/favicon.svg"),
    join(projectDir, "src/web/apple-touch-icon.png"),
    join(projectDir, "vendor"),
  ]);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const rebuild = async () => {
    try {
      if (assets.replace(await buildPage(projectDir), commit())) {
        console.log(`helm: reloaded the page as ${assets.version}`);
      }
    } catch (error) {
      console.error("helm: rebuilding the page failed", error);
    }
  };
  (async () => {
    for await (const _ of watcher) {
      clearTimeout(timer);
      timer = setTimeout(rebuild, 150);
    }
  })().catch((error) =>
    console.error("helm: watching the page stopped", error)
  );
  return () => {
    clearTimeout(timer);
    watcher.close();
  };
}

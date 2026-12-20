/**
 * Layering tests:
 *
 * 1. CLAUDE.md: "The web half reaches sessions through HostApi only. Nothing
 *    under src/web or src/client imports the store or a driver." `src/shared`
 *    is bound by the same rule so neither half pulls host internals through it.
 * 2. The reverse direction holds too: nothing under `src/host` or `src/shared`
 *    imports `src/web` or `src/client`. Pure helpers used by both halves live
 *    in `src/shared/`.
 *
 * Both checks follow relative imports transitively, type-only ones included.
 */

import { assertEquals } from "@std/assert";
import { dirname, join, relative, resolve } from "node:path";

const root = resolve(dirname(new URL(import.meta.url).pathname), "..");

/** The modules the web half and shared layer must not reach. */
export function forbidden(path: string): boolean {
  return /^src\/host\/(store|driver|host|[\w-]+-driver)\.ts$/.test(path) ||
    /^src\/policies\//.test(path);
}

/** The modules the host, policy, and shared layers must not reach. */
export function forbiddenFromHost(path: string): boolean {
  return /^src\/(web|client)\//.test(path);
}

/** Policies talk to the core through narrow ports, never importing AgentHost. */
export function forbiddenFromPolicies(path: string): boolean {
  return /^src\/(web|client)\//.test(path) || path === "src/host/host.ts";
}

// `import … from "./x"`, `export … from "./x"`, `import "./x"` and
// `import("./x")`, relative specifiers only: packages are not helm's layers.
const IMPORT =
  /\b(?:import|export)\b[^;"'`]*?\bfrom\s*["'](\.{1,2}\/[^"']+)["']|\bimport\s*\(?\s*["'](\.{1,2}\/[^"']+)["']/g;

/** The relative specifiers a module's source imports. */
export function importsOf(source: string): string[] {
  return [...source.matchAll(IMPORT)].map((match) => match[1] ?? match[2]);
}

/**
 * Import chains from modules under `dirs` to forbidden modules, each as the
 * paths along it, relative to `base`: one for each import of a forbidden
 * module that the web half reaches, a shortest one from the first module (by
 * path) that reaches it.
 */
export function violations(
  base: string,
  dirs: string[],
  isForbidden: (path: string) => boolean = forbidden,
): string[][] {
  const starts = dirs.flatMap((dir) => walk(join(base, dir)))
    .map((path) => relative(base, path)).sort();
  const found = new Map<string, string[]>();
  const sources = new Map<string, string[]>();
  const importsAt = (path: string): string[] => {
    let next = sources.get(path);
    if (!next) {
      const text = Deno.readTextFileSync(join(base, path));
      next = importsOf(text).map((spec) =>
        relative(base, resolve(base, dirname(path), spec))
      );
      sources.set(path, next);
    }
    return next;
  };
  for (const start of starts) {
    // Breadth first, so the chain named is a shortest one.
    const seen = new Set([start]);
    const queue: string[][] = [[start]];
    while (queue.length > 0) {
      const chain = queue.shift()!;
      const at = chain[chain.length - 1];
      if (isForbidden(at)) {
        const key = `${chain[chain.length - 2] ?? ""} ${at}`;
        if (!found.has(key)) found.set(key, chain);
        continue;
      }
      for (const next of importsAt(at)) {
        if (seen.has(next)) continue;
        seen.add(next);
        queue.push([...chain, next]);
      }
    }
  }
  return [...found.values()];
}

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const entry of Deno.readDirSync(dir)) {
    const path = join(dir, entry.name);
    if (entry.isDirectory) out.push(...walk(path));
    else if (/\.tsx?$/.test(entry.name)) out.push(path);
  }
  return out;
}

Deno.test("the web half, api client and shared layer import neither the store nor a driver", () => {
  const found = violations(root, [
    "src/web",
    "src/client",
    "src/shared",
    "src/api",
  ]);
  assertEquals(
    found.map((chain) => chain.join(" -> ")),
    [],
    "src/web, src/client, src/shared and src/api reach the host through " +
      "HostApi only (CLAUDE.md). Move the type they need to a module both " +
      "may import.",
  );
});

Deno.test("the host, policy and shared layers import neither src/web nor src/client", () => {
  const found = violations(
    root,
    ["src/host", "src/policies", "src/shared"],
    forbiddenFromHost,
  );
  assertEquals(
    found.map((chain) => chain.join(" -> ")),
    [],
    "src/host, src/policies and src/shared must not depend on src/web or " +
      "src/client. Move shared pure logic or types into src/shared/.",
  );
});

Deno.test("policies do not import src/host/host.ts", () => {
  const found = violations(root, ["src/policies"], forbiddenFromPolicies);
  assertEquals(
    found.map((chain) => chain.join(" -> ")),
    [],
    "src/policies/* must talk to the session core through narrow ports, " +
      "not by importing AgentHost from src/host/host.ts.",
  );
});

Deno.test("forbidden names the store, the drivers and the host", () => {
  for (
    const path of [
      "src/host/store.ts",
      "src/host/driver.ts",
      "src/host/claude-driver.ts",
      "src/host/codex-driver.ts",
      "src/host/acp-driver.ts",
      "src/host/host.ts",
    ]
  ) assertEquals(forbidden(path), true, path);
  for (
    const path of [
      "src/host/types.ts",
      "src/host/spend-types.ts",
      "src/host/hosted.ts",
      "src/web/store.ts",
    ]
  ) assertEquals(forbidden(path), false, path);
});

Deno.test("importsOf reads every form of relative import", () => {
  const source = [
    'import { a } from "./a.ts";',
    'import type { B } from "../host/b.ts";',
    "import {",
    "  c,",
    "  type C,",
    '} from "./c.ts";',
    'export { d } from "./d.ts";',
    'export * from "./e.ts";',
    'import "./f.ts";',
    'const g = await import("./g.ts");',
    'import { html } from "lit";',
    'const s = "from ./nowhere.ts";',
  ].join("\n");
  assertEquals(importsOf(source), [
    "./a.ts",
    "../host/b.ts",
    "./c.ts",
    "./d.ts",
    "./e.ts",
    "./f.ts",
    "./g.ts",
  ]);
});

Deno.test("a planted violation fails, with its import chain named", () => {
  const base = Deno.makeTempDirSync({ prefix: "helm-layering-" });
  try {
    const files: Record<string, string> = {
      // A clean page module: through types.ts only.
      "src/client/clean.ts": 'import type { HostApi } from "../host/types.ts";',
      "src/host/types.ts": "export interface HostApi {}",
      // A type-only import two steps from the store.
      "src/client/view.ts": 'import type { R } from "../host/report.ts";',
      "src/host/report.ts": [
        'import { meter } from "./meter.ts";',
        "export interface R {}",
      ].join("\n"),
      "src/host/meter.ts": 'import type { Store } from "./store.ts";',
      "src/host/store.ts": "export class Store {}",
      // The server, straight to a driver.
      "src/web/server.ts": 'export { start } from "../host/codex-driver.ts";',
      "src/host/codex-driver.ts": "export function start() {}",
    };
    for (const [path, text] of Object.entries(files)) {
      Deno.mkdirSync(dirname(join(base, path)), { recursive: true });
      Deno.writeTextFileSync(join(base, path), text);
    }
    const found = violations(base, ["src/web", "src/client"]);
    assertEquals(found.map((chain) => chain.join(" -> ")), [
      "src/client/view.ts -> src/host/report.ts -> src/host/meter.ts -> src/host/store.ts",
      "src/web/server.ts -> src/host/codex-driver.ts",
    ]);
  } finally {
    Deno.removeSync(base, { recursive: true });
  }
});

Deno.test("a planted host-to-client or shared-to-web import fails", () => {
  const base = Deno.makeTempDirSync({ prefix: "helm-layering-rev-" });
  try {
    const files: Record<string, string> = {
      "src/host/clean.ts": 'import { x } from "../shared/ok.ts";',
      "src/shared/ok.ts": "export const x = 1;",
      "src/host/leak.ts": 'import { y } from "../client/ui.ts";',
      "src/client/ui.ts": "export const y = 2;",
      "src/shared/bad.ts": 'import type { Z } from "../web/protocol.ts";',
      "src/web/protocol.ts": "export interface Z {}",
    };
    for (const [path, text] of Object.entries(files)) {
      Deno.mkdirSync(dirname(join(base, path)), { recursive: true });
      Deno.writeTextFileSync(join(base, path), text);
    }
    const found = violations(
      base,
      ["src/host", "src/shared"],
      forbiddenFromHost,
    );
    assertEquals(found.map((chain) => chain.join(" -> ")), [
      "src/host/leak.ts -> src/client/ui.ts",
      "src/shared/bad.ts -> src/web/protocol.ts",
    ]);
  } finally {
    Deno.removeSync(base, { recursive: true });
  }
});

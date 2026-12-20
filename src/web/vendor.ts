/**
 * Libraries helm carries for panels' pages, at `/vendor/`
 * (`docs/rich-views.md`, layer 2): pinned copies in the repository's
 * `vendor/` directory, listed in `vendor/manifest.json`, so a page can
 * `import * as THREE from "three"` with no network and nothing copied into
 * the agent's project.
 *
 * The manifest names every file served, and for each third-party file the
 * SHA-256 of its bytes as published; a file whose bytes differ is not
 * served. helm's own files under `vendor/` are marked `"helm"`. It also
 * holds the import map, its addresses relative to `/vendor/`, which the
 * bridge puts first in every panel's page.
 *
 * `vendor/` is loaded by no server module, so it is the page's
 * (`pageOnly` in `assets.ts`): it is read with the page's files, and a
 * change to it reaches the pages without a restart.
 */

import { join } from "node:path";

/** Where a page asks for a vendored file. */
export const VENDOR = "/vendor/";

/** What `vendor/manifest.json` holds. */
export interface VendorManifest {
  /** Bare names and prefixes to addresses relative to `/vendor/`. */
  imports: Record<string, string>;
  /** Each file served, relative to `vendor/`: its SHA-256, or `"helm"`. */
  files: Record<string, string>;
}

/** The vendored files as read, and the import map they make. */
export interface Vendor {
  files: Map<string, { data: Uint8Array<ArrayBuffer>; pinned: boolean }>;
  imports: Record<string, string>;
  /** Files listed whose bytes are missing or not as pinned. */
  problems: string[];
  /** Changes whenever any file served changes. */
  digest: string;
}

async function sha256(data: Uint8Array<ArrayBuffer>): Promise<string> {
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", data));
  return Array.from(hash, (byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

/** A name in the manifest that is a plain relative path. */
function plain(path: string): boolean {
  return path.split("/").every((segment) =>
    segment !== "" && !segment.startsWith(".") && !segment.includes("\\")
  );
}

/** Reads `vendor/` as the manifest lists it. No manifest, no files. */
export async function readVendor(projectDir: string): Promise<Vendor> {
  const dir = join(projectDir, "vendor");
  let manifest: VendorManifest;
  try {
    manifest = JSON.parse(
      await Deno.readTextFile(join(dir, "manifest.json")),
    ) as VendorManifest;
  } catch {
    return { files: new Map(), imports: {}, problems: [], digest: "" };
  }
  const files: Vendor["files"] = new Map();
  const problems: string[] = [];
  const hashes: string[] = [];
  for (const [path, pin] of Object.entries(manifest.files ?? {})) {
    if (!plain(path)) {
      problems.push(`${path}: not a plain path`);
      continue;
    }
    let data: Uint8Array<ArrayBuffer>;
    try {
      data = await Deno.readFile(join(dir, path));
    } catch {
      problems.push(`${path}: missing`);
      continue;
    }
    const hash = await sha256(data);
    const pinned = pin !== "helm";
    if (pinned && hash !== pin) {
      problems.push(`${path}: not the bytes pinned`);
      continue;
    }
    files.set(path, { data, pinned });
    hashes.push(`${path} ${hash}`);
  }
  // A prefix ("three/addons/") maps to a directory, so may end in "/".
  const imports = Object.fromEntries(
    Object.entries(manifest.imports ?? {}).filter(([name, to]) =>
      name.endsWith("/") === to.endsWith("/") && plain(to.replace(/\/$/, ""))
    ),
  );
  hashes.push(JSON.stringify(imports));
  const digest = await sha256(new TextEncoder().encode(hashes.join("\n")));
  return { files, imports, problems, digest };
}

/** The import map a panel's page is given, as JSON. */
export function importMap(vendor: Vendor | undefined): string | undefined {
  if (!vendor || Object.keys(vendor.imports).length === 0) return undefined;
  const imports = Object.fromEntries(
    Object.entries(vendor.imports).map(([name, to]) => [name, VENDOR + to]),
  );
  return JSON.stringify({ imports });
}

const TYPES: Record<string, string> = {
  js: "text/javascript; charset=utf-8",
  mjs: "text/javascript; charset=utf-8",
  json: "application/json",
  css: "text/css; charset=utf-8",
};

/**
 * The answer for `/vendor/<path>`: only a file the manifest lists. Its
 * origin may read it (`Access-Control-Allow-Origin: null`), which a module
 * script from a sandboxed page needs; the files are public code, the same
 * for everyone, holding nothing of the user's. A pinned file never changes
 * under its versioned path; helm's own may, with the page.
 */
export function vendorResponse(
  vendor: Vendor | undefined,
  pathname: string,
): Response {
  let path: string;
  try {
    path = decodeURIComponent(pathname.slice(VENDOR.length));
  } catch {
    path = "";
  }
  const file = vendor?.files.get(path);
  if (!file) return new Response("Not found", { status: 404 });
  const ext = path.split(".").at(-1)!.toLowerCase();
  return new Response(file.data, {
    headers: {
      "content-type": TYPES[ext] ?? "text/plain; charset=utf-8",
      "cache-control": file.pinned
        ? "private, max-age=31536000, immutable"
        : "private, no-cache",
      "access-control-allow-origin": "null",
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; sandbox",
      "referrer-policy": "no-referrer",
    },
  });
}

/**
 * helm's own viewer of a 3D model a session's message names
 * (`docs/rich-views.md`, slice 5; `src/host/model-paths.ts`): the page, and
 * the capability it reads the model with.
 *
 * The page is the panel's machinery with no panel: the bridge and the kit
 * (`panel-page.ts`), the import map, and one `<helm-model>`, under a
 * panel's policy. It is served only to helm's own page, as a panel's page
 * is, since it carries the capability. The capability is a MAC over the
 * session and the model's directory, made with the key panels' media use,
 * for a day: it reads that directory, models and textures only, inside the
 * session's directories, and nothing else.
 */

import { createHmac, timingSafeEqual } from "node:crypto";
import { MODEL_FILES, modelDirectory } from "../host/model-paths.ts";
import { MEDIA_CAP_MS } from "./panel-media.ts";

const escape = (text: string) =>
  text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function sign(
  key: Uint8Array,
  session: string,
  dir: string,
  expires: number,
): string {
  return createHmac("sha256", key)
    .update(`model\n${expires}\n${session}\n${dir}`)
    .digest("base64url");
}

/** A capability to read one session's models under `dir`, for a day. */
export function mintModelCap(
  key: Uint8Array,
  session: string,
  dir: string,
  now: number,
): string {
  const expires = now + MEDIA_CAP_MS;
  return `${expires.toString(36)}.${sign(key, session, dir, expires)}`;
}

/**
 * The directory `cap` was minted for, if it holds for `path`: one of the
 * path's own directories, for this session, by this helm, not yet ended.
 */
export function modelCapDirectory(
  key: Uint8Array,
  session: string,
  path: string,
  cap: string,
  now: number,
): string | undefined {
  const match = /^([0-9a-z]{1,12})\.([\w-]{43})$/.exec(cap);
  if (!match || !path.startsWith("/")) return undefined;
  const expires = parseInt(match[1], 36);
  if (!Number.isSafeInteger(expires) || expires <= now) return undefined;
  const given = new TextEncoder().encode(match[2]);
  for (let dir = modelDirectory(path);; dir = modelDirectory(dir)) {
    const wanted = new TextEncoder().encode(sign(key, session, dir, expires));
    if (given.length === wanted.length && timingSafeEqual(given, wanted)) {
      return dir;
    }
    if (dir === "/") return undefined;
  }
}

/** Where the viewer reads, with its capability, less `/a/<path>`. */
export function modelFilesBase(session: string, cap: string): string {
  return `${MODEL_FILES}${encodeURIComponent(session)}/${cap}`;
}

/** The session, capability and whole path a request names, if plainly. */
export function parseModelFilesPath(
  pathname: string,
): { sessionId: string; cap: string; path: string } | undefined {
  if (!pathname.startsWith(MODEL_FILES)) return undefined;
  const [session, cap, kind, ...rest] = pathname.slice(MODEL_FILES.length)
    .split("/");
  if (!session || !cap || kind !== "a" || rest.length === 0) return undefined;
  try {
    const segments = rest.map(decodeURIComponent);
    const plain = (segment: string) =>
      segment !== "" && segment !== "." && segment !== ".." &&
      !/[\/\\\0]/.test(segment);
    if (!segments.every(plain)) return undefined;
    return {
      sessionId: decodeURIComponent(session),
      cap,
      path: `/${segments.join("/")}`,
    };
  } catch {
    return undefined;
  }
}

/** Formats a printer or CAD writes with Z up; the rest are Y up. */
const Z_UP = /\.(stl|3mf|gcode|gco)$/i;

/**
 * The viewer's own html: one model filling the frame, in colours of its
 * own, since the side panel sends no theme.
 */
export function modelViewHtml(path: string): string {
  const name = path.split("/").at(-1)!;
  return `<!doctype html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(name)}</title>
<style>
:root { --text: CanvasText; --muted: GrayText; --accent: #5b8def;
  --line: color-mix(in srgb, CanvasText 18%, transparent);
  --raised: Canvas; --bg: Canvas; }
html, body { background: Canvas; }
helm-model { margin: 0; }
</style></head><body>
<helm-model name="view" fill src="${escape(path)}"${
    Z_UP.test(path) ? ' up="z"' : ""
  }></helm-model>
</body></html>`;
}

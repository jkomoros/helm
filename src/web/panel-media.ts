/**
 * Serving a panel's media (`src/host/panel-media.ts` says which files):
 * the capability a panel's page asks with, and the answer, whole or a range
 * of it. See `docs/agent-panels.md`, Step 6.
 *
 * Why a capability. A panel's page runs in an opaque origin, so its request
 * for a video says only that it comes from another site, as a request from
 * any web page would, and helm has no cookie to tell them apart. So the
 * address itself carries the right to read: helm mints it when it serves
 * the panel's page to its own page, for that panel alone and for a day, and
 * it reads that panel's session's media and nothing else. It is a MAC over
 * the panel and the time it ends, so nothing is kept, and one minted before
 * a restart still holds after it.
 */

import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { PanelMediaFile } from "../host/panel-media.ts";

/** Where a panel's page asks for its media: `<prefix><panel>/<capability>`. */
export const PANEL_MEDIA = "/panel-media/";

/** How long a capability holds. The page is reloaded before it ends. */
export const MEDIA_CAP_MS = 24 * 60 * 60 * 1000;

/** When the page asks to be reloaded, for a new one. */
export const MEDIA_REFRESH_MS = MEDIA_CAP_MS - 60 * 60 * 1000;

/**
 * The key capabilities are signed with: made from the local key, so it
 * outlives a restart without a file of its own, and says nothing of that
 * key. With no local key (a test), one that lasts as long as the server.
 */
export function mediaKey(localKey: string | undefined): Uint8Array {
  return localKey === undefined
    ? randomBytes(32)
    : createHmac("sha256", localKey).update("helm panel media").digest();
}

function sign(key: Uint8Array, panelId: string, expires: number): string {
  return createHmac("sha256", key).update(`${expires}\n${panelId}`)
    .digest("base64url");
}

/** A capability to read one panel's media until `MEDIA_CAP_MS` from `now`. */
export function mintMediaCap(
  key: Uint8Array,
  panelId: string,
  now: number,
): string {
  const expires = now + MEDIA_CAP_MS;
  return `${expires.toString(36)}.${sign(key, panelId, expires)}`;
}

/** Whether `cap` was minted for this panel, by this helm, and still holds. */
export function mediaCapHolds(
  key: Uint8Array,
  panelId: string,
  cap: string,
  now: number,
): boolean {
  const match = /^([0-9a-z]{1,12})\.([\w-]{43})$/.exec(cap);
  if (!match) return false;
  const expires = parseInt(match[1], 36);
  if (!Number.isSafeInteger(expires) || expires <= now) return false;
  const given = new TextEncoder().encode(match[2]);
  const wanted = new TextEncoder().encode(sign(key, panelId, expires));
  return given.length === wanted.length && timingSafeEqual(given, wanted);
}

/**
 * Where a panel's page asks how old a file is, and how big: a media file it
 * may show, or a file its agent declared for it to read, with the same
 * capability (`<prefix><panel>/<capability>?path=`). The answer is those two
 * numbers and helm's clock, never the file's bytes, so a page that may only
 * show a frame can still say truthfully when it was written.
 */
export const PANEL_INFO = "/panel-info/";

/** Where a panel's page asks for a file's age, less the `?path=`. */
export function panelInfoBase(panelId: string, cap: string): string {
  return `${PANEL_INFO}${encodeURIComponent(panelId)}/${cap}`;
}

/** Where a panel's page asks, with its capability, less the `?path=`. */
export function panelMediaBase(panelId: string, cap: string): string {
  return `${PANEL_MEDIA}${encodeURIComponent(panelId)}/${cap}`;
}

/** The panel and capability a request's path names, if it is such a path. */
export function parsePanelMediaPath(
  pathname: string,
  prefix = PANEL_MEDIA,
): { panelId: string; cap: string } | undefined {
  if (!pathname.startsWith(prefix)) return undefined;
  const parts = pathname.slice(prefix.length).split("/");
  if (parts.length !== 2 || !parts[0] || !parts[1]) return undefined;
  try {
    return { panelId: decodeURIComponent(parts[0]), cap: parts[1] };
  } catch {
    return undefined;
  }
}

/**
 * What a panel's policy may load media and images from: this panel's own
 * media, at the host the request named, and nothing else of helm's.
 * `'self'` would let in every helm route, and browsers differ on what it
 * means in a sandboxed page, so the address is spelled out, under either
 * scheme (behind `tailscale serve` helm cannot tell which the browser used).
 * Empty if the panel or the host is not plainly a name.
 */
export function panelMediaSources(panelId: string, headers: Headers): string {
  return panelSources(PANEL_MEDIA, panelId, headers);
}

/**
 * Where a panel's page may ask how old a file is (`helm.fileInfo`): this
 * panel's own info route, and nothing else of helm's. The page's one other
 * `connect-src`, beside its declared files.
 */
export function panelInfoSources(panelId: string, headers: Headers): string {
  return panelSources(PANEL_INFO, panelId, headers);
}

function panelSources(
  prefix: string,
  panelId: string,
  headers: Headers,
): string {
  if (!/^[\w.-]+$/.test(panelId)) return "";
  const hosts = new Set(
    [headers.get("host"), headers.get("x-forwarded-host")]
      .filter((host): host is string =>
        host !== null && /^[\w.\-\[\]:]+$/.test(host)
      ),
  );
  return [...hosts].flatMap((host) =>
    ["http", "https"].map((scheme) => `${scheme}://${host}${prefix}${panelId}/`)
  ).join(" ");
}

/**
 * The bytes a `Range` header asks for, of a file of `size`: a range, or
 * "whole" where there is no header or one helm does not follow (several
 * ranges, another unit, nonsense), or "none" where it starts past the end.
 */
export function byteRange(
  header: string | null,
  size: number,
): { start: number; end: number } | "whole" | "none" {
  const match = header === null
    ? null
    : /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match || (match[1] === "" && match[2] === "")) return "whole";
  if (match[1] === "") {
    const last = Number(match[2]);
    if (last === 0 || size === 0) return "none";
    return { start: Math.max(0, size - last), end: size - 1 };
  }
  const start = Number(match[1]);
  const end = match[2] === "" ? size - 1 : Math.min(Number(match[2]), size - 1);
  if (!Number.isSafeInteger(start) || Number.isNaN(end)) return "whole";
  if (start >= size) return "none";
  if (end < start) return "whole";
  return { start, end };
}

/** `length` bytes of an open file from `start`, closing it when done. */
function stream(
  file: Deno.FsFile,
  start: number,
  length: number,
): ReadableStream<Uint8Array> {
  let left = length;
  let sought = false;
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    file.close();
  };
  return new ReadableStream({
    async pull(controller) {
      try {
        if (!sought) {
          await file.seek(start, Deno.SeekMode.Start);
          sought = true;
        }
        const chunk = new Uint8Array(Math.min(left, 256 * 1024));
        const read = left === 0 ? null : await file.read(chunk);
        // Shorter than it was when asked: what there is, is all.
        if (read === null) {
          close();
          controller.close();
          return;
        }
        left -= read;
        controller.enqueue(chunk.subarray(0, read));
        if (left === 0) {
          close();
          controller.close();
        }
      } catch (error) {
        close();
        controller.error(error);
      }
    },
    cancel: close,
  });
}

/**
 * The answer for an open media file: all of it, or the range asked for, so
 * a player can seek and a phone can stream. Media is never given headers
 * that let a page's script read it (no `Access-Control-Allow-Origin`): a
 * page can show it, not read it. A file a panel's agent declared for its
 * page to read (`readable`, `panel-files.ts`) is, to the page's opaque
 * origin alone, and is never kept.
 */
export function mediaResponse(
  media: PanelMediaFile,
  rangeHeader: string | null,
  readable = false,
  ifNoneMatch: string | null = null,
): Response {
  const { file, size, type, mtime } = media;
  const headers: Record<string, string> = {
    "content-type": type,
    "accept-ranges": "bytes",
    // The file may change under the same path: a browser asks again each
    // time, and the tag below makes asking cheap when it has not.
    "cache-control": readable ? "no-store" : "private, no-cache",
    "x-content-type-options": "nosniff",
    "content-security-policy": "default-src 'none'; sandbox",
    "referrer-policy": "no-referrer",
    ...(readable
      ? {
        "access-control-allow-origin": "null",
        "access-control-expose-headers": "last-modified, etag, x-helm-mtime",
      }
      : {}),
  };
  if (mtime !== undefined) {
    // When the file was written, so a page can tell a live feed from one
    // whose writer stopped (`docs/agent-panels.md`, live feeds).
    headers["last-modified"] = new Date(mtime).toUTCString();
    headers["etag"] = fileTag(size, mtime);
    headers["x-helm-mtime"] = String(mtime);
    if (
      rangeHeader === null && ifNoneMatch !== null &&
      ifNoneMatch.split(",").some((tag) => tag.trim() === headers["etag"])
    ) {
      file.close();
      const { "content-type": _, ...rest } = headers;
      return new Response(null, { status: 304, headers: rest });
    }
  }
  const range = byteRange(rangeHeader, size);
  if (range === "none") {
    file.close();
    return new Response(null, {
      status: 416,
      headers: { ...headers, "content-range": `bytes */${size}` },
    });
  }
  const start = range === "whole" ? 0 : range.start;
  const end = range === "whole" ? size - 1 : range.end;
  const length = end - start + 1;
  headers["content-length"] = String(length);
  if (range !== "whole") {
    headers["content-range"] = `bytes ${start}-${end}/${size}`;
  }
  return new Response(stream(file, start, length), {
    status: range === "whole" ? 200 : 206,
    headers,
  });
}

/** A file's tag, from its size and when it was written. */
export function fileTag(size: number, mtime: number): string {
  return `W/"${size.toString(36)}-${Math.floor(mtime).toString(36)}"`;
}

/**
 * The answer to a page's `helm.fileInfo`: when the file was written, its
 * size, and helm's clock now, so the page reckons the file's age without
 * trusting its own device's clock. Closes the file; never its bytes.
 */
export function infoResponse(media: PanelMediaFile, now: number): Response {
  media.file.close();
  return new Response(
    JSON.stringify({ mtime: media.mtime ?? null, size: media.size, now }),
    {
      headers: {
        "content-type": "application/json",
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
        "referrer-policy": "no-referrer",
        "access-control-allow-origin": "null",
      },
    },
  );
}

/**
 * Why a picture of a panel's page will not load, for that page to say in its
 * place (`panelMediaMissing`): readable by the page, as an age is.
 */
export function missingResponse(missing: string): Response {
  return new Response(JSON.stringify({ missing }), {
    status: 404,
    headers: {
      "content-type": "application/json",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
      "access-control-allow-origin": "null",
    },
  });
}

/**
 * Serving the files a panel's page reads (`src/host/panel-files.ts` says
 * which): the address, and the policy's sources for it and for `/vendor/`.
 * The capability is the one a panel's media is read with
 * (`panel-media.ts`): minted when helm's page is given the panel's page,
 * for that panel alone, for a day. See `docs/rich-views.md`, layer 1.
 *
 * The address holds the file's path in its own path, so references inside
 * a served file (a `.gltf` naming its `.bin`) resolve to the same route:
 *
 *   /panel-files/<panel>/<capability>/r/<path from the working directory>
 *   /panel-files/<panel>/<capability>/a/<whole path, less its first "/">
 */

import { VENDOR } from "./vendor.ts";

/** Where a panel's page asks for a file it reads. */
export const PANEL_FILES = "/panel-files/";

/** Where a panel's page asks, with its capability, less the path. */
export function panelFilesBase(panelId: string, cap: string): string {
  return `${PANEL_FILES}${encodeURIComponent(panelId)}/${cap}`;
}

/**
 * The panel, capability and path a request's path names, if it is such a
 * path: every segment present, none `.` or `..`, none hiding a slash or a
 * NUL behind its encoding. The path is relative unless it was named whole.
 */
export function parsePanelFilesPath(
  pathname: string,
): { panelId: string; cap: string; path: string } | undefined {
  if (!pathname.startsWith(PANEL_FILES)) return undefined;
  const [panel, cap, kind, ...rest] = pathname.slice(PANEL_FILES.length)
    .split("/");
  if (!panel || !cap || (kind !== "r" && kind !== "a") || rest.length === 0) {
    return undefined;
  }
  try {
    const segments = rest.map(decodeURIComponent);
    const plain = (segment: string) =>
      segment !== "" && segment !== "." && segment !== ".." &&
      !/[\/\\\0]/.test(segment);
    if (!segments.every(plain)) return undefined;
    const joined = segments.join("/");
    return {
      panelId: decodeURIComponent(panel),
      cap,
      path: kind === "a" ? `/${joined}` : joined,
    };
  } catch {
    return undefined;
  }
}

/** The hosts a request named, plainly: what a policy's sources are built on. */
function hostsOf(headers: Headers): string[] {
  return [
    ...new Set(
      [headers.get("host"), headers.get("x-forwarded-host")]
        .filter((host): host is string =>
          host !== null && /^[\w.\-\[\]:]+$/.test(host)
        ),
    ),
  ];
}

/** Sources for a path prefix of helm's, under either scheme. */
export function sourcesFor(prefix: string, headers: Headers): string {
  return hostsOf(headers).flatMap((host) =>
    ["http", "https"].map((scheme) => `${scheme}://${host}${prefix}`)
  ).join(" ");
}

/**
 * What a panel's policy may read files from: this panel's own route, and
 * nothing else of helm's. Empty if the panel is not plainly a name.
 */
export function panelFilesSources(panelId: string, headers: Headers): string {
  if (!/^[\w.-]+$/.test(panelId)) return "";
  return sourcesFor(`${PANEL_FILES}${panelId}/`, headers);
}

/** What a panel's policy may load vendored modules from. */
export function vendorSources(headers: Headers): string {
  return sourcesFor(VENDOR, headers);
}

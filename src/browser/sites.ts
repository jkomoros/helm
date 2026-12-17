/**
 * The sites a session may use helm's browser on. A site is a host name, and
 * stands for itself and every host under it: `example.com` lets in
 * `app.example.com` too, and not `example.com.evil.test`.
 */

/** The most sites one session is given. */
export const SITES_MAX = 20;

/**
 * A site as the user or an agent wrote it (`Example.com`, `https://example.com/x`,
 * `*.example.com`), as a bare host name; `null` if it is not one.
 */
export function siteOf(written: string): string | null {
  const text = written.trim().toLowerCase().replace(/^\*\./, "");
  if (!text) return null;
  let host: string;
  try {
    host =
      new URL(/^[a-z][a-z0-9+.-]*:\/\//.test(text) ? text : `https://${text}`)
        .hostname;
  } catch {
    return null;
  }
  host = host.replace(/\.$/, "");
  // A name with a dot, or localhost: not a bare word, which would let in a
  // whole top-level domain.
  return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host) || host === "localhost"
    ? host
    : null;
}

/** A written list of sites (commas, spaces or lines between them), cleaned. */
export function sitesOf(written: string): { sites: string[]; bad: string[] } {
  const sites = new Set<string>();
  const bad: string[] = [];
  for (const each of written.split(/[\s,]+/).filter(Boolean)) {
    const site = siteOf(each);
    if (site) sites.add(site);
    else bad.push(each);
  }
  return { sites: [...sites].sort(), bad };
}

/**
 * Whether `url` is on one of `sites`. `null` for sites is every site. Only a
 * web address is ever on a site.
 */
export function siteAllows(
  sites: readonly string[] | null,
  url: string,
): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return false;
  if (sites === null) return true;
  const host = parsed.hostname.toLowerCase().replace(/\.$/, "");
  return sites.some((site) => host === site || host.endsWith(`.${site}`));
}

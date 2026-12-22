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
 * Identity providers' own sign-in hops. A sign-in at one of them passes the
 * tab through other hosts of the same provider's (Google's sets its session
 * on accounts.youtube.com, and on the country site's accounts host) before it
 * comes back. A grant kept to the one host the agent named stopped the
 * sign-in half way, and an agent cannot be expected to know the rest. So a
 * grant that covers a provider's sign-in host covers its hops too, and the
 * card the user answers says so (`signInHopsOf`): the grant is widened only
 * by what the user is shown.
 *
 * A hop is a site, or ends in `.*` for the provider's country sites
 * (`accounts.google.*`: `accounts.google.de`, `accounts.google.co.uk`). Only
 * where the tab itself goes is kept to sites, so a provider's frames and
 * static hosts need no entry. GitHub's sign-in stays on github.com, and needs
 * none.
 */
export const SIGN_IN_HOPS: readonly {
  provider: string;
  /** The hosts a sign-in starts on: a grant covering one brings the hops. */
  signIn: readonly string[];
  hops: readonly string[];
}[] = [
  {
    provider: "Google",
    signIn: ["accounts.google.com"],
    hops: [
      "accounts.youtube.com",
      "accounts.google.*",
      "myaccount.google.com",
      "gds.google.com",
    ],
  },
  {
    provider: "Microsoft",
    signIn: [
      "login.microsoftonline.com",
      "login.live.com",
      "login.microsoft.com",
    ],
    hops: [
      "login.microsoftonline.com",
      "login.live.com",
      "login.microsoft.com",
      "account.live.com",
    ],
  },
  {
    provider: "Apple",
    signIn: ["appleid.apple.com", "idmsa.apple.com", "account.apple.com"],
    hops: ["appleid.apple.com", "idmsa.apple.com", "account.apple.com"],
  },
];

function covers(site: string, host: string): boolean {
  return host === site || host.endsWith(`.${site}`);
}

function hopCovers(hop: string, host: string): boolean {
  if (!hop.endsWith(".*")) return covers(hop, host);
  const base = hop.slice(0, -2);
  if (!host.startsWith(`${base}.`)) return false;
  // A country's own domain, as `de` or `co.uk`: never a name under it.
  return /^((co|com)\.)?[a-z]{2}$/.test(host.slice(base.length + 1));
}

/** The providers whose sign-in hosts `sites` cover. */
function providersFor(sites: readonly string[]) {
  return SIGN_IN_HOPS.filter(({ signIn }) =>
    signIn.some((host) => sites.some((site) => covers(site, host)))
  );
}

/**
 * What a grant of `sites` covers beyond them, for the card the user answers:
 * one line per provider, as "Google's sign-in hops: accounts.youtube.com, …".
 */
export function signInHopsOf(sites: readonly string[]): string[] {
  return providersFor(sites).flatMap(({ provider, hops }) => {
    const more = hops.filter((hop) => !sites.some((site) => covers(site, hop)))
      .map((hop) => hop.endsWith(".*") ? `${hop} (country sites)` : hop);
    return more.length > 0
      ? [`${provider}'s sign-in hops: ${more.join(", ")}`]
      : [];
  });
}

/**
 * Whether `url` is on one of `sites`, or on a sign-in hop they bring
 * (`SIGN_IN_HOPS`). `null` for sites is every site. Only a web address is
 * ever on a site.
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
  return sites.some((site) => covers(site, host)) ||
    providersFor(sites).some(({ hops }) =>
      hops.some((hop) => hopCovers(hop, host))
    );
}

/**
 * Whether a window a page opened while a session holds the browser, kept for
 * the user to sign in, may go to `url` before they take it over: one of
 * `sites` or a hop they bring, any known provider's sign-in host or hop
 * (`SIGN_IN_HOPS`), or Firebase's auth handler (`/__/auth/`) on Firebase's
 * own hosts (`<project>.firebaseapp.com`, `<project>.web.app`); one on a
 * custom domain is a site to grant. Only https for the last two.
 */
export function signInWindowAllows(
  sites: readonly string[] | null,
  url: string,
): boolean {
  if (siteAllows(sites, url)) return true;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:") return false;
  const host = parsed.hostname.toLowerCase().replace(/\.$/, "");
  const firebase = covers("firebaseapp.com", host) || covers("web.app", host);
  return (firebase && parsed.pathname.startsWith("/__/auth/")) ||
    SIGN_IN_HOPS.some(({ signIn, hops }) =>
      signIn.some((each) => covers(each, host)) ||
      hops.some((hop) => hopCovers(hop, host))
    );
}

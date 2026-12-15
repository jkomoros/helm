/**
 * Where helm is on the tailnet, if `tailscale serve` puts it there. A page
 * opened at that address works on every device on the tailnet, this Mac
 * included, so it is the address worth opening and copying.
 */

/** The Tailscale CLI inside the Mac app, as `deno task open` may run it. */
export const TAILSCALE = "/Applications/Tailscale.app/Contents/MacOS/Tailscale";

interface ServeStatus {
  Web?: Record<string, { Handlers?: Record<string, { Proxy?: string }> }>;
}

/**
 * The HTTPS address whose root `tailscale serve` proxies to helm's loopback
 * port, from `tailscale serve status --json`; null when there is none.
 */
export function tailnetUrl(status: unknown, port: number): string | null {
  const web = (status as ServeStatus | null)?.Web ?? {};
  const targets = new Set(
    ["127.0.0.1", "localhost"].flatMap((host) => [
      `http://${host}:${port}`,
      `http://${host}:${port}/`,
    ]),
  );
  for (const [hostPort, { Handlers }] of Object.entries(web)) {
    const proxy = Handlers?.["/"]?.Proxy;
    if (!proxy || !targets.has(proxy)) continue;
    const [host, servedPort] = hostPort.split(":");
    return servedPort === "443"
      ? `https://${host}/`
      : `https://${host}:${servedPort}/`;
  }
  return null;
}

/** Asks the Tailscale CLI where helm is served; null if it cannot say. */
export async function findTailnetUrl(port: number): Promise<string | null> {
  try {
    const { success, stdout } = await new Deno.Command(TAILSCALE, {
      args: ["serve", "status", "--json"],
      stdout: "piped",
      stderr: "null",
    }).output();
    if (!success) return null;
    return tailnetUrl(JSON.parse(new TextDecoder().decode(stdout)), port);
  } catch {
    // Not installed, or not running.
    return null;
  }
}

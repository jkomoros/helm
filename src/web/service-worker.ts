/**
 * The page's service worker, for one thing only: a reload while helm is
 * restarting. Behind `tailscale serve` that reload gets an empty 502, and on
 * loopback no answer at all; either would leave a blank page that nothing
 * ever reloads. The worker puts a small "restarting" page in its place,
 * which asks helm until it answers and then reloads.
 *
 * It caches nothing and touches no request but a page load, which it passes
 * through unchanged whenever helm answers.
 */

/** The page shown in place of a dead load, in helm's colours. */
export const RESTARTING_PAGE = `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>helm · restarting</title>
<style>
:root { --bg: #fbfaf8; --text: #1d1c1a; --muted: #6d6a64; --accent: #2f5fd0; }
@media (prefers-color-scheme: dark) {
  :root { --bg: #17181a; --text: #e8e6e1; --muted: #9a968f; --accent: #6f95f0; }
}
html, body { height: 100%; margin: 0; background: var(--bg); }
body { display: grid; place-content: center; text-align: center;
  font: 14px -apple-system, system-ui, sans-serif; color: var(--text); }
p { margin: 0.4em 2em; }
.detail { color: var(--muted); font-size: 12px; }
.dot { display: inline-block; width: 8px; height: 8px; border-radius: 50%;
  background: var(--accent); margin-right: 0.6em; vertical-align: middle;
  animation: pulse 1.2s ease-in-out infinite; }
@keyframes pulse { 50% { opacity: 0.25; } }
</style>
<p><span class="dot"></span>helm is restarting…</p>
<p class="detail">This page reloads once it answers.</p>
<script>
const waits = [500, 1000, 1000, 2000, 2000, 3000, 5000];
let tries = 0;
async function ask() {
  try {
    const response = await fetch("/version", { cache: "no-store" });
    if (response.ok) return location.reload();
  } catch {}
  setTimeout(ask, waits[Math.min(tries++, waits.length - 1)]);
}
setTimeout(ask, 500);
</script>
</html>
`;

export const SERVICE_WORKER =
  `// helm's service worker: see src/web/service-worker.ts.
const RESTARTING_PAGE = ${JSON.stringify(RESTARTING_PAGE)};

function restarting() {
  return new Response(RESTARTING_PAGE, {
    status: 503,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "content-security-policy": "default-src 'none'; " +
        "script-src 'unsafe-inline'; style-src 'unsafe-inline'; " +
        "connect-src 'self'; base-uri 'none'; form-action 'none'",
    },
  });
}

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});
self.addEventListener("fetch", (event) => {
  if (event.request.mode !== "navigate") return;
  event.respondWith(
    fetch(event.request).then(
      // 502 to 504 are a proxy's word that helm is not there. A 500 is
      // helm's own, and passes, so a broken page cannot loop.
      (response) =>
        response.status >= 502 && response.status <= 504
          ? restarting()
          : response,
      () => restarting(),
    ),
  );
});
`;

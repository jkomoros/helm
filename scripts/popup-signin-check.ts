/**
 * Checks, in a real Chrome, that a sign-in popup a page opens while a session
 * holds helm's browser works: kept for the user, its opener link intact, and
 * closed back to the tab by the provider. Two local servers stand in for a
 * site and its sign-in provider, on different origins (as a Firebase app and
 * its auth handler are). No agent and no quota: the session's tools are
 * called directly.
 *
 *   deno run -A scripts/popup-signin-check.ts
 *
 * - "auto": a sign-in that needs nobody (already signed in at the provider)
 *   hops once, posts the user back to the opener and closes itself.
 * - "user": one that waits for the user; the session hands over, the user's
 *   view is shown the popup, clicks in it, and it posts back and closes.
 *
 * Chrome is $CHROME, else the Mac's Google Chrome, on a throwaway profile.
 * Exits 1 on a failure.
 */

import { Browser } from "../src/browser/browser.ts";
import { browserTools } from "../src/host/browser-tools.ts";
import type { ViewState } from "../src/browser/view.ts";

const chrome = Deno.env.get("CHROME") ??
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

function listen(handler: (url: URL) => string): Deno.HttpServer<Deno.NetAddr> {
  return Deno.serve(
    { hostname: "127.0.0.1", port: 0, onListen() {} },
    (req) =>
      new Response(handler(new URL(req.url)), {
        headers: { "content-type": "text/html" },
      }),
  );
}

// The provider, on localhost: another origin than the site's 127.0.0.1.
const provider = listen((url) => {
  const finish = `window.opener.postMessage({ user: "alice" }, "*");
    window.close();`;
  if (url.pathname === "/hop") {
    return `<title>Signing in</title><script>${finish}</script>`;
  }
  return url.searchParams.get("mode") === "auto"
    ? `<title>Sign in</title><script>
        setTimeout(() => location.href = "/hop", 200);</script>`
    : `<title>Sign in</title><button id="go" style="position:fixed;inset:0;
        width:100%;height:100%;font-size:40px"
        onclick='${finish}'>Continue as alice</button>`;
});
const providerAt = `http://localhost:${provider.addr.port}`;

const site = listen((url) => {
  const mode = url.searchParams.get("mode") ?? "auto";
  return `<title>App</title>
    <button onclick="w = window.open('${providerAt}/auth?mode=${mode}',
      'auth', 'width=500,height=600')">Sign in</button>
    <button onclick="window.open('http://[::1]:9/elsewhere', 'off',
      'width=500,height=600')">Off site</button>
    <a href="${providerAt}/auth?mode=user" target="_blank">Docs</a>
    <p id="s">signed out</p>
    <script>
      let w = null;
      addEventListener("message", (e) => {
        if (e.origin === "${providerAt}" && e.source === w) {
          s.textContent = "signed in as " + e.data.user;
        }
      });
      setInterval(() => {
        if (w && w.closed && s.textContent === "signed out") {
          s.textContent = "popup closed by user";
        }
      }, 100);
    </script>`;
});
const siteAt = `http://127.0.0.1:${site.addr.port}`;

const browser = new Browser({
  executable: chrome,
  profileDir: await Deno.makeTempDir({ prefix: "helm-popup-check-" }),
});
const tools = new Map(
  browserTools({
    browser,
    sessionId: "one",
    refusal: () => null,
    // The site and its provider (as a grant of a Firebase app and its auth
    // domain would be); [::1] stands for any other site.
    sites: () => ["127.0.0.1", "localhost"],
    request: () => Promise.resolve({ text: "" }),
    titleOf: (id) => id,
  }).map((tool) => [tool.name, tool]),
);
const run = async (name: string, args: Record<string, unknown> = {}) => {
  const outcome = await tools.get(name)!.run(args);
  if (outcome.isError) throw new Error(`${name}: ${outcome.text}`);
  return outcome.text;
};

let failed = false;
function check(ok: boolean, what: string, detail = ""): void {
  console.log(
    `${ok ? "ok  " : "FAIL"} ${what}${ok || !detail ? "" : `\n${detail}`}`,
  );
  if (!ok) failed = true;
}

async function eventually(read: () => Promise<string>, want: string) {
  let text = "";
  for (let tries = 0; tries < 50; tries++) {
    text = await read();
    if (text.includes(want)) return text;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  return text;
}

function refOf(snapshot: string, name: string): number {
  const line = snapshot.split("\n").find((each) => each.includes(name));
  const ref = line?.match(/\[ref=(\d+)\]/)?.[1];
  if (!ref) throw new Error(`No ref for ${name} in:\n${snapshot}`);
  return Number(ref);
}

try {
  // A sign-in that needs nobody.
  await run("browser_navigate", { url: `${siteAt}/?mode=auto` });
  let snapshot = await run("browser_snapshot");
  const clicked = await run("browser_click", {
    ref: refOf(snapshot, "Sign in"),
  });
  snapshot = await eventually(() => run("browser_snapshot"), "signed in as");
  check(
    snapshot.includes("signed in as alice"),
    "auto: the popup posted back to its opener and closed itself",
    `${clicked}\n${snapshot}`,
  );

  // A link's new window cannot reach its opener: closed, as before.
  await run("browser_navigate", { url: `${siteAt}/?mode=user` });
  snapshot = await run("browser_snapshot");
  const link = await run("browser_click", { ref: refOf(snapshot, "Docs") });
  const afterLink = await run("browser_snapshot");
  check(
    `${link}\n${afterLink}`.includes("opened a new window, which was closed"),
    "link: a target=_blank window is closed",
    `${link}\n${afterLink}`,
  );

  // A popup that goes to a site neither granted nor a sign-in's.
  snapshot = await run("browser_snapshot");
  const off = await run("browser_click", { ref: refOf(snapshot, "Off site") });
  const afterOff = await eventually(
    async () => `${off}\n${await run("browser_snapshot")}`,
    "went to",
  );
  check(
    afterOff.includes("went to [::1]:9"),
    "off site: the popup is stopped and closed, and the agent told",
    afterOff,
  );

  // One that waits for the user.
  await run("browser_navigate", { url: `${siteAt}/?mode=user` });
  snapshot = await run("browser_snapshot");
  const told = await run("browser_click", { ref: refOf(snapshot, "Sign in") });
  const later = await run("browser_snapshot");
  check(
    `${told}\n${later}`.includes("keeps for the user"),
    "user: the agent is told the window is kept for the user",
    `${told}\n${later}`,
  );
  check(later.includes("signed out"), "user: still signed out", later);
  const started = Date.now();
  await run("browser_screenshot");
  const took = Date.now() - started;
  check(
    took < 4000,
    `user: a screenshot of the tab under the kept popup takes ${took} ms`,
  );

  const states: ViewState[] = [];
  const viewer = browser.open("alice@example.com", {
    frame: () => {},
    state: (state) => states.push(state),
  });
  await viewer.takeOver();
  for (let tries = 0; tries < 50; tries++) {
    if (states.at(-1)?.windows.find((w) => w.shown && !w.tab)) break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  const shown = states.at(-1)?.windows.find((w) => w.shown);
  check(
    shown !== undefined && !shown.tab,
    "user: taking over shows the popup",
    JSON.stringify(states.at(-1)?.windows),
  );
  for (const type of ["mousePressed", "mouseReleased"] as const) {
    viewer.input({
      kind: "mouse",
      type,
      x: 100,
      y: 100,
      button: "left",
      buttons: type === "mousePressed" ? 1 : 0,
      clickCount: 1,
      deltaX: 0,
      deltaY: 0,
      modifiers: 0,
    });
  }
  for (let tries = 0; tries < 50; tries++) {
    if (states.at(-1)?.windows.length === 0) break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  check(
    states.at(-1)?.windows.length === 0,
    "user: the popup closed itself, and the view is back on the tab",
    JSON.stringify(states.at(-1)?.windows),
  );
  await viewer.handBack();
  viewer.close();
  snapshot = await eventually(() => run("browser_snapshot"), "signed in as");
  check(
    snapshot.includes("signed in as alice"),
    "user: the tab is signed in after the hand-back",
    snapshot,
  );
} catch (error) {
  check(false, "the check ran", String(error));
} finally {
  await browser.close();
  await site.shutdown();
  await provider.shutdown();
}
Deno.exit(failed ? 1 : 0);

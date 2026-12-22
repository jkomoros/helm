// A park on a page in helm's browser (`park_until`'s `browser` kind): the
// session that holds the tab waits until it has (or lacks) an element
// matching a selector, looked at on each load and on a slow clock, also
// while the user has taken the browser over, and woken with the site alone.
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { Browser } from "../src/browser/browser.ts";
import { Cdp, type Launched } from "../src/browser/cdp.ts";
import type { InputOrigin } from "../src/host/types.ts";
import { urlMatches } from "../src/host/waits.ts";
import { rig, settle } from "./bus-rig.ts";

type Json = Record<string, unknown>;
type Rig = Awaited<ReturnType<typeof rig>>;

/**
 * A Chrome whose tab is at `chrome.url` and has the elements `chrome.has`
 * names, which refuses a selector with `!!` in it, as Chrome refuses one it
 * cannot parse. Records the methods it is sent.
 */
function fakeChrome() {
  const sent: string[] = [];
  const chrome = {
    url: "https://example.com/start",
    has: new Set<string>(),
    sent,
    launch,
    emit: (_method: string, _params: Json) => {},
  };
  function launch(): Launched {
    let exit = () => {};
    const cdp: Cdp = new Cdp((text) => {
      const { id, method, params } = JSON.parse(text);
      sent.push(method);
      const answers: Record<string, () => Json> = {
        "Target.getTargets": () => ({
          targetInfos: [{ targetId: "tab", type: "page", url: "about:blank" }],
        }),
        "Target.attachToTarget": () => ({ sessionId: "tab-session" }),
        "Page.getFrameTree": () => ({
          frameTree: { frame: { id: "main", url: chrome.url } },
        }),
        "Page.navigate": () => {
          queueMicrotask(() =>
            cdp.receive(JSON.stringify({
              method: "Page.loadEventFired",
              params: {},
              sessionId: "tab-session",
            }))
          );
          return {};
        },
        "Accessibility.getFullAXTree": () => ({ nodes: [] }),
        "DOM.getDocument": () => ({ root: { nodeId: 1 } }),
        "DOM.querySelector": () => ({
          nodeId: chrome.has.has(params.selector) ? 2 : 0,
        }),
      };
      const refused = method === "DOM.querySelector" &&
        String(params.selector).includes("!!");
      queueMicrotask(() =>
        cdp.receive(JSON.stringify(
          refused
            ? { id, error: { message: "DOM Error while querying" } }
            : { id, result: (answers[method] ?? (() => ({})))() },
        ))
      );
    });
    chrome.emit = (method, params) =>
      cdp.receive(JSON.stringify({ method, params, sessionId: "tab-session" }));
    const exited = new Promise<void>((resolve) => {
      exit = () => {
        cdp.close();
        resolve();
      };
    });
    return {
      cdp,
      exited,
      close: () => {
        exit();
        return Promise.resolve();
      },
    };
  }
  return chrome;
}

async function withBrowser() {
  const chrome = fakeChrome();
  const browser = new Browser({
    executable: "chrome",
    profileDir: Deno.makeTempDirSync({ prefix: "helm-browser-wait-" }),
    launch: chrome.launch,
    settleMs: 0,
  });
  const r = await rig({ sandbox: false, browser });
  return { r, chrome, browser };
}

async function grantedSession(r: Rig) {
  const id = await r.start();
  const granted = await r.execute({
    kind: "set-browser",
    sessionId: id,
    allowed: true,
  });
  assertEquals(granted.status, "succeeded", JSON.stringify(granted));
  return id;
}

const given = (r: Rig, id: string) =>
  r.driver.calls.flatMap((call) =>
    call.method === "prompt" && call.id === id
      ? [{ text: call.input.text, origin: call.input.origin as InputOrigin }]
      : []
  );

async function until(check: () => boolean): Promise<void> {
  for (let tries = 0; !check(); tries++) {
    if (tries > 200) throw new Error("it never happened");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

const park = (selector: string, more: Json = {}) => ({
  conditions: [{ kind: "browser", selector, ...more }],
  summary: "signed in",
});

Deno.test("a wait on the page is refused without the tab in hand, or with a selector Chrome refuses", async () => {
  const { r, browser } = await withBrowser();
  try {
    const id = await grantedSession(r);
    const unheld = await r.driver.tool(id, "park_until", park("#me"));
    assert(unheld.isError);
    assertStringIncludes(unheld.text, "do not hold helm's browser");

    await r.driver.tool(id, "browser_snapshot");
    const empty = await r.driver.tool(id, "park_until", park(" "));
    assert(empty.isError);
    assertStringIncludes(empty.text, "CSS selector");
    const bad = await r.driver.tool(id, "park_until", park("div!!"));
    assert(bad.isError);
    assertStringIncludes(bad.text, "does not take `div!!` as a CSS selector");
    const present = await r.driver.tool(
      id,
      "park_until",
      park("#me", { present: "yes" }),
    );
    assert(present.isError);
    assertStringIncludes(present.text, "present must be true or false");
  } finally {
    await browser.close();
    await r.host.stop();
  }
});

Deno.test("a wait on the page met already is not parked on", async () => {
  const { r, chrome, browser } = await withBrowser();
  try {
    const id = await grantedSession(r);
    await r.driver.tool(id, "browser_snapshot");
    chrome.has.add("#me");
    const parked = await r.driver.tool(id, "park_until", park("#me"));
    assertEquals(parked.isError, false, parked.text);
    assertStringIncludes(parked.text, "Not parked");
    // A wait for it to go is parked on while it is there.
    const gone = await r.driver.tool(
      id,
      "park_until",
      park("#me", { present: false }),
    );
    assertEquals(gone.isError, false, gone.text);
    assert(!gone.text.includes("Not parked"), gone.text);
  } finally {
    await browser.close();
    await r.host.stop();
  }
});

Deno.test("while the user signs in in a take-over, the selector appearing wakes the park with the site alone", async () => {
  const { r, chrome, browser } = await withBrowser();
  try {
    const id = await grantedSession(r);
    await r.driver.tool(id, "browser_navigate", {
      url: "https://example.com/start",
    });
    await r.driver.tool(id, "browser_hand_over", { why: "sign in" });
    const parked = await r.driver.tool(id, "park_until", {
      conditions: [
        { kind: "helm", action: "browser-returned" },
        {
          kind: "browser",
          selector: "#account-menu",
          url: "https://app.example.com/*",
        },
      ],
      summary: "signed in",
    });
    assertEquals(parked.isError, false, parked.text);
    r.finish(id, "Over to you.");
    await settle();

    const views: unknown[] = [];
    const viewer = browser.open("alice@example.com", {
      frame: () => {},
      state: (state) => views.push(state),
    });
    await viewer.takeOver();
    // On the wrong address, the selector alone does not meet it.
    chrome.has.add("#account-menu");
    chrome.emit("Page.loadEventFired", {});
    await r.host.waitWatch.browserMoved();
    await settle();
    assertEquals(given(r, id), []);

    // The sign-in lands where the wait looks: the load wakes it at once,
    // the user still holding the browser.
    chrome.url = "https://app.example.com/home?token=SECRET";
    chrome.emit("Page.loadEventFired", {});
    await until(() => given(r, id).length === 1);
    const [woken] = given(r, id);
    assertStringIncludes(woken.text, "https://app.example.com");
    assertStringIncludes(woken.text, "#account-menu");
    assert(!woken.text.includes("SECRET"), woken.text);
    assert(!woken.text.includes("/home"), woken.text);
    assert(browser.hold() !== null, "still the user's");
    viewer.close();
  } finally {
    await browser.close();
    await r.host.stop();
  }
});

Deno.test("a wait on the page wakes when the session no longer holds the browser", async () => {
  const { r, browser } = await withBrowser();
  try {
    const id = await grantedSession(r);
    await r.driver.tool(id, "browser_snapshot");
    const parked = await r.driver.tool(id, "park_until", park("#me"));
    assertEquals(parked.isError, false, parked.text);
    r.finish(id, "Waiting.");
    await settle();
    await browser.release(id);
    await r.host.waitWatch.browserMoved();
    await until(() => given(r, id).length === 1);
    assertStringIncludes(given(r, id)[0].text, "no longer hold");
  } finally {
    await browser.close();
    await r.host.stop();
  }
});

Deno.test("a wait's url is a part of the address, or a glob where only * is wild", () => {
  assert(urlMatches("/dashboard", "https://app.example.com/dashboard?x=1"));
  assert(!urlMatches("/login", "https://app.example.com/dashboard"));
  assert(urlMatches("https://app.example.com/*", "https://app.example.com/a"));
  assert(
    !urlMatches(
      "https://app.example.com/*",
      "https://evil.test/?https://app.example.com/",
    ),
  );
  assert(
    urlMatches("https://*.example.com/a?b=*", "https://x.example.com/a?b=1"),
  );
  assert(
    !urlMatches("https://*.example.com/a?b=*", "https://x.example.com/aXb=1"),
  );
});

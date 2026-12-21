// "Hand me the browser at this step" (docs/design/browser-remote.md, layer 5):
// a session that holds helm's browser hands it to the user with
// `browser_hand_over`, which lists a need with Take over and keeps its lease;
// it parks on `browser-returned`, and the user's hand-back wakes it with the
// site the tab is on, never more.
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { Browser } from "../src/browser/browser.ts";
import { Cdp, type Launched } from "../src/browser/cdp.ts";
import type { ViewState } from "../src/browser/view.ts";
import { HelmApiError, HelmClient } from "../src/api/client.ts";
import { Store } from "../src/host/store.ts";
import {
  type InputOrigin,
  WAITING_ON_USER_KIND,
  workspaceOf,
} from "../src/host/types.ts";
import { BROWSER_INSTRUCTIONS } from "../src/host/browser-tools.ts";
import { DECLINED_HAND_OVER_TEXT } from "../src/shared/browser-hand-over.ts";
import { PageAssets } from "../src/web/assets.ts";
import { serve } from "../src/web/server.ts";
import { TokenStore } from "../src/web/tokens.ts";
import { rig, settle } from "./bus-rig.ts";

type Json = Record<string, unknown>;
type Rig = Awaited<ReturnType<typeof rig>>;

/**
 * A Chrome whose tab is wherever `chrome.url` says, recording what it is
 * sent. Enough of one for the tools and a take-over.
 */
function fakeChrome() {
  const sent: string[] = [];
  const chrome = { url: "https://example.com/start", sent, launch };
  function launch(): Launched {
    let exit = () => {};
    const cdp: Cdp = new Cdp((text) => {
      const { id, method } = JSON.parse(text);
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
      };
      queueMicrotask(() =>
        cdp.receive(
          JSON.stringify({ id, result: (answers[method] ?? (() => ({})))() }),
        )
      );
    });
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

function browserOn(chrome: ReturnType<typeof fakeChrome>): Browser {
  return new Browser({
    executable: "chrome",
    profileDir: Deno.makeTempDirSync({ prefix: "helm-hand-over-" }),
    launch: chrome.launch,
    settleMs: 0,
  });
}

/** A view of the browser, as the web half opens one for the user's page. */
function viewOf(browser: Browser) {
  const states: ViewState[] = [];
  const viewer = browser.open("alice@example.com", {
    frame: () => {},
    state: (state) => states.push(state),
  });
  return { viewer, states };
}

async function until(check: () => boolean): Promise<void> {
  for (let tries = 0; !check(); tries++) {
    if (tries > 200) throw new Error("it never happened");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

const record = (r: Rig, id: string) =>
  r.host.listSessions().find((s) => s.id === id)!;

const needsOf = (r: Rig, id: string) =>
  r.host.needs().filter((need) => need.sessionId === id);

const given = (r: Rig, id: string) =>
  r.driver.calls.flatMap((call) =>
    call.method === "prompt" && call.id === id
      ? [{ text: call.input.text, origin: call.input.origin as InputOrigin }]
      : []
  );

/** A rig with a browser, and a session the user lets use it. */
async function withBrowser(store?: Store, browser?: Browser) {
  const chrome = fakeChrome();
  const ownBrowser = browser ?? browserOn(chrome);
  const r = await rig({
    sandbox: false,
    browser: ownBrowser,
    ...(store ? { store } : {}),
  });
  return { r, chrome, browser: ownBrowser };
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

const WHY = "sign in, so I can read the failing run";

const PARK = {
  conditions: [{ kind: "helm", action: "browser-returned" }],
  summary: "the browser back",
};

Deno.test("the agent is told to hand a step over, not to ask in words", () => {
  assertStringIncludes(BROWSER_INSTRUCTIONS, "browser_hand_over");
  assertStringIncludes(BROWSER_INSTRUCTIONS, "browser-returned");
  assert(!BROWSER_INSTRUCTIONS.includes("say so and ask them"));
});

Deno.test("a hand-over is refused without the browser in hand, and lists nothing", async () => {
  const { r, browser } = await withBrowser();
  try {
    const id = await r.start();
    // No grant: told to get it first.
    const ungranted = await r.driver.tool(id, "browser_hand_over", {
      why: WHY,
    });
    assert(ungranted.isError);
    assertStringIncludes(ungranted.text, "browser_request");

    await r.execute({ kind: "set-browser", sessionId: id, allowed: true });
    // No reason.
    const silent = await r.driver.tool(id, "browser_hand_over", { why: " " });
    assert(silent.isError);
    // Granted, but not holding it.
    const notHeld = await r.driver.tool(id, "browser_hand_over", { why: WHY });
    assert(notHeld.isError);
    assertStringIncludes(notHeld.text, "You do not hold the browser");

    // Another session holds it.
    const other = await grantedSession(r);
    const read = await r.driver.tool(other, "browser_snapshot");
    assertEquals(read.isError, false, read.text);
    const busy = await r.driver.tool(id, "browser_hand_over", { why: WHY });
    assert(busy.isError);
    assertStringIncludes(busy.text, "in use by another session");

    // The user has it in their hands already.
    const view = viewOf(browser);
    await view.viewer.takeOver();
    const held = await r.driver.tool(other, "browser_hand_over", { why: WHY });
    assert(held.isError);
    assertStringIncludes(held.text, "browser-returned");

    // Parking on it needs the browser in hand too.
    const parked = await r.driver.tool(id, "park_until", PARK);
    assert(parked.isError);
    assertStringIncludes(parked.text, "do not hold helm's browser");

    assertEquals(needsOf(r, id), []);
    assertEquals(needsOf(r, other), []);
    view.viewer.close();
  } finally {
    await browser.close();
    await r.host.stop();
  }
});

Deno.test("a hand-over lists Take over, keeps the lease, and the hand-back wakes the park with the site alone", async () => {
  const { r, chrome, browser } = await withBrowser();
  try {
    const id = await grantedSession(r);
    const opened = await r.driver.tool(id, "browser_navigate", {
      url: "https://example.com/start",
    });
    assertEquals(opened.isError, false, opened.text);
    const navigations = chrome.sent.filter((m) => m === "Page.navigate").length;

    const handed = await r.driver.tool(id, "browser_hand_over", { why: WHY });
    assertEquals(handed.isError, false, handed.text);
    assertStringIncludes(handed.text, "browser-returned");
    const action = `Take over the browser on example.com: ${WHY}`;
    assertStringIncludes(handed.text, action);
    // The lease stays, and the page is not cleared.
    assertEquals(browser.holder(), id);
    assertEquals(
      chrome.sent.filter((m) => m === "Page.navigate").length,
      navigations,
    );

    const parked = await r.driver.tool(id, "park_until", PARK);
    assertEquals(parked.isError, false, parked.text);
    r.finish(id, "Handed the sign-in to the user.");
    await settle();

    // One card: the hand-over's, which the park did not replace.
    assertEquals(
      r.host.eventsAfter(id, 0).filter((e) => e.kind === WAITING_ON_USER_KIND)
        .length,
      1,
    );
    assertEquals(record(r, id).awaits, {
      kind: "action",
      action,
      browser: { origin: "https://example.com", why: WHY },
    });
    assertEquals(record(r, id).wait?.user, true);
    const [need] = needsOf(r, id);
    assertEquals(need.kind, "browser");
    assertEquals(need.title, action);
    assertEquals(need.actions.map((a) => a.id), ["take-over", "decline"]);

    // The user takes over: the card stands while they hold it.
    const view = viewOf(browser);
    await view.viewer.takeOver();
    await r.host.waitWatch.tick();
    await settle();
    assertEquals(given(r, id), []);
    assertEquals(needsOf(r, id).length, 1);

    // They sign in somewhere else, and hand it back.
    chrome.url = "https://accounts.example.org/callback?code=SECRET#frag";
    await view.viewer.handBack();
    await until(() => browser.hold() === null);
    await r.host.waitWatch.tick();
    await settle();
    const got = given(r, id);
    assertEquals(got.length, 1, JSON.stringify(got));
    assertStringIncludes(got[0].text, "the user handed the browser back");
    assertStringIncludes(got[0].text, "https://accounts.example.org");
    assert(!got[0].text.includes("SECRET"), got[0].text);
    assert(!got[0].text.includes("callback"), got[0].text);
    assertEquals(needsOf(r, id), []);
    // Still its: it carries on signed in.
    assertEquals(browser.holder(), id);
    view.viewer.close();
  } finally {
    await browser.close();
    await r.host.stop();
  }
});

Deno.test("a take-over that ended by itself clears the card, unparked, and says why", async () => {
  const chrome = fakeChrome();
  let now = Date.parse("2026-01-01T00:00:00Z");
  const browser = new Browser({
    executable: "chrome",
    profileDir: Deno.makeTempDirSync({ prefix: "helm-hand-over-" }),
    launch: chrome.launch,
    settleMs: 0,
    now: () => now,
    takeOver: { idleMs: 20 },
  });
  const { r } = await withBrowser(undefined, browser);
  try {
    const id = await grantedSession(r);
    await r.driver.tool(id, "browser_snapshot");
    await r.driver.tool(id, "browser_hand_over", { why: WHY });
    r.finish(id, "Over to you.");
    await settle();
    assertEquals(needsOf(r, id).length, 1);
    const view = viewOf(browser);
    await view.viewer.takeOver();
    now += 1000;
    await until(() => browser.hold() === null);
    await settle();
    // Answered: nothing is left to take over for it.
    assertEquals(needsOf(r, id), []);
    assertEquals(record(r, id).asks, false);
    // Parking now finds it already back, with why.
    const parked = await r.driver.tool(id, "park_until", PARK);
    assertEquals(parked.isError, false, parked.text);
    assertStringIncludes(parked.text, "Not parked");
    assertStringIncludes(parked.text, "no input for a while");
    assertStringIncludes(parked.text, "https://example.com");
    view.viewer.close();
  } finally {
    await browser.close();
    await r.host.stop();
  }
});

Deno.test("releasing or losing the browser ends the hand-over, and wakes its park", async () => {
  const { r, browser } = await withBrowser();
  try {
    const id = await grantedSession(r);
    await r.driver.tool(id, "browser_snapshot");
    await r.driver.tool(id, "browser_hand_over", { why: WHY });
    assertEquals(needsOf(r, id).length, 1);
    const released = await r.driver.tool(id, "browser_release");
    assertEquals(released.isError, false);
    await settle();
    assertEquals(needsOf(r, id), []);

    // Taken back by the user, while parked on it.
    await r.driver.tool(id, "browser_snapshot");
    await r.driver.tool(id, "browser_hand_over", { why: WHY });
    const parked = await r.driver.tool(id, "park_until", PARK);
    assertEquals(parked.isError, false, parked.text);
    r.finish(id, "Over to you.");
    await settle();
    assertEquals(needsOf(r, id).length, 1);
    await r.execute({ kind: "set-browser", sessionId: id, allowed: false });
    await r.host.waitWatch.tick();
    await settle();
    assertEquals(needsOf(r, id), []);
    const got = given(r, id);
    assertEquals(got.length, 1, JSON.stringify(got));
    assertStringIncludes(got[0].text, "no longer hold helm's browser");
  } finally {
    await browser.close();
    await r.host.stop();
  }
});

Deno.test("a hand-over is worked out from the log: it outlives a restart that keeps the lease, not one that loses it", async () => {
  const store = new Store(":memory:");
  const chrome = fakeChrome();
  const browser = browserOn(chrome);
  let { r } = await withBrowser(store, browser);
  const id = await grantedSession(r);
  await r.driver.tool(id, "browser_snapshot");
  await r.driver.tool(id, "browser_hand_over", { why: WHY });
  const parked = await r.driver.tool(id, "park_until", PARK);
  assertEquals(parked.isError, false, parked.text);
  r.finish(id, "Over to you.");
  await settle();
  await r.host.stop();

  // The host restarts beside a browser that still has its lease.
  ({ r } = await withBrowser(store, browser));
  assertEquals(needsOf(r, id).map((need) => need.kind), ["browser"]);
  await r.host.waitWatch.tick();
  await settle();
  assertEquals(given(r, id), []);
  await r.host.stop();

  // helm restarts as a whole: Chrome and the lease are gone.
  await browser.close();
  ({ r } = await withBrowser(store));
  try {
    assertEquals(needsOf(r, id), []);
    await r.host.waitWatch.tick();
    await settle();
    const got = given(r, id);
    assertEquals(got.length, 1, JSON.stringify(got));
    assertStringIncludes(got[0].text, "no longer hold helm's browser");
  } finally {
    await r.host.stop();
  }
});

Deno.test("Not now tells the agent so, and ends its wait", async () => {
  const { r, browser } = await withBrowser();
  try {
    const id = await grantedSession(r);
    await r.driver.tool(id, "browser_snapshot");
    await r.driver.tool(id, "browser_hand_over", { why: WHY });
    await r.driver.tool(id, "park_until", PARK);
    r.finish(id, "Over to you.");
    await settle();
    await r.execute({
      kind: "prompt",
      sessionId: id,
      text: DECLINED_HAND_OVER_TEXT,
    });
    await settle();
    assertEquals(needsOf(r, id), []);
    assertEquals(record(r, id).wait, undefined);
  } finally {
    await browser.close();
    await r.host.stop();
  }
});

Deno.test("a token may decline a hand-over, never take the browser over", async () => {
  const { r, browser } = await withBrowser();
  const dataDir = Deno.makeTempDirSync({ prefix: "helm-hand-over-api-" });
  const tokens = new TokenStore(dataDir);
  const server = serve({
    host: r.host,
    port: 0,
    allowedLogins: ["alice@example.com"],
    localKey: "d".repeat(64),
    tokens,
    assets: new PageAssets({ script: "", styles: "" }, "test-hand-over"),
  });
  try {
    const id = await grantedSession(r);
    await r.driver.tool(id, "browser_snapshot");
    await r.driver.tool(id, "browser_hand_over", { why: WHY });
    r.finish(id, "Over to you.");
    await settle();
    const minted = await tokens.create({
      name: "phone",
      workspace: workspaceOf(record(r, id)),
      scopes: ["read", "sessions:write", "needs:resolve"],
    });
    const client = new HelmClient({
      baseUrl: `http://127.0.0.1:${server.port}`,
      token: minted.token,
    });
    const [need] = (await client.needs()).filter((n) => n.sessionId === id);
    assertEquals(need.kind, "browser");
    const refused = await client.resolveNeed(need.id, { action: "take-over" })
      .then(() => null, (error) => error as HelmApiError);
    assert(refused instanceof HelmApiError);
    assertEquals(refused.status, 400);
    assertStringIncludes(refused.message, "Only the user");
    // Nothing moved: the browser is still the session's, untaken.
    assertEquals(browser.hold(), null);
    assertEquals(browser.holder(), id);

    const declined = await client.resolveNeed(need.id, { action: "decline" });
    assertEquals(declined.status, "succeeded", JSON.stringify(declined));
    await settle();
    const got = given(r, id);
    assertStringIncludes(got.at(-1)?.text ?? "", DECLINED_HAND_OVER_TEXT);
    assertEquals(got.at(-1)?.origin.kind, "external");
    assertEquals(needsOf(r, id), []);
  } finally {
    await server.stop();
    await browser.close();
    await r.host.stop();
    Deno.removeSync(dataDir, { recursive: true });
  }
});

Deno.test("a park after the user's own take-over waits for its end, and one with the browser free is met at once", async () => {
  const { r, browser } = await withBrowser();
  try {
    const id = await grantedSession(r);
    await r.driver.tool(id, "browser_snapshot");
    // The browser is free and nothing is handed over: nothing to wait for.
    const free = await r.driver.tool(id, "park_until", PARK);
    assertStringIncludes(free.text, "Not parked");

    // The user takes it over on their own; the agent is refused and told
    // to park, but they hand it back before it does.
    const view = viewOf(browser);
    await view.viewer.takeOver();
    const refused = await r.driver.tool(id, "browser_snapshot");
    assert(refused.isError);
    assertStringIncludes(refused.text, "browser-returned");
    await view.viewer.handBack();
    await until(() => browser.hold() === null);
    const late = await r.driver.tool(id, "park_until", PARK);
    assertStringIncludes(late.text, "Not parked");

    // Taken over again: the park waits for that take-over's end, lists
    // nothing, and wakes on it.
    await view.viewer.takeOver();
    const parked = await r.driver.tool(id, "park_until", PARK);
    assertEquals(parked.isError, false, parked.text);
    assert(!parked.text.includes("Not parked"), parked.text);
    r.finish(id, "Waiting for the browser.");
    await settle();
    assertEquals(needsOf(r, id), []);
    await view.viewer.handBack();
    await until(() => browser.hold() === null);
    await r.host.waitWatch.tick();
    await settle();
    const got = given(r, id);
    assertEquals(got.length, 1, JSON.stringify(got));
    assertStringIncludes(got[0].text, "the user handed the browser back");
    view.viewer.close();
  } finally {
    await browser.close();
    await r.host.stop();
  }
});

Deno.test("a hand-over answered before the park does not answer a later take-over's park", async () => {
  const { r, browser } = await withBrowser();
  try {
    const id = await grantedSession(r);
    await r.driver.tool(id, "browser_snapshot");
    await r.driver.tool(id, "browser_hand_over", { why: WHY });
    const view = viewOf(browser);
    await view.viewer.takeOver();
    await view.viewer.handBack();
    await until(() => browser.hold() === null);
    // Answered before it parked, all in one turn.
    const first = await r.driver.tool(id, "park_until", PARK);
    assertStringIncludes(first.text, "Not parked");
    assertEquals(
      (await r.driver.tool(id, "browser_snapshot")).isError,
      false,
    );
    // The user takes it again: this park waits for this take-over.
    await view.viewer.takeOver();
    const second = await r.driver.tool(id, "park_until", PARK);
    assert(!second.text.includes("Not parked"), second.text);
    view.viewer.close();
  } finally {
    await browser.close();
    await r.host.stop();
  }
});

Deno.test("a hand-over's park keeps its card: a condition with a card of its own is refused beside it", async () => {
  const { r, browser } = await withBrowser();
  try {
    const id = await grantedSession(r);
    await r.driver.tool(id, "browser_snapshot");
    await r.driver.tool(id, "browser_hand_over", { why: WHY });
    const parked = await r.driver.tool(id, "park_until", {
      conditions: [
        { kind: "helm", action: "browser-returned" },
        { kind: "user", action: "tell me when you are signed in" },
      ],
      summary: "the browser back",
    });
    assert(parked.isError);
    assertStringIncludes(parked.text, "Park on it alone");
    assertEquals(needsOf(r, id).map((need) => need.kind), ["browser"]);
    // Beside a time, it is fine.
    const timed = await r.driver.tool(id, "park_until", {
      conditions: [
        { kind: "helm", action: "browser-returned" },
        { kind: "time", at: "2h" },
      ],
      summary: "the browser back",
    });
    assertEquals(timed.isError, false, timed.text);
    assertEquals(needsOf(r, id).map((need) => need.kind), ["browser"]);
  } finally {
    await browser.close();
    await r.host.stop();
  }
});

Deno.test("a session without the browser is told to get it, even while the user holds it", async () => {
  const { r, browser } = await withBrowser();
  try {
    const id = await grantedSession(r);
    const view = viewOf(browser);
    await view.viewer.takeOver();
    const handed = await r.driver.tool(id, "browser_hand_over", { why: WHY });
    assert(handed.isError);
    assertStringIncludes(handed.text, "You do not hold the browser");
    view.viewer.close();
  } finally {
    await browser.close();
    await r.host.stop();
  }
});

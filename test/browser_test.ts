import { assert, assertEquals, assertRejects } from "@std/assert";
import {
  Browser,
  BrowserBusy,
  BrowserDialogOpen,
  BrowserTakenOver,
} from "../src/browser/browser.ts";
import {
  clampZoom,
  doubleTap,
  FIT,
  pinch,
  toTab,
  zoomAt,
  zoomedBox,
  zoomTransform,
} from "../src/client/browser-zoom.ts";
import { Cdp, chromeArgs, type Launched } from "../src/browser/cdp.ts";
import {
  type AxNode,
  outline,
  OUTLINE_MAX,
  Page,
  secretField,
} from "../src/browser/page.ts";
import {
  dragInput,
  inputCommand,
  keyInputs,
  parseBrowserInput,
  parseViewControl,
  secretCommands,
  tapInputs,
  type ViewState,
} from "../src/browser/view.ts";
import { exactOrigin } from "../src/web/auth.ts";
import { DatabaseSync } from "node:sqlite";
import {
  signInHopsOf,
  signInWindowAllows,
  siteAllows,
  sitesOf,
} from "../src/browser/sites.ts";
import { heldTitle } from "../src/client/held-model.ts";
import { BROWSER_ACT } from "../src/host/types.ts";
import { browserTools, LOCKED_NOTE } from "../src/host/browser-tools.ts";
import type { SessionTool } from "../src/host/driver.ts";
import { AgentHost } from "../src/host/host.ts";
import { Store } from "../src/host/store.ts";
import { browserConfig } from "../src/config.ts";
import { parseClientMessage } from "../src/web/protocol.ts";
import type { HostNotification } from "../src/host/types.ts";
import { PageAssets } from "../src/web/assets.ts";
import { serve } from "../src/web/server.ts";
import { FakeDriver } from "./fake-driver.ts";

type Json = Record<string, unknown>;

/** What an answer gives for a command Chrome never answers. */
const HANG: Json = Object.freeze({});

/** A Chrome that answers what a test tells it to, and records what it is sent. */
function fakeChrome(
  answers: Record<string, (params: Json, sessionId?: string) => Json> = {},
) {
  const sent: { method: string; params: Json; sessionId?: string }[] = [];
  let launches = 0;
  let exit = () => {};
  let current: Cdp | null = null;
  const launch = (): Launched => {
    launches++;
    const cdp: Cdp = current = new Cdp((text) => {
      const { id, method, params, sessionId } = JSON.parse(text);
      sent.push({ method, params, sessionId });
      const base: Record<string, (params: Json, sessionId?: string) => Json> = {
        "Target.getTargets": () => ({
          targetInfos: [
            { targetId: "worker", type: "service_worker", url: "x" },
            { targetId: "tab", type: "page", url: "chrome://newtab/" },
          ],
        }),
        "Target.attachToTarget": () => ({ sessionId: "tab-session" }),
        "Page.getFrameTree": () => ({
          frameTree: { frame: { id: "main", url: "https://example.com/" } },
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
      };
      const answer = answers[method] ?? base[method] ?? (() => ({}));
      queueMicrotask(() => {
        try {
          const result = answer(params ?? {}, sessionId);
          if (result === HANG) return;
          cdp.receive(JSON.stringify({ id, result }));
        } catch (error) {
          cdp.receive(JSON.stringify({
            id,
            error: { message: (error as Error).message },
          }));
        }
      });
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
  };
  return {
    sent,
    launch,
    get launches() {
      return launches;
    },
    /** As the user closing the window. */
    quit: () => exit(),
    /** An event from the tab, or from the session named. */
    emit: (method: string, params: Json, sessionId = "tab-session") =>
      current?.receive(JSON.stringify({ method, params, sessionId })),
    methods: () => sent.map(({ method }) => method),
  };
}

async function until(check: () => boolean): Promise<void> {
  for (let tries = 0; !check(); tries++) {
    if (tries > 200) throw new Error("it never happened");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

function browserOn(chrome: ReturnType<typeof fakeChrome>): Browser {
  return new Browser({
    executable: "chrome",
    profileDir: Deno.makeTempDirSync({ prefix: "helm-browser-" }),
    launch: chrome.launch,
    settleMs: 0,
  });
}

function toolsFor(
  browser: Browser,
  sessionId: string,
  refusal: () => string | null = () => null,
  sites: string[] | null = null,
  guiWork?: () => Promise<string | null>,
): Map<string, SessionTool> {
  return new Map(
    browserTools({
      browser,
      sessionId,
      refusal,
      sites: () => sites,
      request: (asked, why) =>
        Promise.resolve({ text: `${asked.join(" ")}: ${why}` }),
      titleOf: (id) => `the ${id} session`,
      ...(guiWork ? { guiWork } : {}),
    }).map((tool) => [tool.name, tool]),
  );
}

Deno.test("Chrome is started on helm's profile, on a pipe, with no port", () => {
  const args = chromeArgs("/profiles/helm");
  assert(args.includes("--user-data-dir=/profiles/helm"));
  assert(args.includes("--remote-debugging-pipe"));
  assert(!args.some((arg) => arg.startsWith("--remote-debugging-port")));
  assert(!args.includes("--enable-automation"));
  assert(!args.some((arg) => arg.startsWith("--headless")));
});

Deno.test("Chrome keeps drawing a window nobody can see", () => {
  const args = chromeArgs("/profiles/helm");
  for (
    const flag of [
      "--disable-backgrounding-occluded-windows",
      "--disable-renderer-backgrounding",
      "--disable-background-timer-throttling",
    ]
  ) assert(args.includes(flag), flag);
  const disabled = args.filter((arg) => arg.startsWith("--disable-features="));
  assertEquals(
    disabled.length,
    1,
    "one --disable-features, or Chrome takes the last",
  );
  assert(
    disabled[0].split("=")[1].split(",").includes(
      "CalculateNativeWinOcclusion",
    ),
  );
});

/**
 * A tab whose first capture never answers, as Chrome's does with its window
 * covered; a capture asked while a screencast runs answers.
 */
function stalledTab(
  options: { casting?: boolean; neverPaints?: boolean } = {},
) {
  const sent: { method: string; params: Json }[] = [];
  let casting = false;
  let captures = 0;
  const cdp: Cdp = new Cdp((text) => {
    const { id, method, params } = JSON.parse(text);
    sent.push({ method, params });
    const answer = (result: Json) =>
      queueMicrotask(() => cdp.receive(JSON.stringify({ id, result })));
    if (method === "Page.startScreencast") {
      casting = true;
      answer({});
      queueMicrotask(() =>
        cdp.receive(JSON.stringify({
          method: "Page.screencastFrame",
          params: { sessionId: 1, data: "", metadata: {} },
          sessionId: "tab",
        }))
      );
    } else if (method === "Page.stopScreencast") {
      casting = false;
      answer({});
    } else if (method === "Page.captureScreenshot") {
      captures++;
      if (
        captures > 1 && (casting || options.casting) && !options.neverPaints
      ) {
        answer({ data: "PAINTED" });
      }
    } else answer({});
  });
  const page = new Page(cdp, "tab", {
    casting: () => options.casting ?? false,
    stallMs: 10,
    limitMs: 60,
  });
  return { page, methods: () => sent.map(({ method }) => method), sent };
}

Deno.test("a stalled screenshot is taken again under a tiny screencast, which is stopped", async () => {
  const tab = stalledTab();
  const picture = await tab.page.screenshot();
  assertEquals(picture, { data: "PAINTED", mimeType: "image/jpeg" });
  const methods = tab.methods();
  assertEquals(methods.filter((m) => m === "Page.captureScreenshot").length, 2);
  const start = tab.sent.find(({ method }) =>
    method === "Page.startScreencast"
  );
  assertEquals([start?.params.maxWidth, start?.params.maxHeight], [16, 16]);
  assert(
    methods.includes("Page.screencastFrameAck"),
    "its frames are acknowledged",
  );
  assert(
    methods.indexOf("Page.stopScreencast") >
      methods.indexOf("Page.startScreencast"),
  );
});

Deno.test("a screenshot that never comes fails plainly, and stops its screencast", async () => {
  const tab = stalledTab({ neverPaints: true });
  await assertRejects(() => tab.page.screenshot(), Error, "took no picture");
  assert(tab.methods().includes("Page.stopScreencast"));
});

Deno.test("a stalled screenshot leaves the user's view's screencast alone", async () => {
  const tab = stalledTab({ casting: true });
  assertEquals((await tab.page.screenshot()).data, "PAINTED");
  assert(!tab.methods().includes("Page.startScreencast"));
  assert(!tab.methods().includes("Page.stopScreencast"));
});

Deno.test("an outline shows text and controls, and refs only what is acted on", () => {
  const nodes: AxNode[] = [
    { nodeId: "1", role: { value: "RootWebArea" }, childIds: ["2", "3", "6"] },
    {
      nodeId: "2",
      role: { value: "heading" },
      name: { value: "Orders" },
      backendDOMNodeId: 10,
      childIds: ["4"],
    },
    {
      nodeId: "3",
      role: { value: "generic" },
      childIds: ["5", "7"],
    },
    { nodeId: "4", role: { value: "StaticText" }, name: { value: "Orders" } },
    {
      nodeId: "5",
      role: { value: "textbox" },
      name: { value: "Search" },
      value: { value: "tea" },
      backendDOMNodeId: 11,
    },
    {
      nodeId: "6",
      role: { value: "button" },
      name: { value: "Hidden" },
      ignored: true,
      backendDOMNodeId: 12,
    },
    {
      nodeId: "7",
      role: { value: "link" },
      name: { value: "Next" },
      backendDOMNodeId: 13,
      childIds: ["8"],
    },
    { nodeId: "8", role: { value: "StaticText" }, name: { value: "Next" } },
  ];
  assertEquals(
    outline(nodes),
    [
      'heading "Orders"',
      '  "Orders"',
      'textbox "Search" value="tea" [ref=11]',
      'link "Next" [ref=13]',
    ].join("\n"),
  );
});

Deno.test("a very long outline is cut, and says so", () => {
  const nodes: AxNode[] = [
    {
      nodeId: "0",
      role: { value: "RootWebArea" },
      childIds: Array.from({ length: 5000 }, (_, at) => String(at + 1)),
    },
    ...Array.from({ length: 5000 }, (_, at): AxNode => ({
      nodeId: String(at + 1),
      role: { value: "StaticText" },
      name: { value: `line ${at} of a long page` },
    })),
  ];
  const text = outline(nodes);
  assert(text.length < OUTLINE_MAX + 200);
  assert(text.includes("… cut: the page's outline is"));
});

Deno.test("one session holds the browser; another waits until it lets go", async () => {
  const chrome = fakeChrome();
  const browser = browserOn(chrome);
  const changes: (string | null)[] = [];
  browser.subscribe(() => changes.push(browser.holder()));
  await browser.page("one");
  assertEquals(browser.holder(), "one");
  await browser.page("one");
  assertEquals(chrome.launches, 1, "Chrome is started once");
  const busy = await assertRejects(() => browser.page("two"), BrowserBusy);
  assertEquals(busy.holder, "one");

  await browser.release("two");
  assertEquals(browser.holder(), "one", "only the holder can let go");
  await browser.release("one");
  assertEquals(browser.holder(), null);
  const cleared = chrome.sent.findLast(({ method }) =>
    method === "Page.navigate"
  );
  assertEquals(cleared?.params.url, "about:blank");

  await browser.page("two");
  assertEquals(chrome.launches, 1, "the next holder gets the same Chrome");
  assertEquals(changes, ["one", null, "two"]);
  await browser.close();
});

Deno.test("a Chrome the user closed is started again at the next use", async () => {
  const chrome = fakeChrome();
  const browser = browserOn(chrome);
  await browser.page("one");
  chrome.quit();
  await new Promise((resolve) => setTimeout(resolve, 0));
  await browser.page("one");
  assertEquals(chrome.launches, 2);
  assertEquals(browser.holder(), "one");
  await browser.close();
});

Deno.test("the tools refuse a session the user has not let in, and start nothing", async () => {
  const chrome = fakeChrome();
  const browser = browserOn(chrome);
  const tools = toolsFor(browser, "one", () => "Not allowed by the user.");
  for (const name of ["browser_navigate", "browser_snapshot"]) {
    const outcome = await tools.get(name)!.run({ url: "https://example.com" });
    assertEquals(outcome, { text: "Not allowed by the user.", isError: true });
  }
  assertEquals(chrome.launches, 0);
});

Deno.test("the tools read, click and type, and never enable what a page can notice", async () => {
  const chrome = fakeChrome({
    "Accessibility.getFullAXTree": () => ({
      nodes: [
        { nodeId: "1", role: { value: "RootWebArea" }, childIds: ["2"] },
        {
          nodeId: "2",
          role: { value: "searchbox" },
          name: { value: "Search" },
          backendDOMNodeId: 7,
        },
      ],
    }),
    "DOM.getContentQuads": () => ({
      quads: [[10, 10, 30, 10, 30, 20, 10, 20]],
    }),
    "DOM.describeNode": () => ({
      node: { nodeName: "INPUT", attributes: ["type", "search"] },
    }),
    "Page.captureScreenshot": () => ({ data: "AAAA" }),
  });
  const browser = browserOn(chrome);
  const tools = toolsFor(browser, "one");

  const opened = await tools.get("browser_navigate")!.run({
    url: "https://example.com/orders",
  });
  assertEquals(opened.text, "Opened. The page is now https://example.com/");
  const read = await tools.get("browser_snapshot")!.run({});
  assertEquals(
    read.text,
    'https://example.com/\n\nsearchbox "Search" [ref=7]',
  );
  const typed = await tools.get("browser_type")!.run({ ref: 7, text: "tea" });
  assertEquals(typed.text, "Typed.");
  const press = chrome.sent.find(({ params }) =>
    params.type === "mousePressed"
  );
  assertEquals([press?.params.x, press?.params.y], [20, 15]);
  assertEquals(
    chrome.sent.find(({ method }) => method === "Input.insertText")?.params,
    { text: "tea" },
  );
  await tools.get("browser_key")!.run({ key: "Enter" });
  const picture = await tools.get("browser_screenshot")!.run({});
  assertEquals(picture.images, [{ data: "AAAA", mimeType: "image/jpeg" }]);

  assert(!chrome.methods().includes("Runtime.enable"));
  assert(!chrome.methods().some((method) => method.startsWith("Runtime.")));
  await browser.close();
});

Deno.test("browser work is marked, and a locked screen is told to the agent", async () => {
  const chrome = fakeChrome({});
  const browser = browserOn(chrome);
  let marks = 0;
  let locked = false;
  const tools = toolsFor(browser, "one", () => null, null, () => {
    marks++;
    return Promise.resolve(locked ? LOCKED_NOTE : null);
  });
  const opened = await tools.get("browser_navigate")!.run({
    url: "https://example.com/",
  });
  assertEquals(opened.text, "Opened. The page is now https://example.com/");
  locked = true;
  const again = await tools.get("browser_navigate")!.run({
    url: "https://example.com/",
  });
  assert(again.text.endsWith(`\n\n${LOCKED_NOTE}`));
  assertEquals(marks, 2);
  // A refused call is not browser work.
  const refused = toolsFor(browser, "two", () => "No.", null, () => {
    marks++;
    return Promise.resolve(null);
  });
  await refused.get("browser_snapshot")!.run({});
  assertEquals(marks, 2);
  await browser.close();
});

Deno.test("a password field is never typed into", async () => {
  const chrome = fakeChrome({
    "DOM.describeNode": () => ({
      node: {
        nodeName: "INPUT",
        attributes: ["name", "p", "TYPE", "Password"],
      },
    }),
  });
  const browser = browserOn(chrome);
  const outcome = await toolsFor(browser, "one").get("browser_type")!.run({
    ref: 3,
    text: "hunter2",
  });
  assert(outcome.isError);
  assert(outcome.text.includes("password field"));
  assert(!chrome.methods().includes("Input.insertText"));
  await browser.close();
});

Deno.test("only web addresses are opened, and odd keys are refused", async () => {
  const chrome = fakeChrome();
  const browser = browserOn(chrome);
  const tools = toolsFor(browser, "one");
  for (const url of ["file:///etc/passwd", "chrome://settings", "nonsense"]) {
    assert((await tools.get("browser_navigate")!.run({ url })).isError, url);
  }
  assert((await tools.get("browser_key")!.run({ key: "F13" })).isError);
  assertEquals(chrome.launches, 0);
});

Deno.test("a second session is told who holds the browser, and release frees it", async () => {
  const chrome = fakeChrome();
  const browser = browserOn(chrome);
  const one = toolsFor(browser, "one");
  const two = toolsFor(browser, "two");
  await one.get("browser_snapshot")!.run({});
  const refused = await two.get("browser_snapshot")!.run({});
  assert(refused.isError);
  assert(refused.text.includes("the one session"));
  await one.get("browser_release")!.run({});
  assert(!(await two.get("browser_snapshot")!.run({})).isError);
  await browser.close();
});

/** A view of the browser as the web half opens one, recording what it is told. */
function viewOf(browser: Browser, user = "alice@example.com") {
  const frames: { data: string; width: number; height: number }[] = [];
  const states: ViewState[] = [];
  const viewer = browser.open(user, {
    frame: (frame) => frames.push(frame),
    state: (state) => states.push(state),
  });
  return {
    viewer,
    frames,
    states,
    get hold() {
      return states.at(-1)?.hold ?? null;
    },
  };
}

function frame(chrome: ReturnType<typeof fakeChrome>, data: string) {
  chrome.emit("Page.screencastFrame", {
    data,
    sessionId: 7,
    metadata: { deviceWidth: 800, deviceHeight: 600 },
  });
}

Deno.test("the user's view starts Chrome with no holder, and gets every frame", async () => {
  const chrome = fakeChrome();
  const browser = browserOn(chrome);
  const view = viewOf(browser);
  await until(() => chrome.methods().includes("Page.startScreencast"));
  assertEquals(chrome.launches, 1);
  assertEquals(browser.holder(), null, "watching is not holding");
  assertEquals(view.hold, null);

  frame(chrome, "AAAA");
  assertEquals(view.frames, [{ data: "AAAA", width: 800, height: 600 }]);
  await until(() => chrome.methods().includes("Page.screencastFrameAck"));
  assertEquals(
    chrome.sent.findLast(({ method }) => method === "Page.screencastFrameAck")
      ?.params,
    { sessionId: 7 },
  );

  // A second view opens on the picture there is, and starts nothing again.
  const second = viewOf(browser);
  assertEquals(second.frames.length, 1);
  await browser.page("one");
  assertEquals(
    chrome.methods().filter((method) => method === "Page.startScreencast")
      .length,
    1,
  );

  second.viewer.close();
  assert(!chrome.methods().includes("Page.stopScreencast"));
  view.viewer.close();
  assert(chrome.methods().includes("Page.stopScreencast"));
  await browser.close();
});

Deno.test("a view watches: its input reaches the tab only once it takes the browser over", async () => {
  const chrome = fakeChrome({
    "Page.getNavigationHistory": () => ({
      currentIndex: 1,
      entries: [{ id: 10 }, { id: 11 }],
    }),
  });
  const browser = browserOn(chrome);
  const view = viewOf(browser);
  await until(() => chrome.methods().includes("Page.startScreencast"));
  view.viewer.input({ kind: "text", text: "dropped: only watching" });
  view.viewer.input({ kind: "navigate", url: "https://example.com/" });
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert(!chrome.methods().includes("Input.insertText"));
  assert(!chrome.methods().includes("Page.navigate"));

  const secret = await view.viewer.takeOver();
  assert(/^[0-9a-f]{64}$/.test(secret));
  assertEquals(view.hold?.yours, true);
  assertEquals(view.hold?.by, "alice@example.com");
  view.viewer.input({ kind: "text", text: "tea" });
  view.viewer.input({ kind: "navigate", url: "https://example.com/" });
  view.viewer.input({ kind: "back" });
  await until(() => chrome.methods().includes("Page.navigateToHistoryEntry"));
  const last = (method: string) =>
    chrome.sent.findLast((each) => each.method === method)?.params;
  assertEquals(last("Input.insertText"), { text: "tea" });
  assertEquals(last("Page.navigate"), { url: "https://example.com/" });
  assertEquals(last("Page.navigateToHistoryEntry"), { entryId: 10 });

  await view.viewer.handBack();
  assertEquals(view.hold, null);
  const sent = chrome.sent.length;
  view.viewer.input({ kind: "text", text: "dropped again" });
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert(
    !chrome.sent.slice(sent).some(({ method }) =>
      method === "Input.insertText"
    ),
  );
  await browser.close();
});

Deno.test("a take-over waits for the tool at work, then sessions are refused until it is handed back", async () => {
  const chrome = fakeChrome();
  const browser = browserOn(chrome);
  const tools = toolsFor(browser, "one");
  await tools.get("browser_snapshot")!.run({});
  assertEquals(browser.holder(), "one");
  const view = viewOf(browser);

  // A tool at work when the user takes over finishes first.
  let finish = () => {};
  const working = browser.act(
    "one",
    () => null,
    "use",
    () =>
      new Promise<string>((resolve) => {
        finish = () => resolve("done");
      }),
  );
  await new Promise((resolve) => setTimeout(resolve, 5));
  let taken = false;
  const taking = view.viewer.takeOver().then(() => taken = true);
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert(!taken, "the take-over waits for the act in the tab");
  finish();
  assertEquals(await working, "done");
  await taking;
  assert(taken);

  const holds: unknown[] = [];
  browser.onHold((change) => holds.push(change));
  const reads = () =>
    chrome.methods().filter((m) =>
      m === "Accessibility.getFullAXTree" || m === "Page.captureScreenshot"
    ).length;
  const readsBefore = reads();
  for (
    const name of ["browser_snapshot", "browser_screenshot", "browser_click"]
  ) {
    const refused = await tools.get(name)!.run({ ref: 1 });
    assert(refused.isError, name);
    assert(refused.text.includes("The user has taken over the browser"), name);
  }
  // Another session is refused the same way, not told the first holds it.
  const two = await toolsFor(browser, "two").get("browser_snapshot")!.run({});
  assert(two.text.includes("The user has taken over the browser"));
  assertEquals(
    browser.holder(),
    "one",
    "the session's hold is set aside, kept",
  );
  assertEquals(reads(), readsBefore, "no read reached the tab meanwhile");

  await view.viewer.handBack();
  assertEquals(holds, [{
    type: "end",
    by: "alice@example.com",
    session: "one",
    reason: "handed-back",
    origin: "https://example.com",
    cleared: false,
  }]);
  const after = await tools.get("browser_snapshot")!.run({});
  assert(!after.isError, after.text);
  assert(
    after.text.startsWith(
      "The user handed the browser back. The tab is on https://example.com.",
    ),
    after.text,
  );
  assert(
    !(await tools.get("browser_snapshot")!.run({})).text.includes("handed"),
    "told once",
  );
  await browser.close();
});

Deno.test("while the user holds the browser, no other view is sent a frame, nor kept one", async () => {
  const chrome = fakeChrome();
  const browser = browserOn(chrome);
  const mine = viewOf(browser);
  const other = viewOf(browser);
  await until(() => chrome.methods().includes("Page.startScreencast"));
  frame(chrome, "before");
  assertEquals(other.frames.length, 1);

  await mine.viewer.takeOver();
  assertEquals(other.hold?.yours, false);
  frame(chrome, "secret");
  assertEquals(mine.frames.at(-1)?.data, "secret");
  assertEquals(other.frames.map(({ data }) => data), ["before"]);
  // A view opened meanwhile is shown nothing, not the last picture.
  const late = viewOf(browser);
  assertEquals(late.frames, []);
  frame(chrome, "secret again");
  assertEquals(late.frames, []);

  const casts = chrome.methods().filter((m) => m === "Page.startScreencast")
    .length;
  await mine.viewer.handBack();
  // The cast is started afresh, so the others are sent the page as it is.
  assert(chrome.methods().includes("Page.stopScreencast"));
  assertEquals(
    chrome.methods().filter((m) => m === "Page.startScreencast").length,
    casts + 1,
  );
  const opened = viewOf(browser);
  assertEquals(opened.frames, [], "no picture from the hold is replayed");
  frame(chrome, "after");
  assertEquals(other.frames.at(-1)?.data, "after");
  await browser.close();
});

Deno.test("a hold whose view went away is picked up only by the same user with its secret, which then changes", async () => {
  const chrome = fakeChrome();
  const browser = browserOn(chrome);
  const first = viewOf(browser);
  const secret = await first.viewer.takeOver();
  first.viewer.close();
  const watcher = viewOf(browser);
  assertEquals(watcher.hold?.away, true);

  const stranger = viewOf(browser, "mallory@example.com");
  assertEquals(await stranger.viewer.resume(secret), null);
  const guess = viewOf(browser);
  assertEquals(await guess.viewer.resume("0".repeat(64)), null);
  assertEquals(guess.hold?.yours, false);

  const back = viewOf(browser);
  const next = await back.viewer.resume(secret);
  assert(next !== null && next !== secret);
  assertEquals(back.hold?.yours, true);
  assertEquals(back.hold?.away, false);
  // The secret it was resumed with is dead.
  back.viewer.close();
  const again = viewOf(browser);
  assertEquals(await again.viewer.resume(secret), null);
  assert(await again.viewer.resume(next!));
  await browser.close();
});

Deno.test("input queued by a view is dropped if the view goes before its turn, and a second view takes over", async () => {
  const chrome = fakeChrome();
  const browser = browserOn(chrome);
  const phone = viewOf(browser);
  const laptop = viewOf(browser);
  await phone.viewer.takeOver();
  // Queued, then the view goes (iOS dropped the socket) before its turn.
  phone.viewer.input({ kind: "text", text: "queued" });
  phone.viewer.close();
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert(!chrome.methods().includes("Input.insertText"));
  assertEquals(laptop.hold?.away, true);

  // Taking it over from another view moves it there.
  const other = viewOf(browser);
  await other.viewer.takeOver();
  await laptop.viewer.takeOver();
  assertEquals(other.hold?.yours, false);
  assertEquals(laptop.hold?.yours, true);
  other.viewer.input({ kind: "text", text: "not the holder" });
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert(!chrome.methods().includes("Input.insertText"));
  await browser.close();
});

Deno.test("a Chrome that never answers holds up its caller, not the user's take-over", async () => {
  const chrome = fakeChrome();
  const browser = new Browser({
    executable: "chrome",
    profileDir: Deno.makeTempDirSync({ prefix: "helm-browser-" }),
    launch: chrome.launch,
    settleMs: 0,
    turnMaxMs: 30,
  });
  await browser.page("one");
  let release = () => {};
  const stuck = browser.act(
    "one",
    () => null,
    "use",
    () => new Promise<void>((resolve) => release = resolve),
  );
  const view = viewOf(browser);
  await view.viewer.takeOver();
  assertEquals(view.hold?.yours, true);
  release();
  await stuck;
  await browser.close();
});

Deno.test("a session's call made while the user holds the browser is refused, not run once they hand it back", async () => {
  const chrome = fakeChrome();
  const browser = browserOn(chrome);
  await browser.page("one");
  const view = viewOf(browser);
  await view.viewer.takeOver();
  const handing = view.viewer.handBack();
  let ran = false;
  await assertRejects(
    () =>
      browser.act("one", () => null, "use", () => {
        ran = true;
        return Promise.resolve();
      }),
    BrowserTakenOver,
  );
  await handing;
  assert(!ran);
  await browser.close();
});

Deno.test("frames of the cast a take-over ran under go to nobody as it ends", async () => {
  let late = () => {};
  const chrome = fakeChrome({
    // A frame of the old cast slips in while the hold is ending.
    // (helm reads where the tab is as the hold ends).
    "Page.getFrameTree": () => {
      late();
      return {
        frameTree: { frame: { id: "main", url: "https://example.com/" } },
      };
    },
  });
  const browser = browserOn(chrome);
  const mine = viewOf(browser);
  const other = viewOf(browser);
  await until(() => chrome.methods().includes("Page.startScreencast"));
  await mine.viewer.takeOver();
  late = () => frame(chrome, "late");
  await mine.viewer.handBack();
  assert(chrome.methods().includes("Page.stopScreencast"));
  assert(!other.frames.some(({ data }) => data === "late"));
  assert(!mine.frames.some(({ data }) => data === "late"));
  late = () => {};
  await browser.close();
});

Deno.test("a hold past its time is not resumed: it ends", async () => {
  let now = 1_000_000;
  const chrome = fakeChrome();
  const browser = new Browser({
    executable: "chrome",
    profileDir: Deno.makeTempDirSync({ prefix: "helm-browser-" }),
    launch: chrome.launch,
    settleMs: 0,
    now: () => now,
    takeOver: { idleMs: 60_000, totalMs: 60_000, graceMs: 60_000 },
  });
  const first = viewOf(browser);
  const secret = await first.viewer.takeOver();
  first.viewer.close();
  now += 61_000;
  const back = viewOf(browser);
  assertEquals(await back.viewer.resume(secret), null);
  assertEquals(browser.hold(), null);
  await browser.close();
});

Deno.test("a command Chrome never answers fails, so the act that sent it ends", async () => {
  const sent: string[] = [];
  const cdp = new Cdp((text) => sent.push(text), 20);
  await assertRejects(
    () => cdp.send("Accessibility.getFullAXTree"),
    Error,
    "Chrome did not answer Accessibility.getFullAXTree",
  );
  // An answer that comes after is dropped.
  cdp.receive(JSON.stringify({ id: 1, result: {} }));
  cdp.close();
});

Deno.test("a take-over ends by itself: with no input, after its time, or when its view stays away", async () => {
  let now = 1_000_000;
  const make = () => {
    const chrome = fakeChrome();
    const browser = new Browser({
      executable: "chrome",
      profileDir: Deno.makeTempDirSync({ prefix: "helm-browser-" }),
      launch: chrome.launch,
      settleMs: 0,
      now: () => now,
      takeOver: { idleMs: 40, totalMs: 1000, graceMs: 20 },
    });
    const ends: string[] = [];
    browser.onHold((change) => {
      if (change.type === "end") ends.push(change.reason);
    });
    return { browser, ends };
  };
  const tick = async (ms: number) => {
    now += ms;
    await new Promise((resolve) => setTimeout(resolve, ms + 15));
  };

  const idle = make();
  await viewOf(idle.browser).viewer.takeOver();
  await tick(50);
  await until(() => idle.ends.length === 1);
  assertEquals(idle.ends, ["idle"]);
  assertEquals(idle.browser.hold(), null);
  await idle.browser.close();

  const away = make();
  const view = viewOf(away.browser);
  await view.viewer.takeOver();
  view.viewer.close();
  await tick(25);
  await until(() => away.ends.length === 1);
  assertEquals(away.ends, ["away"]);
  await away.browser.close();
});

Deno.test("a session's release while the user holds the browser leaves their page alone", async () => {
  const chrome = fakeChrome();
  const browser = browserOn(chrome);
  await browser.page("one");
  const view = viewOf(browser);
  await view.viewer.takeOver();
  const navigations = chrome.methods().filter((m) => m === "Page.navigate")
    .length;
  await browser.release("one");
  assertEquals(browser.holder(), null);
  assertEquals(
    chrome.methods().filter((m) => m === "Page.navigate").length,
    navigations,
  );
  await view.viewer.handBack();
  assertEquals(browser.takeReturned("one"), null, "nobody to tell");
  await browser.close();
});

Deno.test("a session kept to sites, handed back a tab elsewhere, may only go back to its own", async () => {
  let url = "https://accounts.example.org/done";
  const chrome = fakeChrome({
    "Page.getFrameTree": () => ({ frameTree: { frame: { id: "main", url } } }),
  });
  const browser = browserOn(chrome);
  const tools = toolsFor(browser, "one", () => null, ["example.com"]);
  const view = viewOf(browser);
  await view.viewer.takeOver();
  await view.viewer.handBack();

  for (
    const name of ["browser_snapshot", "browser_screenshot", "browser_click"]
  ) {
    const refused = await tools.get(name)!.run({ ref: 1 });
    assert(refused.isError, name);
    assert(
      refused.text.includes("The tab is on https://accounts.example.org"),
      refused.text,
    );
  }
  const back = await tools.get("browser_navigate")!.run({
    url: "https://example.com/",
  });
  assert(!back.isError, back.text);
  url = "https://example.com/";
  assert(!(await tools.get("browser_snapshot")!.run({})).isError);
  await browser.close();
});

Deno.test("a view asks only to take over, resume with a well-formed secret, or hand back", () => {
  assertEquals(parseViewControl({ kind: "take-over" }), { kind: "take-over" });
  assertEquals(parseViewControl({ kind: "hand-back" }), { kind: "hand-back" });
  const secret = "a".repeat(64);
  assertEquals(parseViewControl({ kind: "resume", secret }), {
    kind: "resume",
    secret,
  });
  assertEquals(parseViewControl({ kind: "resume", secret: "short" }), null);
  assertEquals(parseViewControl({ kind: "resume" }), null);
  assertEquals(parseViewControl({ kind: "text", text: "x" }), null);
  assertEquals(parseViewControl("take-over"), null);
});

Deno.test("a view's socket must come from helm's own page at exactly its address", () => {
  const headers = (entries: Record<string, string>) => new Headers(entries);
  assert(exactOrigin(
    headers({ origin: "http://127.0.0.1:4780", host: "127.0.0.1:4780" }),
    "local",
  ));
  assert(
    !exactOrigin(
      headers({ origin: "https://127.0.0.1:4780", host: "127.0.0.1:4780" }),
      "local",
    ),
    "the scheme counts",
  );
  assert(
    !exactOrigin(
      headers({ origin: "http://127.0.0.1:9999", host: "127.0.0.1:4780" }),
      "local",
    ),
  );
  assert(exactOrigin(
    headers({
      origin: "https://mac.tailnet.ts.net",
      host: "mac.tailnet.ts.net",
    }),
    "alice@example.com",
  ));
  assert(
    !exactOrigin(
      headers({
        origin: "http://mac.tailnet.ts.net",
        host: "mac.tailnet.ts.net",
      }),
      "alice@example.com",
    ),
    "the tailnet is served over HTTPS",
  );
  assert(!exactOrigin(headers({ host: "127.0.0.1:4780" }), "local"));
  assert(
    !exactOrigin(
      headers({ origin: "null", host: "127.0.0.1:4780" }),
      "local",
    ),
  );
});

Deno.test("a key that types carries its text; one held with Command does not", () => {
  const key = (
    key: string,
    modifiers = 0,
    type: "keyDown" | "keyUp" = "keyDown",
  ) =>
    inputCommand({
      kind: "key",
      type,
      key,
      code: "",
      keyCode: 65,
      modifiers,
    })[1];
  assertEquals(key("a").type, "keyDown");
  assertEquals(key("a").text, "a");
  assertEquals(key("Enter").text, "\r");
  assertEquals(key("a", 4).type, "rawKeyDown");
  assertEquals(key("a", 4).text, undefined);
  assertEquals(key("å", 1).text, "å", "Option types a letter of its own");
  assertEquals(key("ArrowDown").type, "rawKeyDown");
  assertEquals(key("a", 0, "keyUp").type, "keyUp");
  assertEquals(key("a", 0, "keyUp").text, undefined);
});

Deno.test("only input is taken from a page, and only web addresses", () => {
  assertEquals(parseBrowserInput({ kind: "text", text: "hi" }), {
    kind: "text",
    text: "hi",
  });
  assertEquals(
    parseBrowserInput({
      kind: "mouse",
      type: "mousePressed",
      x: 10.5,
      y: 20,
      button: "left",
      buttons: 1,
      clickCount: 1,
      modifiers: 0,
      extra: "dropped",
    }),
    {
      kind: "mouse",
      type: "mousePressed",
      x: 10.5,
      y: 20,
      button: "left",
      buttons: 1,
      clickCount: 1,
      deltaX: 0,
      deltaY: 0,
      modifiers: 0,
    },
  );
  assertEquals(
    parseBrowserInput({ kind: "navigate", url: "https://example.com" }),
    { kind: "navigate", url: "https://example.com/" },
  );
  for (
    const bad of [
      null,
      "text",
      { kind: "evaluate", expression: "1" },
      { kind: "navigate", url: "file:///etc/passwd" },
      { kind: "navigate", url: "javascript:alert(1)" },
      { kind: "mouse", type: "mousePressed", x: "1", y: 2, button: "left" },
      { kind: "mouse", type: "drag", x: 1, y: 2, button: "left" },
      { kind: "key", type: "keyDown", key: 1, code: "" },
      { kind: "text", text: "x".repeat(100_001) },
    ]
  ) {
    assertEquals(
      parseBrowserInput(bad),
      null,
      JSON.stringify(bad)?.slice(0, 60),
    );
  }
});

Deno.test("the browser is off unless the config turns it on, outside the data directory", () => {
  const config = browserConfig(undefined);
  assertEquals(config.enabled, false);
  assert(config.profileDir.endsWith("/helm/browser-profile"));
  assert(!config.profileDir.includes("~"));
  assertEquals(browserConfig({ enabled: true }).enabled, true);
  let message = "";
  try {
    browserConfig({ port: 9222 });
  } catch (error) {
    message = (error as Error).message;
  }
  assertEquals(message, "helm config: unknown browser.port");
});

/** A host with a browser, and a way to start sessions and send commands. */
async function rig(withBrowser = true) {
  const dir = Deno.makeTempDirSync({ prefix: "helm-browser-host-" });
  const store = new Store(":memory:");
  const driver = new FakeDriver();
  // As on a machine whose config offers the mode that asks for nothing.
  driver.source.capabilities.modes.push("bypassPermissions");
  const chrome = fakeChrome();
  const browser = browserOn(chrome);
  const host = new AgentHost({
    store,
    ...(withBrowser ? { browser } : {}),
    drivers: [driver],
    config: {
      profiles: ["~/.claude"],
      defaultProfile: "~/.claude",
      defaultMode: "auto",
      defaultSandbox: false,
      idleReleaseMinutes: 0,
    },
    resolveRepo: (cwd) => ({ repoRoot: cwd, externalGitDir: null }),
  });
  await host.start();
  const command = async (body: Record<string, unknown>) => {
    const message = parseClientMessage(
      JSON.stringify({
        type: "command",
        command: { id: crypto.randomUUID(), ...body },
      }),
      "alice@example.com",
    );
    assert(message.type === "command");
    return await host.execute(message.command);
  };
  /** The human answers the one act that is held. */
  const answer = async (decision: "allow" | "deny", note?: string) => {
    const [act] = host.pendingHeldActs();
    return await command({
      kind: "answer-held-act",
      sessionId: act.sessionId,
      heldActId: act.id,
      digest: act.digest,
      decision,
      ...(note ? { note } : {}),
    });
  };
  return {
    host,
    chrome,
    browser,
    command,
    answer,
    async session(extra: Record<string, unknown> = {}) {
      const receipt = await command({
        kind: "start",
        cwd: dir,
        prompt: "hi",
        trustDirectory: true,
        ...extra,
      });
      assertEquals(receipt.status, "succeeded", receipt.error?.message);
      const id = receipt.sessionId!;
      const started = driver.calls.findLast((call) =>
        call.method === "startSession" && call.id === id
      );
      assert(started?.method === "startSession");
      const tools = new Map(
        (started.input.tools ?? []).map((tool): [string, SessionTool] => [
          tool.name,
          tool,
        ]),
      );
      return {
        id,
        tools,
        instructions: started.input.instructions ?? "",
        allow: (allowed = true) =>
          command({ kind: "set-browser", sessionId: id, allowed }),
        view: () => host.listSessions().find((session) => session.id === id)!,
      };
    },
    async stop() {
      await browser.close();
      await host.stop();
      store.close();
    },
  };
}

Deno.test("a session uses the browser only once the human lets it, and no longer when they take it back", async () => {
  const helm = await rig();
  try {
    assertEquals(helm.host.describe().browser, true);
    const session = await helm.session();
    assert(session.instructions.includes("browser_* tools"));
    const read = session.tools.get("browser_snapshot")!;

    const before = await read.run({});
    assert(before.isError);
    assert(before.text.includes("has not let this session use the browser"));
    assertEquals(helm.chrome.launches, 0);
    assertEquals(session.view().browser, undefined);

    assertEquals((await session.allow()).status, "succeeded");
    assertEquals(session.view().browser, "granted");
    assert(!(await read.run({})).isError);
    assertEquals(session.view().browser, "holding");

    assertEquals((await session.allow(false)).status, "succeeded");
    assertEquals(session.view().browser, undefined);
    assertEquals(helm.browser.holder(), null, "taking it back frees it");
    assert((await read.run({})).isError);
  } finally {
    await helm.stop();
  }
});

Deno.test("a sandboxed session cannot be let near the browser", async () => {
  const helm = await rig();
  try {
    const sandboxed = await helm.session({ sandbox: true });
    const receipt = await sandboxed.allow();
    assertEquals(receipt.error?.code, "browser-not-offered");
    assert(receipt.error?.message.includes("sandboxed"));
  } finally {
    await helm.stop();
  }
});

Deno.test("a session that asks for nothing loses the browser, and cannot be given it", async () => {
  const helm = await rig();
  try {
    const session = await helm.session();
    await session.allow();
    const read = session.tools.get("browser_snapshot")!;
    assert(!(await read.run({})).isError);
    const changed = await helm.command({
      kind: "set-mode",
      sessionId: session.id,
      mode: "bypassPermissions",
    });
    assertEquals(changed.status, "succeeded", changed.error?.message);
    const refused = await read.run({});
    assert(refused.isError);
    assert(refused.text.includes("asks for nothing"));
    await session.allow(false);
    assertEquals((await session.allow()).error?.code, "browser-not-offered");
  } finally {
    await helm.stop();
  }
});

Deno.test("archiving a session frees the browser it held", async () => {
  const helm = await rig();
  try {
    const session = await helm.session();
    await session.allow();
    await session.tools.get("browser_snapshot")!.run({});
    assertEquals(helm.browser.holder(), session.id);
    await helm.command({
      kind: "archive",
      sessionId: session.id,
      archived: true,
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    assertEquals(helm.browser.holder(), null);
    assert((await session.tools.get("browser_snapshot")!.run({})).isError);
  } finally {
    await helm.stop();
  }
});

Deno.test("a helm with no browser offers no tools and refuses the grant", async () => {
  const helm = await rig(false);
  try {
    assertEquals(helm.host.describe().browser, undefined);
    const session = await helm.session();
    assert(!session.tools.has("browser_navigate"));
    assert(!session.instructions.includes("browser_* tools"));
    assertEquals((await session.allow()).error?.code, "no-browser");
  } finally {
    await helm.stop();
  }
});

/** Serves a rig's host, and opens sockets to its browser as a page would. */
function served(host: AgentHost) {
  const server = serve({
    host,
    port: 0,
    allowedLogins: ["alice@example.com"],
    assets: new PageAssets({
      script: "",
      styles: "",
      favicon: "<svg></svg>",
      touchIcon: new Uint8Array([0x89]),
    }, "test-1"),
  });
  const base = `127.0.0.1:${server.port}`;
  return {
    base,
    stop: () => server.stop(),
    /** Resolves with the open socket, or rejects if helm refuses it. */
    open(origin = `http://${base}`): Promise<WebSocket> {
      // Deno's WebSocket takes request headers; the DOM types do not know it.
      const socket = new WebSocket(
        `ws://${base}/browser`,
        { headers: { origin } } as unknown as string[],
      );
      return new Promise((resolve, reject) => {
        socket.onopen = () => resolve(socket);
        socket.onerror = () => reject(new Error("refused"));
      });
    },
  };
}

Deno.test("the page's view of the browser: frames out as size then picture, input back once taken over", async () => {
  const helm = await rig();
  const web = served(helm.host);
  try {
    const socket = await web.open();
    socket.binaryType = "arraybuffer";
    const got: (string | ArrayBuffer)[] = [];
    socket.onmessage = (event) => got.push(event.data);
    const json = () =>
      got.filter((each): each is string => typeof each === "string")
        .map((each) => JSON.parse(each));
    await until(() => helm.chrome.methods().includes("Page.startScreencast"));
    assertEquals(json()[0], {
      type: "state",
      hold: null,
      dialog: null,
      windows: [],
    });
    helm.chrome.emit("Page.screencastFrame", {
      data: btoa("jpeg"),
      sessionId: 1,
      metadata: { deviceWidth: 800, deviceHeight: 600 },
    });
    await until(() => got.length === 3);
    assertEquals(JSON.parse(got[1] as string), {
      type: "size",
      width: 800,
      height: 600,
    });
    assertEquals(new TextDecoder().decode(got[2] as ArrayBuffer), "jpeg");

    // Watching: input is dropped.
    socket.send(JSON.stringify({ kind: "text", text: "not yet" }));
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert(!helm.chrome.methods().includes("Input.insertText"));

    const notes: HostNotification[] = [];
    const unsubscribe = helm.host.subscribe((note) => notes.push(note));
    socket.send(JSON.stringify({ kind: "take-over" }));
    await until(() => json().some((m) => m.type === "held"));
    const held = json().find((m) => m.type === "held");
    assert(/^[0-9a-f]{64}$/.test(held.secret));
    assertEquals(json().findLast((m) => m.type === "state").hold.yours, true);
    assertEquals(helm.host.describe().browserHold?.by, "local");
    assert(notes.some((n) => n.type === "browser-hold" && n.hold !== null));

    socket.send(JSON.stringify({ kind: "text", text: "tea" }));
    socket.send(JSON.stringify({ kind: "evaluate", expression: "1" }));
    socket.send("not json");
    await until(() => helm.chrome.methods().includes("Input.insertText"));
    assert(
      !helm.chrome.methods().some((method) => method.startsWith("Runtime")),
    );

    // A dialog the page opens is told to the holder, who answers it.
    helm.chrome.emit("Page.javascriptDialogOpening", {
      url: "https://example.com/",
      message: "Sure?",
      type: "confirm",
    });
    await until(() =>
      json().findLast((m) => m.type === "state").dialog?.message === "Sure?"
    );
    const { id } = json().findLast((m) => m.type === "state").dialog;
    socket.send(JSON.stringify({ kind: "dialog", id, accept: true }));
    await until(() =>
      helm.chrome.methods().includes("Page.handleJavaScriptDialog")
    );

    socket.send(JSON.stringify({ kind: "hand-back" }));
    await until(() =>
      notes.some((n) => n.type === "browser-hold" && n.hold === null)
    );
    assertEquals(helm.host.describe().browserHold, undefined);
    unsubscribe();

    socket.close();
    await until(() => helm.chrome.methods().includes("Page.stopScreencast"));
    await assertRejects(() => web.open("http://elsewhere.example"));
    await assertRejects(
      () => web.open(`https://${web.base}`),
      Error,
      "refused",
    );
  } finally {
    await web.stop();
    await helm.stop();
  }
});

Deno.test("the user's take-over is in the log of the session it set aside, with no more than who and where", async () => {
  const helm = await rig();
  const web = served(helm.host);
  try {
    const session = await helm.session();
    await session.allow();
    assert(!(await session.tools.get("browser_snapshot")!.run({})).isError);
    const socket = await web.open();
    const got: string[] = [];
    socket.onmessage = (event) => {
      if (typeof event.data === "string") got.push(event.data);
    };
    socket.send(JSON.stringify({ kind: "take-over" }));
    await until(() => got.some((m) => JSON.parse(m).type === "held"));
    socket.send(JSON.stringify({ kind: "text", text: "hunter2" }));
    await until(() => helm.chrome.methods().includes("Input.insertText"));
    socket.send(JSON.stringify({ kind: "hand-back" }));
    await until(() => helm.browser.hold() === null);
    const events = helm.host.eventsTail(session.id, 200).events.filter((
      event,
    ) => event.kind === "helm.browser");
    const texts = events.map((event) => event.text);
    assert(
      texts.includes("The user took over helm's browser from this session"),
    );
    assert(
      texts.includes(
        "The user handed helm's browser back, on https://example.com",
      ),
      JSON.stringify(texts),
    );
    assert(!JSON.stringify(events).includes("hunter2"));
    socket.close();
  } finally {
    await web.stop();
    await helm.stop();
  }
});

Deno.test("a helm with no browser has no view of one", async () => {
  const helm = await rig(false);
  const web = served(helm.host);
  try {
    await assertRejects(() => web.open());
  } finally {
    await web.stop();
    await helm.stop();
  }
});

Deno.test("a site is a host name, and stands for the hosts under it", () => {
  assertEquals(sitesOf("GitHub.com, https://linear.app/team *.example.com"), {
    sites: ["example.com", "github.com", "linear.app"],
    bad: [],
  });
  assertEquals(sitesOf("com nope/ github.com").bad, ["com", "nope/"]);
  assert(siteAllows(["example.com"], "https://app.example.com/x"));
  assert(siteAllows(["example.com"], "http://example.com./"));
  assert(!siteAllows(["example.com"], "https://example.com.evil.test/"));
  assert(!siteAllows(["example.com"], "https://notexample.com/"));
  assert(!siteAllows(["example.com"], "file:///etc/passwd"));
  assert(siteAllows(null, "https://anything.test/"));
  assert(!siteAllows(null, "chrome://settings"));
});

Deno.test("a grant on a provider's sign-in host covers that provider's sign-in hops, and says so", () => {
  const google = ["accounts.google.com", "console.cloud.example.com"];
  // Google's session hop, and its country sites' accounts hosts.
  assert(siteAllows(google, "https://accounts.youtube.com/accounts/SetSID?x"));
  assert(siteAllows(google, "https://accounts.google.de/accounts/SetSID"));
  assert(siteAllows(google, "https://accounts.google.co.uk/"));
  assert(siteAllows(google, "https://myaccount.google.com/"));
  // Not a name under a country site, nor another of Google's hosts.
  assert(!siteAllows(google, "https://accounts.google.evil.test/"));
  assert(!siteAllows(google, "https://accounts.google.de.evil.test/"));
  assert(!siteAllows(google, "https://www.youtube.com/"));
  assert(!siteAllows(google, "https://mail.google.com/"));
  // A grant that names no sign-in host brings no hops.
  assert(
    !siteAllows(["console.cloud.example.com"], "https://accounts.youtube.com/"),
  );
  assert(
    !siteAllows(["youtube.com.evil.test"], "https://accounts.youtube.com/"),
  );
  // A site that covers the sign-in host brings them too.
  assert(siteAllows(["google.com"], "https://accounts.youtube.com/"));
  assert(siteAllows(["login.microsoftonline.com"], "https://login.live.com/"));
  assert(siteAllows(["appleid.apple.com"], "https://idmsa.apple.com/"));

  assertEquals(signInHopsOf(google), [
    "Google's sign-in hops: accounts.youtube.com, accounts.google.* " +
    "(country sites), myaccount.google.com, gds.google.com",
  ]);
  assertEquals(signInHopsOf(["github.com", "example.com"]), []);
  // What the grant already names is not said twice.
  assertEquals(
    signInHopsOf(["appleid.apple.com", "idmsa.apple.com", "account.apple.com"]),
    [],
  );
});

Deno.test("a window kept for a sign-in may go to the session's sites, any provider's sign-in, or Firebase's auth handler", () => {
  const sites = ["example.com"];
  for (
    const url of [
      "https://app.example.com/",
      "https://accounts.google.com/o/oauth2/auth",
      "https://accounts.google.co.uk/",
      "https://accounts.youtube.com/accounts/SetSID",
      "https://login.microsoftonline.com/common",
      "https://appleid.apple.com/auth",
      "https://acme-app.firebaseapp.com/__/auth/handler?apiKey=x",
      "https://acme-app.web.app/__/auth/handler",
      "https://login.example.com/__/auth/handler",
    ]
  ) assert(signInWindowAllows(sites, url), url);
  for (
    const url of [
      "https://bank.example/",
      "https://acme-app.firebaseapp.com/admin",
      "http://acme-app.firebaseapp.com/__/auth/handler",
      "http://accounts.google.com/",
      "https://attacker.example/__/auth/handler",
      "https://accounts.google.com.evil.example/",
      "javascript:alert(1)",
    ]
  ) assert(!signInWindowAllows(sites, url), url);
  assert(signInWindowAllows(null, "https://bank.example/"));
});

Deno.test("while the user holds the browser no fence keeps the tab, and it keeps it again at the session's next act", async () => {
  const chrome = fakeChrome();
  const browser = browserOn(chrome);
  try {
    const tools = toolsFor(browser, "one", () => null, ["example.com"]);
    assert(
      !(await tools.get("browser_navigate")!.run({
        url: "https://example.com/",
      })).isError,
    );
    const answered = (requestId: string) =>
      chrome.sent.find(({ method, params }) =>
        method.startsWith("Fetch.") && params.requestId === requestId
      );
    const view = viewOf(browser);
    await view.viewer.takeOver();
    assert(chrome.methods().includes("Fetch.disable"));
    // The user's sign-in hops through a host of the provider's own.
    chrome.emit("Fetch.requestPaused", {
      requestId: "hop",
      frameId: "main",
      request: { url: "https://other.test/SetSID" },
    });
    await until(() => answered("hop") !== undefined);
    assertEquals(answered("hop")?.method, "Fetch.continueRequest");
    // The view is told where the tab went.
    chrome.emit("Page.frameNavigated", {
      frame: { id: "main", url: "https://other.test/SetSID?x=1" },
    });
    await until(() => view.hold?.site === "https://other.test");
    // An embedded frame's navigation is not where the tab is.
    chrome.emit("Page.frameNavigated", {
      frame: { id: "inner", parentId: "main", url: "https://widgets.test/" },
    });
    await new Promise((resolve) => setTimeout(resolve, 5));
    assertEquals(view.hold?.site, "https://other.test");
    await view.viewer.handBack();
    assertEquals(view.hold, null);

    const enables = () =>
      chrome.methods().filter((m) => m === "Fetch.enable").length;
    const before = enables();
    await tools.get("browser_navigate")!.run({ url: "https://example.com/" });
    assertEquals(enables(), before + 1, "kept to its sites again");
    chrome.emit("Fetch.requestPaused", {
      requestId: "after",
      frameId: "main",
      request: { url: "https://other.test/" },
    });
    await until(() => answered("after") !== undefined);
    assertEquals(answered("after")?.method, "Fetch.failRequest");
  } finally {
    await browser.close();
  }
});

Deno.test("a session kept to sites is stopped on the network, wherever the tab was sent from", async () => {
  const chrome = fakeChrome();
  const browser = browserOn(chrome);
  try {
    const tools = toolsFor(browser, "one", () => null, ["example.com"]);
    const off = await tools.get("browser_navigate")!.run({
      url: "https://other.test/",
    });
    assert(off.isError);
    assert(off.text.includes("other.test is not one of the sites"));
    assertEquals(chrome.launches, 0, "refused before Chrome is started");

    assert(
      !(await tools.get("browser_navigate")!.run({
        url: "https://app.example.com/",
      })).isError,
    );
    const guard = chrome.sent.find(({ method }) => method === "Fetch.enable");
    assertEquals(guard?.params, {
      patterns: [{ urlPattern: "*", resourceType: "Document" }],
    });

    const answered = (requestId: string) =>
      chrome.sent.find(({ method, params }) =>
        method.startsWith("Fetch.") && params.requestId === requestId
      );
    // A link the page followed, to a site it may use, and to one it may not.
    chrome.emit("Fetch.requestPaused", {
      requestId: "ok",
      frameId: "main",
      request: { url: "https://example.com/next" },
    });
    chrome.emit("Fetch.requestPaused", {
      requestId: "away",
      frameId: "main",
      request: { url: "https://other.test/landing" },
    });
    // What the page embeds is its own business.
    chrome.emit("Fetch.requestPaused", {
      requestId: "frame",
      frameId: "inner",
      request: { url: "https://widgets.test/captcha" },
    });
    await until(() => answered("frame") !== undefined);
    assertEquals(answered("ok")?.method, "Fetch.continueRequest");
    assertEquals(answered("away")?.method, "Fetch.failRequest");
    assertEquals(answered("away")?.params.errorReason, "BlockedByClient");
    assertEquals(answered("frame")?.method, "Fetch.continueRequest");

    const told = await tools.get("browser_snapshot")!.run({});
    assert(told.text.includes("other.test is not one of the sites"));
    assert(
      !(await tools.get("browser_snapshot")!.run({})).text.includes(
        "other.test",
      ),
      "said once",
    );

    // Let go, the next session is not kept to them.
    await browser.release("one");
    assert(chrome.methods().includes("Fetch.disable"));
  } finally {
    await browser.close();
  }
});

Deno.test("a window a page opens with no opener, or past the most kept, is closed while a session holds the browser", async () => {
  const chrome = fakeChrome();
  const browser = browserOn(chrome);
  try {
    const tools = toolsFor(browser, "one");
    await tools.get("browser_snapshot")!.run({});
    // Opened by something that is not the tab, nor a window it opened.
    chrome.emit("Target.targetCreated", {
      targetInfo: { targetId: "stray", type: "page", openerId: "elsewhere" },
    });
    await until(() => chrome.methods().includes("Target.closeTarget"));
    const told = await tools.get("browser_snapshot")!.run({});
    assert(told.text.includes("opened a new window"), told.text);
    assertNothingForbidden(chrome);
  } finally {
    await browser.close();
  }
});

Deno.test("a session asks for the browser on named sites, and the human's yes lets it onto those only", async () => {
  const helm = await rig();
  try {
    const session = await helm.session();
    const ask = session.tools.get("browser_request")!;
    assert((await ask.run({ sites: "nope", why: "x" })).isError);
    assert((await ask.run({ sites: "example.com", why: " " })).isError);

    const asked = ask.run({ sites: "Example.com", why: "Read the invoice" });
    await until(() => helm.host.pendingHeldActs().length === 1);
    const [held] = helm.host.pendingHeldActs();
    assertEquals(held.toolName, BROWSER_ACT);
    assertEquals(held.input, {
      sites: ["example.com"],
      why: "Read the invoice",
    });
    assertEquals(heldTitle(held), "Use your browser");
    assertEquals(session.view().browser, undefined);
    assertEquals(
      (await helm.answer("allow")).status,
      "succeeded",
    );
    assert((await asked).text.includes("on example.com"));
    assertEquals(session.view().browser, "granted");
    assertEquals(session.view().browserSites, ["example.com"]);

    const go = session.tools.get("browser_navigate")!;
    assert((await go.run({ url: "https://other.test/" })).isError);
    assert(!(await go.run({ url: "https://example.com/" })).isError);
    // Covered already: no second card.
    assert(
      (await ask.run({ sites: "app.example.com", why: "More" })).text
        .includes("already"),
    );
    assertEquals(helm.host.pendingHeldActs().length, 0);

    // One more site is added to those it has.
    const more = ask.run({ sites: "second.test", why: "Compare" });
    await until(() => helm.host.pendingHeldActs().length === 1);
    await helm.answer("allow");
    await more;
    assertEquals(session.view().browserSites, ["example.com", "second.test"]);

    // A provider's sign-in host: its hops are on the card, and granted.
    const signIn = ask.run({ sites: "accounts.google.com", why: "Sign in" });
    await until(() => helm.host.pendingHeldActs().length === 1);
    assertEquals(helm.host.pendingHeldActs()[0].input.signInHops, [
      "Google's sign-in hops: accounts.youtube.com, accounts.google.* " +
      "(country sites), myaccount.google.com, gds.google.com",
    ]);
    await helm.answer("allow");
    assert((await signIn).text.includes("Google's sign-in hops"));
    assert(
      !(await go.run({ url: "https://accounts.youtube.com/SetSID" })).isError,
    );

    // The menu's own grant is every site.
    await session.allow();
    assertEquals(session.view().browserSites, undefined);
    assert(!(await go.run({ url: "https://other.test/" })).isError);
  } finally {
    await helm.stop();
  }
});

Deno.test("a request the human turns down gives the session nothing", async () => {
  const helm = await rig();
  try {
    const session = await helm.session();
    const asked = session.tools.get("browser_request")!.run({
      sites: "example.com",
      why: "Read the invoice",
    });
    await until(() => helm.host.pendingHeldActs().length === 1);
    await helm.answer("deny", "not that account");
    const outcome = await asked;
    assert(outcome.isError);
    assert(outcome.text.includes("not that account"));
    assertEquals(session.view().browser, undefined);

    const sandboxed = await helm.session({ sandbox: true });
    const refused = await sandboxed.tools.get("browser_request")!.run({
      sites: "example.com",
      why: "x",
    });
    assert(refused.text.includes("sandboxed"));
    assertEquals(helm.host.pendingHeldActs().length, 0);
  } finally {
    await helm.stop();
  }
});

Deno.test("a database from before sites keeps its grants, as every site", () => {
  const path = Deno.makeTempFileSync({ suffix: ".db" });
  const old = new DatabaseSync(path);
  old.exec(
    "CREATE TABLE session_browser (session_id TEXT PRIMARY KEY, " +
      "granted_by TEXT NOT NULL, granted_at TEXT NOT NULL) WITHOUT ROWID",
  );
  old.exec("INSERT INTO session_browser VALUES ('s', 'alice', 'then')");
  old.close();
  const store = new Store(path);
  try {
    assertEquals(store.sessionBrowser("s"), { sites: null });
    store.grantBrowser("s", "alice", ["example.com"]);
    assertEquals(store.sessionBrowser("s"), { sites: ["example.com"] });
  } finally {
    store.close();
  }
});

Deno.test("Chrome is started with no window, and helm opens the tab behind", async () => {
  assert(chromeArgs("/profiles/helm").includes("--no-startup-window"));
  const chrome = fakeChrome({
    "Target.getTargets": () => ({ targetInfos: [] }),
    "Target.createTarget": () => ({ targetId: "made" }),
  });
  const browser = browserOn(chrome);
  try {
    await browser.page("one");
    const made = chrome.sent.find(({ method }) =>
      method === "Target.createTarget"
    );
    assertEquals(made?.params, { url: "about:blank", background: true });
    const attached = chrome.sent.find(({ method }) =>
      method === "Target.attachToTarget"
    );
    assertEquals(attached?.params.targetId, "made");
  } finally {
    await browser.close();
  }
});

Deno.test("a finger's tap is a click and its drag a scroll, as input the server takes", () => {
  const tap = tapInputs(10, 20);
  assertEquals(tap.map((input) => input.kind === "mouse" && input.type), [
    "mouseMoved",
    "mousePressed",
    "mouseReleased",
  ]);
  const drag = dragInput(10, 20, 0, -30);
  assert(drag.kind === "mouse");
  assertEquals(drag.deltaY, 30, "the page follows the finger");
  for (const input of [...tap, drag, ...keyInputs("Enter", "Enter", 13)]) {
    assertEquals(parseBrowserInput(JSON.parse(JSON.stringify(input))), input);
  }
});

/** What helm never sends Chrome: each is something a page could notice. */
function assertNothingForbidden(chrome: ReturnType<typeof fakeChrome>) {
  const forbidden = chrome.methods().filter((method) =>
    method.startsWith("Runtime.") || method.startsWith("Emulation.") ||
    method === "Page.addScriptToEvaluateOnNewDocument" ||
    method === "Input.dispatchTouchEvent" || method.startsWith("WebAuthn.")
  );
  assertEquals(forbidden, []);
}

/** What was sent last of `method`, and to which session. */
function lastSent(chrome: ReturnType<typeof fakeChrome>, method: string) {
  return chrome.sent.findLast((each) => each.method === method);
}

Deno.test("zooming the picture keeps the point under the fingers, and its edges", () => {
  // In about a point: what was under it stays under it.
  const zoomed = zoomAt(FIT, 2, 100, 50);
  assertEquals(zoomed, { scale: 2, x: -100, y: -50 });
  const base = { left: 10, top: 20, width: 400, height: 300 };
  const size = { width: 1600, height: 1200 };
  // A finger at the same place on screen lands on the same place in the tab.
  assertEquals(
    toTab(110, 70, zoomedBox(base, zoomed), size),
    toTab(110, 70, base, size),
  );
  // Elsewhere, the zoomed picture maps to half as far in the tab.
  assertEquals(toTab(10, 20, base, size), [0, 0]);
  assertEquals(toTab(10, 20, zoomedBox(base, zoomed), size), [200, 100]);
  assertEquals(toTab(410, 320, base, size), [1600, 1200]);
  assertEquals(toTab(410, 320, zoomedBox(base, zoomed), size), [1000, 700]);

  // Never smaller than it fits, never past five times, never off an edge.
  assertEquals(clampZoom({ scale: 0.5, x: 30, y: 30 }, 400, 300), FIT);
  assertEquals(clampZoom({ scale: 9, x: 0, y: 0 }, 400, 300).scale, 5);
  assertEquals(clampZoom({ scale: 2, x: 50, y: -900 }, 400, 300), {
    scale: 2,
    x: 0,
    y: -300,
  });

  // A pinch: fingers twice as far apart, the midpoint moved 10 px right.
  assertEquals(
    pinch(FIT, 100, 200, 150, 200, 210, 150, 400, 300),
    { scale: 2, x: -190, y: -150 },
  );
  // Fingers that have not moved leave it as it was.
  const kept = { scale: 2, x: -40, y: -60 };
  assertEquals(pinch(kept, 80, 100, 100, 80, 100, 100, 400, 300), kept);

  // A double tap zooms in about the point, and the next goes back to fit.
  const tapped = doubleTap(FIT, 100, 50, 400, 300);
  assertEquals(tapped, { scale: 2, x: -100, y: -50 });
  assertEquals(doubleTap(tapped, 100, 50, 400, 300), FIT);
  // Near a corner, the point stays under the finger, inside the picture.
  assertEquals(doubleTap(FIT, 395, 295, 400, 300), {
    scale: 2,
    x: -395,
    y: -295,
  });
  assertEquals(zoomTransform(FIT), "");
  assertEquals(zoomTransform(tapped), "translate(-100px, -50px) scale(2)");
});

Deno.test("a view answers a dialog, or shows a window, with only well-formed asks", () => {
  assertEquals(parseViewControl({ kind: "dialog", id: 1, accept: true }), {
    kind: "dialog",
    id: 1,
    accept: true,
  });
  assertEquals(
    parseViewControl({ kind: "dialog", id: 2, accept: true, text: "tea" }),
    { kind: "dialog", id: 2, accept: true, text: "tea" },
  );
  assertEquals(parseViewControl({ kind: "dialog", accept: true }), null);
  assertEquals(
    parseViewControl({ kind: "dialog", id: "1", accept: true }),
    null,
  );
  assertEquals(
    parseViewControl({ kind: "dialog", id: 1, accept: "yes" }),
    null,
  );
  assertEquals(
    parseViewControl({ kind: "dialog", id: 1, accept: true, text: 3 }),
    null,
  );
  assertEquals(
    parseViewControl({
      kind: "dialog",
      id: 1,
      accept: true,
      text: "x".repeat(200_000),
    }),
    null,
  );
  assertEquals(parseViewControl({ kind: "window", id: "ABC123" }), {
    kind: "window",
    id: "ABC123",
  });
  assertEquals(parseViewControl({ kind: "window", id: "../tab" }), null);
  assertEquals(parseViewControl({ kind: "window" }), null);
});

Deno.test("a dialog stops an agent's act at once, and only the view that holds the browser answers it", async () => {
  const chrome = fakeChrome({
    // A click whose page opens a dialog: Chrome answers it only once the
    // dialog is.
    "Input.dispatchMouseEvent": () => HANG,
  });
  const browser = browserOn(chrome);
  try {
    const tools = toolsFor(browser, "one");
    await tools.get("browser_snapshot")!.run({});
    const watcher = viewOf(browser);
    await until(() => chrome.methods().includes("Page.startScreencast"));

    let more = false;
    const acting = browser.act("one", () => null, "use", async (page) => {
      await page.clickAt(5, 5);
      more = true;
      await page.url();
      return "done";
    });
    await until(() => chrome.methods().includes("Input.dispatchMouseEvent"));
    chrome.emit("Page.javascriptDialogOpening", {
      url: "https://example.com/form?code=secret",
      message: "Are you sure?",
      type: "confirm",
      defaultPrompt: "",
      hasBrowserHandler: false,
    });
    const error = await assertRejects(() => acting, BrowserDialogOpen);
    assert(error.message.includes("https://example.com"), error.message);
    assert(!error.message.includes("secret"), "the site, not the address");
    assert(error.message.includes("Agents may not answer one"));
    assert(!more);

    // A watcher sees it, and cannot answer it.
    const confirmId = watcher.states.at(-1)?.dialog?.id ?? -1;
    assertEquals(watcher.states.at(-1)?.dialog, {
      id: confirmId,
      type: "confirm",
      message: "Are you sure?",
      defaultPrompt: "",
      site: "https://example.com",
      answerable: false,
    });
    watcher.viewer.answerDialog(confirmId, true);

    // The next tool is told, plainly, and nothing reaches the tab.
    const sent = chrome.sent.length;
    const told = await tools.get("browser_snapshot")!.run({});
    assert(told.isError);
    assert(told.text.includes("opened a JavaScript confirm dialog"), told.text);
    assert(told.text.includes("Browser view"), told.text);
    assert(
      !chrome.sent.slice(sent).some(({ method }) =>
        method === "Accessibility.getFullAXTree"
      ),
    );

    // The user takes over; another view is told nothing of the dialog.
    const other = viewOf(browser);
    await watcher.viewer.takeOver();
    assertEquals(watcher.states.at(-1)?.dialog?.answerable, true);
    assertEquals(other.states.at(-1)?.dialog, null);
    other.viewer.answerDialog(confirmId, true);
    // An answer meant for another dialog is not given to this one.
    watcher.viewer.answerDialog(confirmId + 1, true);
    // Input to the page waits for the dialog, as in Chrome: it is dropped.
    watcher.viewer.input({ kind: "text", text: "dropped" });
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert(!chrome.methods().includes("Page.handleJavaScriptDialog"));
    assert(!chrome.methods().includes("Input.insertText"));

    watcher.viewer.answerDialog(confirmId, false);
    await until(() => chrome.methods().includes("Page.handleJavaScriptDialog"));
    assertEquals(lastSent(chrome, "Page.handleJavaScriptDialog"), {
      method: "Page.handleJavaScriptDialog",
      params: { accept: false },
      sessionId: "tab-session",
    });
    assertEquals(watcher.states.at(-1)?.dialog, null);
    // What was left of the agent's act stays stopped.
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert(!more);

    // A prompt's answer carries its text, from the holder only.
    chrome.emit("Page.javascriptDialogOpening", {
      url: "https://example.com/",
      message: "Your name?",
      type: "prompt",
      defaultPrompt: "alice",
    });
    assertEquals(watcher.states.at(-1)?.dialog?.defaultPrompt, "alice");
    watcher.viewer.answerDialog(
      watcher.states.at(-1)?.dialog?.id ?? -1,
      true,
      "bob",
    );
    await until(() =>
      lastSent(chrome, "Page.handleJavaScriptDialog")?.params.promptText ===
        "bob"
    );
    // One the page closes itself goes from the view.
    chrome.emit("Page.javascriptDialogOpening", {
      url: "https://example.com/",
      message: "",
      type: "beforeunload",
    });
    assertEquals(watcher.states.at(-1)?.dialog?.type, "beforeunload");
    chrome.emit("Page.javascriptDialogClosed", { result: true, userInput: "" });
    assertEquals(watcher.states.at(-1)?.dialog, null);

    await watcher.viewer.handBack();
    assert(!(await tools.get("browser_snapshot")!.run({})).isError);
    assertNothingForbidden(chrome);
  } finally {
    await browser.close();
  }
});

/** A Chrome whose windows are listed as a test opens and closes them. */
function windowedChrome(
  options: {
    stuck?: boolean;
    answers?: Record<string, (params: Json, sessionId?: string) => Json>;
  } = {},
) {
  const windows = new Set<string>();
  const chrome = fakeChrome({
    ...options.answers,
    "Target.getTargets": () => ({
      targetInfos: [
        { targetId: "tab", type: "page", url: "https://example.com/" },
        ...[...windows].map((targetId) => ({
          targetId,
          type: "page",
          url: "https://accounts.example/",
        })),
      ],
    }),
    "Target.attachToTarget": (params) => ({
      sessionId: params.targetId === "tab"
        ? "tab-session"
        : `${params.targetId}-session`,
    }),
    "Target.closeTarget": (params) => {
      if (!options.stuck) windows.delete(String(params.targetId));
      return { success: true };
    },
  });
  return {
    chrome,
    windows,
    open(targetId: string) {
      windows.add(targetId);
      chrome.emit("Target.targetCreated", {
        targetInfo: {
          targetId,
          type: "page",
          openerId: "tab",
          url: "https://accounts.example/",
          title: "Sign in",
        },
      });
    },
  };
}

Deno.test("a window a page opens while the user holds the browser is kept, shown, and closed at the hand-back", async () => {
  const { chrome, windows, open } = windowedChrome();
  const browser = browserOn(chrome);
  try {
    const tools = toolsFor(browser, "one");
    await tools.get("browser_snapshot")!.run({});
    const view = viewOf(browser);
    await until(() => chrome.methods().includes("Page.startScreencast"));
    await view.viewer.takeOver();

    open("popup");
    await until(() =>
      lastSent(chrome, "Page.startScreencast")?.sessionId === "popup-session"
    );
    assert(!chrome.methods().includes("Target.closeTarget"), "kept");
    assertEquals(lastSent(chrome, "Target.attachToTarget")?.params, {
      targetId: "popup",
      flatten: true,
    });
    assert(
      chrome.sent.some(({ method, sessionId }) =>
        method === "Page.enable" && sessionId === "popup-session"
      ),
    );
    assertEquals(
      lastSent(chrome, "Page.stopScreencast")?.sessionId,
      "tab-session",
    );
    assertEquals(view.states.at(-1)?.windows, [
      { id: "tab", tab: true, label: "Tab", shown: false },
      { id: "popup", tab: false, label: "Sign in", shown: true },
    ]);

    // Its frames reach the holder, and are acknowledged on its session.
    chrome.emit("Page.screencastFrame", {
      data: "popup",
      sessionId: 3,
      metadata: { deviceWidth: 500, deviceHeight: 600 },
    }, "popup-session");
    assertEquals(view.frames.at(-1), {
      data: "popup",
      width: 500,
      height: 600,
    });
    await until(() =>
      lastSent(chrome, "Page.screencastFrameAck")?.sessionId === "popup-session"
    );
    // Its input goes to it.
    view.viewer.input({ kind: "text", text: "alice" });
    await until(() => chrome.methods().includes("Input.insertText"));
    assertEquals(
      lastSent(chrome, "Input.insertText")?.sessionId,
      "popup-session",
    );

    // The strip switches back to the tab, and to the window again.
    view.viewer.showWindow("tab");
    await until(() =>
      lastSent(chrome, "Page.startScreencast")?.sessionId === "tab-session"
    );
    assertEquals(view.states.at(-1)?.windows.find((w) => w.shown)?.id, "tab");
    view.viewer.showWindow("nonsense");
    view.viewer.showWindow("popup");
    await until(() =>
      lastSent(chrome, "Page.startScreencast")?.sessionId === "popup-session"
    );
    // A dialog in the tab brings the holder back to it.
    chrome.emit("Page.javascriptDialogOpening", {
      url: "https://example.com/",
      message: "Hi",
      type: "alert",
    });
    await until(() =>
      view.states.at(-1)?.windows.find((w) => w.shown)?.id === "tab"
    );
    assertEquals(view.states.at(-1)?.dialog?.message, "Hi");
    view.viewer.answerDialog(view.states.at(-1)?.dialog?.id ?? -1, true);
    await until(() => chrome.methods().includes("Page.handleJavaScriptDialog"));
    view.viewer.showWindow("popup");
    await until(() =>
      lastSent(chrome, "Page.startScreencast")?.sessionId === "popup-session"
    );

    // It closes itself: the view goes back to the tab.
    windows.delete("popup");
    chrome.emit("Target.targetDestroyed", { targetId: "popup" });
    assertEquals(view.states.at(-1)?.windows, []);
    await until(() =>
      lastSent(chrome, "Page.startScreencast")?.sessionId === "tab-session"
    );

    // One still open at the hand-back is closed, and seen gone, first.
    open("second");
    await until(() =>
      view.states.at(-1)?.windows.some((w) => w.id === "second") ?? false
    );
    await view.viewer.handBack();
    assertEquals(lastSent(chrome, "Target.closeTarget")?.params, {
      targetId: "second",
    });
    assertEquals(windows.size, 0);
    assert(
      !chrome.sent.some(({ method, params }) =>
        method === "Page.navigate" && params.url === "about:blank"
      ),
    );
    const after = await tools.get("browser_snapshot")!.run({});
    assert(
      after.text.startsWith(
        "The user handed the browser back. The tab is on https://example.com.",
      ),
      after.text,
    );
    // Once the user has let go, a window the page opens is kept for them
    // again, not shown to the session, and closed as the tab moves on.
    open("third");
    await until(() =>
      chrome.sent.some(({ method, sessionId }) =>
        method === "Page.enable" && sessionId === "third-session"
      )
    );
    await tools.get("browser_navigate")!.run({ url: "https://example.com/" });
    assert(
      chrome.sent.some(({ method, params }) =>
        method === "Target.closeTarget" && params.targetId === "third"
      ),
    );
    assertNothingForbidden(chrome);
  } finally {
    await browser.close();
  }
});

Deno.test("a sign-in window a page opens while a session holds the browser is kept for the user, shown when they take over", async () => {
  const { chrome, windows, open } = windowedChrome();
  const browser = browserOn(chrome);
  try {
    const tools = toolsFor(browser, "one");
    await tools.get("browser_snapshot")!.run({});
    const view = viewOf(browser);
    await until(() => chrome.methods().includes("Page.startScreencast"));

    // The session clicks "Sign in"; the page opens its popup.
    open("popup");
    await until(() =>
      chrome.sent.some(({ method, sessionId }) =>
        method === "Page.enable" && sessionId === "popup-session"
      )
    );
    assert(!chrome.methods().includes("Target.closeTarget"), "kept");
    // Nobody but the user sees it: not cast, not in any view's strip.
    assert(
      !chrome.sent.some(({ method, sessionId }) =>
        method === "Page.startScreencast" && sessionId === "popup-session"
      ),
    );
    assertEquals(view.states.at(-1)?.windows, []);
    // The agent is told, once, and still works in the tab.
    const told = await tools.get("browser_snapshot")!.run({});
    assert(!told.isError, told.text);
    assert(
      told.text.includes(
        "(on https://accounts.example), which helm keeps " +
          "for the user",
      ),
      told.text,
    );
    assert(told.text.includes("browser_hand_over"), told.text);
    const again = await tools.get("browser_snapshot")!.run({});
    assert(!again.text.includes("keeps for the user"), again.text);

    // The user takes over: the window is what they see.
    await view.viewer.takeOver();
    await until(() =>
      lastSent(chrome, "Page.startScreencast")?.sessionId === "popup-session"
    );
    assertEquals(view.states.at(-1)?.windows, [
      { id: "tab", tab: true, label: "Tab", shown: false },
      { id: "popup", tab: false, label: "Sign in", shown: true },
    ]);
    view.viewer.input({ kind: "text", text: "alice" });
    await until(() => chrome.methods().includes("Input.insertText"));
    assertEquals(
      lastSent(chrome, "Input.insertText")?.sessionId,
      "popup-session",
    );

    // The provider closes it: back to the tab, which the page signed in.
    windows.delete("popup");
    chrome.emit("Target.targetDestroyed", { targetId: "popup" });
    assertEquals(view.states.at(-1)?.windows, []);
    await until(() =>
      lastSent(chrome, "Page.startScreencast")?.sessionId === "tab-session"
    );
    await view.viewer.handBack();
    assert(
      !chrome.sent.some(({ method, params }) =>
        method === "Target.closeTarget" && params.targetId === "popup"
      ),
      "never closed by helm",
    );
    const after = await tools.get("browser_snapshot")!.run({});
    assert(after.text.startsWith("The user handed the browser back."));
    assertNothingForbidden(chrome);
  } finally {
    await browser.close();
  }
});

Deno.test("windows kept for the user go when the tab moves on or the session lets go, and at most two are kept", async () => {
  const { chrome, windows, open } = windowedChrome();
  const browser = browserOn(chrome);
  const closed = (id: string) =>
    chrome.sent.some(({ method, params }) =>
      method === "Target.closeTarget" && params.targetId === id
    );
  try {
    const tools = toolsFor(browser, "one");
    await tools.get("browser_snapshot")!.run({});

    // One that closes by itself before the agent looks (a sign-in that
    // needed nobody) is told as such.
    open("quick");
    windows.delete("quick");
    chrome.emit("Target.targetDestroyed", { targetId: "quick" });
    const quick = await tools.get("browser_snapshot")!.run({});
    assert(quick.text.includes("closed by itself"), quick.text);

    open("a");
    open("b");
    open("c");
    await until(() => closed("c"));
    assert(!closed("a") && !closed("b"));
    const told = await tools.get("browser_snapshot")!.run({});
    assert(told.text.includes("at most 2"), told.text);

    // Going elsewhere closes them, and sees them gone.
    await tools.get("browser_navigate")!.run({ url: "https://example.com/x" });
    assert(closed("a") && closed("b"));
    assertEquals(windows.size, 0);

    // Letting go closes one too.
    open("d");
    await until(() =>
      chrome.sent.some(({ method, sessionId }) =>
        method === "Page.enable" && sessionId === "d-session"
      )
    );
    await tools.get("browser_release")!.run({});
    assert(closed("d"));
    assertEquals(windows.size, 0);
    assertNothingForbidden(chrome);
  } finally {
    await browser.close();
  }
});

Deno.test("a window kept for the user goes only where a sign-in goes, until the user takes over", async () => {
  const { chrome, windows, open } = windowedChrome();
  const browser = browserOn(chrome);
  const closed = (id: string) =>
    chrome.sent.some(({ method, params }) =>
      method === "Target.closeTarget" && params.targetId === id
    );
  const answered = (requestId: string) =>
    chrome.sent.find(({ method, params }) =>
      method.startsWith("Fetch.") && params.requestId === requestId
    );
  const go = (id: string, requestId: string, url: string, frameId = "main") =>
    chrome.emit("Fetch.requestPaused", {
      requestId,
      frameId,
      request: { url },
    }, `${id}-session`);
  try {
    const tools = toolsFor(browser, "one", () => null, ["example.com"]);
    await tools.get("browser_snapshot")!.run({});
    open("popup");
    await until(() =>
      chrome.sent.some(({ method, sessionId }) =>
        method === "Fetch.enable" && sessionId === "popup-session"
      )
    );
    await until(() =>
      chrome.sent.some(({ method, sessionId }) =>
        method === "Page.enable" && sessionId === "popup-session"
      )
    );
    go("popup", "r1", "https://acme-app.firebaseapp.com/__/auth/handler?x=1");
    go("popup", "r2", "https://accounts.google.com/o/oauth2/auth");
    go("popup", "r3", "https://accounts.youtube.com/accounts/SetSID");
    go("popup", "r4", "https://login.example/", "a-frame-in-it");
    go("popup", "r5", "https://app.example.com/signed-in");
    await until(() => answered("r5") !== undefined);
    for (const id of ["r1", "r2", "r3", "r4", "r5"]) {
      assertEquals(answered(id)?.method, "Fetch.continueRequest", id);
      assertEquals(answered(id)?.sessionId, "popup-session");
    }
    assert(!closed("popup"));

    // Anywhere else: stopped, closed, and the agent told the host.
    go("popup", "r6", "https://bank.example/transfer?to=mallory");
    await until(() => closed("popup"));
    assertEquals(answered("r6")?.method, "Fetch.failRequest");
    windows.delete("popup");
    chrome.emit("Target.targetDestroyed", { targetId: "popup" });
    const told = await tools.get("browser_snapshot")!.run({});
    assert(told.text.includes("went to bank.example"), told.text);
    assert(!told.text.includes("closed by itself"), told.text);

    // While the user holds the browser, it goes where they take it.
    open("second");
    await until(() =>
      chrome.sent.some(({ method, sessionId }) =>
        method === "Page.enable" && sessionId === "second-session"
      )
    );
    const view = viewOf(browser);
    await view.viewer.takeOver();
    go("second", "r7", "https://bank.example/");
    await until(() => answered("r7") !== undefined);
    assertEquals(answered("r7")?.method, "Fetch.continueRequest");
    await view.viewer.handBack();
    assert(closed("second"));
    assertNothingForbidden(chrome);
  } finally {
    await browser.close();
  }
});

Deno.test("a link's new window, which cannot reach its opener, is closed; a dialog in a kept window is told", async () => {
  const { chrome, windows, open } = windowedChrome();
  const browser = browserOn(chrome);
  try {
    const tools = toolsFor(browser, "one");
    await tools.get("browser_snapshot")!.run({});
    windows.add("link");
    chrome.emit("Target.targetCreated", {
      targetInfo: {
        targetId: "link",
        type: "page",
        openerId: "tab",
        canAccessOpener: false,
        url: "https://elsewhere.example/",
      },
    });
    await until(() =>
      chrome.sent.some(({ method, params }) =>
        method === "Target.closeTarget" && params.targetId === "link"
      )
    );
    const told = await tools.get("browser_snapshot")!.run({});
    assert(told.text.includes("opened a new window"), told.text);

    open("popup");
    await until(() =>
      chrome.sent.some(({ method, sessionId }) =>
        method === "Page.enable" && sessionId === "popup-session"
      )
    );
    chrome.emit("Page.javascriptDialogOpening", {
      url: "https://accounts.example/",
      message: "Leave?",
      type: "confirm",
    }, "popup-session");
    const asked = await tools.get("browser_snapshot")!.run({});
    assert(!asked.isError, asked.text);
    assert(asked.text.includes("asks something (a dialog)"), asked.text);
    assert(asked.text.includes("keeps for the user"), asked.text);
    // The user's take-over shows the window that asks, with its dialog.
    const view = viewOf(browser);
    await view.viewer.takeOver();
    await until(() => view.states.at(-1)?.dialog?.message === "Leave?");
    assertNothingForbidden(chrome);
  } finally {
    await browser.close();
  }
});

Deno.test("a window that will not close at the hand-back clears the tab, and the session is told", async () => {
  const { chrome, open } = windowedChrome({ stuck: true });
  const browser = new Browser({
    executable: "chrome",
    profileDir: Deno.makeTempDirSync({ prefix: "helm-browser-" }),
    launch: chrome.launch,
    settleMs: 0,
    closeWaitMs: 30,
  });
  try {
    const tools = toolsFor(browser, "one");
    await tools.get("browser_snapshot")!.run({});
    const view = viewOf(browser);
    await view.viewer.takeOver();
    open("popup");
    await until(() => view.states.at(-1)?.windows.length === 2);
    const holds: unknown[] = [];
    browser.onHold((change) => holds.push(change));
    await view.viewer.handBack();
    const cleared = chrome.sent.findIndex(({ method, params }) =>
      method === "Page.navigate" && params.url === "about:blank"
    );
    assert(cleared > -1, "the tab is cleared");
    assertEquals(chrome.sent[cleared].sessionId, "tab-session");
    const after = await tools.get("browser_snapshot")!.run({});
    assert(
      after.text.startsWith(
        "The user handed the browser back. A window opened during it would " +
          "not close, so the tab was cleared.",
      ),
      after.text,
    );
    assertNothingForbidden(chrome);
  } finally {
    await browser.close();
  }
});

Deno.test("a window a page opens while the user holds the browser with no session set aside is shown too", async () => {
  const { chrome, windows, open } = windowedChrome();
  const browser = browserOn(chrome);
  try {
    const view = viewOf(browser);
    await view.viewer.takeOver();
    open("popup");
    await until(() => view.states.at(-1)?.windows.length === 2);
    // A second view is told nothing of the windows.
    const other = viewOf(browser);
    assertEquals(other.states.at(-1)?.windows, []);
    other.viewer.showWindow("tab");
    await new Promise((resolve) => setTimeout(resolve, 10));
    assertEquals(view.states.at(-1)?.windows.find((w) => w.shown)?.id, "popup");
    // A window that opens as the hand-back closes the others is closed, and
    // seen gone, too: no session is there to close it later.
    const closing = view.viewer.handBack();
    await until(() => chrome.methods().includes("Target.closeTarget"));
    windows.add("late");
    await closing;
    assertEquals(windows.size, 0);
    assert(
      chrome.sent.some(({ method, params }) =>
        method === "Target.closeTarget" && params.targetId === "late"
      ),
    );
    assertNothingForbidden(chrome);
  } finally {
    await browser.close();
  }
});

Deno.test("a dialog in the tab does not leave the user's input to a window of the same site holding everything up", async () => {
  const { chrome, open } = windowedChrome({
    answers: {
      // The window shares the tab's process: what it is sent waits on the
      // tab's dialog.
      "Input.insertText": () => HANG,
    },
  });
  const browser = browserOn(chrome);
  try {
    const view = viewOf(browser);
    await view.viewer.takeOver();
    open("popup");
    await until(() =>
      view.states.at(-1)?.windows.find((w) => w.shown)?.id === "popup"
    );
    view.viewer.input({ kind: "text", text: "alice" });
    await until(() => chrome.methods().includes("Input.insertText"));
    chrome.emit("Page.javascriptDialogOpening", {
      url: "https://example.com/",
      message: "Hi",
      type: "alert",
    });
    // Shown, and answered, at once: not after the input's 25 s.
    await until(() =>
      view.states.at(-1)?.windows.find((w) => w.shown)?.id === "tab"
    );
    view.viewer.answerDialog(view.states.at(-1)?.dialog?.id ?? -1, true);
    await until(() => chrome.methods().includes("Page.handleJavaScriptDialog"));
    assertNothingForbidden(chrome);
  } finally {
    await browser.close();
  }
});

// Slice 3: secrets (`docs/design/browser-remote.md`, layer 4).

Deno.test("a view sends a secret only as the secret kind, and asks secret mode and a hand-back's answer plainly", () => {
  assertEquals(parseBrowserInput({ kind: "secret", text: "h" }), {
    kind: "secret",
    text: "h",
  });
  assertEquals(parseBrowserInput({ kind: "secret", text: "" }), null);
  assertEquals(
    parseBrowserInput({ kind: "secret", text: "x".repeat(5000) }),
    null,
  );
  assertEquals(parseBrowserInput({ kind: "secret", text: 7 }), null);
  assertEquals(parseViewControl({ kind: "secret-mode", on: true }), {
    kind: "secret-mode",
    on: true,
  });
  assertEquals(parseViewControl({ kind: "secret-mode", on: "yes" }), null);
  assertEquals(parseViewControl({ kind: "hand-back", clean: true }), {
    kind: "hand-back",
    clean: true,
  });
  assertEquals(parseViewControl({ kind: "hand-back", clear: true }), {
    kind: "hand-back",
    clear: true,
  });
  assertEquals(parseViewControl({ kind: "hand-back", clean: "yes" }), {
    kind: "hand-back",
  });
});

Deno.test("a typed character goes in as that key; a fill as one committed text, never split", () => {
  assertEquals(secretCommands("h"), [
    ["Input.dispatchKeyEvent", {
      type: "keyDown",
      key: "h",
      code: "KeyH",
      windowsVirtualKeyCode: 72,
      nativeVirtualKeyCode: 72,
      text: "h",
    }],
    ["Input.dispatchKeyEvent", {
      type: "keyUp",
      key: "h",
      code: "KeyH",
      windowsVirtualKeyCode: 72,
      nativeVirtualKeyCode: 72,
    }],
  ]);
  assertEquals(secretCommands("7")[0][1].code, "Digit7");
  // One character however many UTF-16 units: still one key.
  assertEquals(secretCommands("😀").length, 2);
  assertEquals(secretCommands("😀")[0][1].text, "😀");
  assertEquals(secretCommands("hunter2"), [
    ["Input.insertText", { text: "hunter2" }],
  ]);
});

Deno.test("a password field, or a field for a one-time code, is a place for a secret", () => {
  assertEquals(secretField("INPUT", ["type", "password"]), "password");
  assertEquals(secretField("input", ["TYPE", "Password"]), "password");
  assertEquals(
    secretField("INPUT", ["type", "text", "autocomplete", "one-time-code"]),
    "one-time-code",
  );
  assertEquals(
    secretField("INPUT", ["autocomplete", "username current-password"]),
    "password",
  );
  assertEquals(secretField("INPUT", ["type", "email"]), null);
  assertEquals(secretField("TEXTAREA", ["type", "password"]), null);
});

Deno.test("a snapshot never carries a password field's value, nor one whose field cannot say", async () => {
  const nodes: AxNode[] = [
    { nodeId: "1", role: { value: "RootWebArea" }, childIds: ["2", "3", "4"] },
    {
      nodeId: "2",
      role: { value: "textbox" },
      name: { value: "Email" },
      value: { value: "alice@example.com" },
      backendDOMNodeId: 11,
    },
    {
      nodeId: "3",
      role: { value: "textbox" },
      name: { value: "Password" },
      value: { value: "hunter2" },
      backendDOMNodeId: 12,
    },
    {
      nodeId: "4",
      role: { value: "textbox" },
      name: { value: "Gone" },
      value: { value: "s3cret-gone" },
      backendDOMNodeId: 13,
    },
  ];
  const asked: number[] = [];
  const cdp: Cdp = new Cdp((text) => {
    const { id, method, params } = JSON.parse(text);
    const reply = (message: Json) =>
      queueMicrotask(() => cdp.receive(JSON.stringify({ id, ...message })));
    if (method === "Accessibility.getFullAXTree") reply({ result: { nodes } });
    else if (method === "DOM.describeNode") {
      asked.push(params.backendNodeId);
      if (params.backendNodeId === 13) {
        reply({ error: { message: "No node with given id found" } });
      } else {
        reply({
          result: {
            node: {
              nodeName: "INPUT",
              attributes: params.backendNodeId === 12
                ? ["type", "password", "value", "hunter2"]
                : ["type", "email"],
            },
          },
        });
      }
    } else reply({ result: {} });
  });
  const text = await new Page(cdp, "tab").snapshot();
  assert(text.includes('textbox "Email" value="alice@example.com"'), text);
  assert(text.includes('textbox "Password" [ref=12]'), text);
  assert(!text.includes("hunter2"), text);
  assert(!text.includes("s3cret-gone"), text);
  assertEquals(asked.sort(), [11, 12, 13], "every valued field, at once");
  cdp.close();
});

/**
 * A Chrome whose tab is at `state.url`, which a navigation changes, and
 * whose focused element is `state.focus` after a tap.
 */
function secretChrome(more: Record<string, (params: Json) => Json> = {}) {
  const state = {
    url: "https://example.com/login",
    focus: null as string[] | null,
    blankWorks: true,
  };
  const chrome: ReturnType<typeof fakeChrome> = fakeChrome({
    "Page.getFrameTree": () => ({
      frameTree: { frame: { id: "main", url: state.url } },
    }),
    "Page.navigate": (params) => {
      if (params.url !== "about:blank" || state.blankWorks) {
        state.url = String(params.url);
      }
      queueMicrotask(() => chrome.emit("Page.loadEventFired", {}));
      return {};
    },
    "DOM.getDocument": () => ({ root: { nodeId: 1 } }),
    "DOM.querySelector": () => ({ nodeId: state.focus ? 9 : 0 }),
    "DOM.describeNode": (params) => ({
      node: {
        nodeName: "INPUT",
        attributes: params.nodeId === 9 ? state.focus ?? [] : [],
      },
    }),
    ...more,
  });
  return { chrome, state };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 15));

Deno.test("a secret goes only to the site shown as secret mode began, key by key or as one fill, told to no other view", async () => {
  const { chrome, state } = secretChrome();
  const browser = browserOn(chrome);
  const view = viewOf(browser);
  const other = viewOf(browser);
  await view.viewer.takeOver();

  // Before secret mode, a secret is dropped.
  view.viewer.input({ kind: "secret", text: "x" });
  await settle();
  assert(!chrome.methods().includes("Input.dispatchKeyEvent"));

  view.viewer.secretMode(true);
  await until(() => view.hold?.secret !== null);
  assertEquals(view.hold?.secret, { origin: "https://example.com" });
  assertEquals(view.hold?.tainted, true);
  assertEquals(other.hold?.secret, null, "no other view is told");
  assertEquals(other.hold?.tainted, false);

  // Another view, even the user's own, sends nothing.
  other.viewer.input({ kind: "secret", text: "z" });
  view.viewer.input({ kind: "secret", text: "h" });
  view.viewer.input({ kind: "secret", text: "unter2" });
  await until(() => chrome.methods().includes("Input.insertText"));
  const put = chrome.sent.filter(({ method }) =>
    method === "Input.dispatchKeyEvent" || method === "Input.insertText"
  ).map(({ method, params }) => [method, params.type ?? "", params.text]);
  assertEquals(put, [
    ["Input.dispatchKeyEvent", "keyDown", "h"],
    ["Input.dispatchKeyEvent", "keyUp", undefined],
    ["Input.insertText", "", "unter2"],
  ]);

  // The page went elsewhere: nothing more is sent, and the view is told.
  state.url = "https://evil.example.net/";
  const before = chrome.sent.length;
  view.viewer.input({ kind: "secret", text: "more" });
  await until(() => view.hold?.secret === null);
  assert(view.hold?.secretEnded?.includes("https://evil.example.net"));
  assert(
    !chrome.sent.slice(before).some(({ method }) =>
      method === "Input.insertText"
    ),
  );
  view.viewer.input({ kind: "secret", text: "again" });
  await settle();
  assert(
    !chrome.sent.slice(before).some(({ method }) =>
      method === "Input.insertText"
    ),
  );
  await browser.close();
});

Deno.test("after a tap, a focused password or code field is a hint, asked with nothing enabled", async () => {
  const { chrome, state } = secretChrome();
  const browser = browserOn(chrome);
  const view = viewOf(browser);
  await view.viewer.takeOver();
  state.focus = ["type", "password"];
  for (const input of tapInputs(10, 10)) view.viewer.input(input);
  await until(() => view.hold?.focus === "password");
  state.focus = ["autocomplete", "one-time-code"];
  for (const input of tapInputs(10, 20)) view.viewer.input(input);
  await until(() => view.hold?.focus === "one-time-code");
  state.focus = null;
  for (const input of tapInputs(10, 30)) view.viewer.input(input);
  await until(() => view.hold?.focus === null);
  assert(chrome.methods().includes("DOM.querySelector"));
  assert(!chrome.methods().includes("DOM.enable"));
  assert(!chrome.methods().some((method) => method.startsWith("Runtime")));
  // A hint, never a gate: secret mode starts with no such field focused.
  view.viewer.secretMode(true);
  await until(() => view.hold?.secret !== null);
  await browser.close();
});

Deno.test("a hold a secret was entered in goes back only with the user's yes, or cleared", async () => {
  const { chrome, state } = secretChrome();
  const browser = browserOn(chrome);
  await browser.page("one");
  const ends: unknown[] = [];
  browser.onHold((change) => {
    if (change.type === "end") ends.push(change);
  });
  const view = viewOf(browser);
  await view.viewer.takeOver();
  view.viewer.secretMode(true);
  await until(() => view.hold?.tainted === true);

  // Hand back with no answer: still held.
  await view.viewer.handBack();
  assert(browser.hold() !== null, "a tainted page needs the user's yes");
  await view.viewer.handBack({ clean: true });
  assertEquals(browser.hold(), null);
  assertEquals(
    browser.takeReturned("one"),
    "The user handed the browser back. The tab is on https://example.com.",
  );
  assertEquals((ends[0] as { cleared: boolean }).cleared, false);

  // Again, cleared first at the user's word.
  await view.viewer.takeOver();
  assertEquals(view.hold?.tainted, false, "a new hold starts clean");
  view.viewer.secretMode(true);
  await until(() => view.hold?.tainted === true);
  await view.viewer.handBack({ clear: true });
  assertEquals(state.url, "about:blank");
  assert(browser.takeReturned("one")?.includes("cleared the page"));
  assertEquals((ends[1] as { cleared: boolean }).cleared, true);
  await browser.close();
});

Deno.test("a hold that ends by itself after a secret clears the page before any session acts", async () => {
  let now = 1_000_000;
  const { chrome, state } = secretChrome();
  const browser = new Browser({
    executable: "chrome",
    profileDir: Deno.makeTempDirSync({ prefix: "helm-browser-" }),
    launch: chrome.launch,
    settleMs: 0,
    now: () => now,
    takeOver: { idleMs: 40, totalMs: 10_000, graceMs: 20 },
  });
  const tools = toolsFor(browser, "one");
  assert(!(await tools.get("browser_snapshot")!.run({})).isError);
  const view = viewOf(browser);
  await view.viewer.takeOver();
  view.viewer.secretMode(true);
  await until(() => view.hold?.tainted === true);
  // The view goes away (the phone locked) and never comes back.
  view.viewer.close();
  now += 30;
  await until(() => browser.hold() === null);
  assertEquals(state.url, "about:blank");
  const after = await tools.get("browser_snapshot")!.run({});
  assert(!after.isError, after.text);
  assert(
    after.text.startsWith(
      "The user's take-over of the browser ended (their view went away). " +
        "A secret was entered during it, so the page was cleared",
    ),
    after.text,
  );

  // A clearing that does not take leaves the tab to be gone from first.
  state.url = "https://example.com/login";
  state.blankWorks = false;
  const again = viewOf(browser);
  await again.viewer.takeOver();
  again.viewer.secretMode(true);
  await until(() => again.hold?.tainted === true);
  again.viewer.close();
  now += 30;
  await until(() => browser.hold() === null);
  const told = await tools.get("browser_snapshot")!.run({});
  assert(told.isError);
  assert(told.text.includes("could not be cleared"), told.text);
  const still = await tools.get("browser_screenshot")!.run({});
  assert(still.isError);
  assert(still.text.includes("browser_navigate"), still.text);
  // A jump within the page is not leaving it.
  assert(
    !(await tools.get("browser_navigate")!.run({
      url: "https://example.com/login#top",
    })).isError,
  );
  assert((await tools.get("browser_snapshot")!.run({})).isError);
  assert(
    !(await tools.get("browser_navigate")!.run({ url: "https://example.com/" }))
      .isError,
  );
  assert(!(await tools.get("browser_snapshot")!.run({})).isError);
  await browser.close();
});

/** Every file under `dir`, whole. */
function filesUnder(dir: string): Uint8Array[] {
  const files: Uint8Array[] = [];
  for (const entry of Deno.readDirSync(dir)) {
    const path = `${dir}/${entry.name}`;
    if (entry.isDirectory) files.push(...filesUnder(path));
    else if (entry.isFile) files.push(Deno.readFileSync(path));
  }
  return files;
}

function holds(haystack: Uint8Array, needle: Uint8Array): boolean {
  outer: for (let at = 0; at + needle.length <= haystack.length; at++) {
    for (let k = 0; k < needle.length; k++) {
      if (haystack[at + k] !== needle[k]) continue outer;
    }
    return true;
  }
  return false;
}

Deno.test("helm writes a secret nowhere: not in its data, nor its output, through errors, a dropped view and a restart", async () => {
  const SECRET = "Zq7!sentinel-Pw-41x";
  const PROMPT = "prompt-sentinel-9Kd";
  const data = Deno.makeTempDirSync({ prefix: "helm-secret-" });
  const captured: string[] = [];
  const console_ = { ...console };
  const writes = {
    out: Deno.stdout.write,
    outSync: Deno.stdout.writeSync,
    err: Deno.stderr.write,
    errSync: Deno.stderr.writeSync,
  };
  const decoder = new TextDecoder();
  for (const name of ["log", "info", "warn", "error", "debug"] as const) {
    console[name] = (...args: unknown[]) =>
      captured.push(args.map((arg) => Deno.inspect(arg)).join(" "));
  }
  Deno.stdout.write = (bytes: Uint8Array) => {
    captured.push(decoder.decode(bytes));
    return Promise.resolve(bytes.length);
  };
  Deno.stdout.writeSync = (bytes: Uint8Array) => {
    captured.push(decoder.decode(bytes));
    return bytes.length;
  };
  Deno.stderr.write = Deno.stdout.write;
  Deno.stderr.writeSync = Deno.stdout.writeSync;

  // The page holds the secret in a password field once it is filled.
  let filled = "";
  let fills = 0;
  const { chrome } = secretChrome({
    // Chrome refuses one fill, and says what it was given.
    "Input.insertText": (params) => {
      filled += String(params.text);
      if (fills++ === 0) {
        throw new Error(`Cannot insert ${params.text}`);
      }
      return {};
    },
    "Input.dispatchKeyEvent": (params) => {
      if (params.type === "keyDown") filled += String(params.text ?? "");
      return {};
    },
    "Accessibility.getFullAXTree": () => ({
      nodes: [{
        nodeId: "1",
        role: { value: "textbox" },
        name: { value: "Password" },
        value: { value: filled },
        backendDOMNodeId: 5,
      }],
    }),
    "DOM.describeNode": () => ({
      node: { nodeName: "INPUT", attributes: ["type", "password"] },
    }),
  });
  const browserOf = (launch: () => Launched) =>
    new Browser({
      executable: "chrome",
      profileDir: `${data}/profile`,
      launch,
      settleMs: 0,
    });
  let browser = browserOf(chrome.launch);
  const driver = new FakeDriver();
  const config = {
    profiles: ["~/.claude"],
    defaultProfile: "~/.claude",
    defaultMode: "auto",
    defaultSandbox: false,
    idleReleaseMinutes: 0,
    dataDir: data,
  };
  const hostOn = (store: Store) =>
    new AgentHost({
      store,
      browser,
      drivers: [driver],
      config,
      resolveRepo: (cwd) => ({ repoRoot: cwd, externalGitDir: null }),
    });
  let store = new Store(`${data}/helm.db`);
  let host = hostOn(store);
  try {
    await host.start();
    const command = (body: Record<string, unknown>) => {
      const message = parseClientMessage(
        JSON.stringify({
          type: "command",
          command: { id: crypto.randomUUID(), ...body },
        }),
        "alice@example.com",
      );
      assert(message.type === "command");
      return host.execute(message.command);
    };
    const started = await command({
      kind: "start",
      cwd: data,
      prompt: "hi",
      trustDirectory: true,
    });
    const sessionId = started.sessionId!;
    await command({ kind: "set-browser", sessionId, allowed: true });
    const call = driver.calls.findLast((each) =>
      each.method === "startSession" && each.id === sessionId
    );
    assert(call?.method === "startSession");
    const tools = new Map(
      (call.input.tools ?? []).map((tool): [string, SessionTool] => [
        tool.name,
        tool,
      ]),
    );
    assert(!(await tools.get("browser_snapshot")!.run({})).isError);

    const web = served(host);
    try {
      const open = async () => {
        const socket = await web.open();
        const got: Record<string, unknown>[] = [];
        socket.onmessage = (event) => {
          if (typeof event.data === "string") got.push(JSON.parse(event.data));
        };
        return { socket, got };
      };
      const first = await open();
      first.socket.send(JSON.stringify({ kind: "take-over" }));
      await until(() => first.got.some((m) => m.type === "held"));
      const held = String(first.got.find((m) => m.type === "held")!.secret);
      first.socket.send(JSON.stringify({ kind: "secret-mode", on: true }));
      await until(() =>
        first.got.some((m) =>
          (m.hold as { secret?: unknown } | null)?.secret !== null &&
          m.type === "state" && m.hold !== null
        )
      );
      // Typed, key by key; then a fill Chrome refuses, naming it.
      for (const character of SECRET.slice(0, 2)) {
        first.socket.send(JSON.stringify({ kind: "secret", text: character }));
      }
      first.socket.send(
        JSON.stringify({ kind: "secret", text: SECRET.slice(2) }),
      );
      // A malformed message carrying it is dropped, unlogged.
      first.socket.send(`{"kind":"secret","text":"${SECRET}`);
      first.socket.send(
        JSON.stringify({ kind: "secret", text: SECRET + "x".repeat(5000) }),
      );
      await until(() => filled.includes(SECRET.slice(2)));
      // A prompt answered with text of its own.
      chrome.emit("Page.javascriptDialogOpening", {
        url: "https://example.com/login",
        message: "Name?",
        type: "prompt",
      });
      await until(() =>
        first.got.some((m) =>
          (m.dialog as { type?: string } | null)?.type === "prompt"
        )
      );
      const dialog = first.got.findLast((m) => m.dialog)!.dialog as {
        id: number;
      };
      first.socket.send(
        JSON.stringify({
          kind: "dialog",
          id: dialog.id,
          accept: true,
          text: PROMPT,
        }),
      );
      await until(() =>
        chrome.methods().includes("Page.handleJavaScriptDialog")
      );

      // The phone drops its socket, comes back, and resumes.
      first.socket.close();
      await until(() => browser.hold()?.by === "local" && true);
      const second = await open();
      second.socket.send(JSON.stringify({ kind: "resume", secret: held }));
      await until(() => second.got.some((m) => m.type === "held"));
      // Secret mode ended with the view: it is started again.
      second.socket.send(JSON.stringify({ kind: "secret-mode", on: true }));
      await until(() =>
        second.got.some((m) =>
          m.type === "state" &&
          (m.hold as { secret?: unknown } | null)?.secret
        )
      );
      second.socket.send(
        JSON.stringify({ kind: "secret", text: "!" + SECRET }),
      );
      await until(() => filled.includes("!" + SECRET));
      second.socket.send(JSON.stringify({ kind: "hand-back", clean: true }));
      await until(() => browser.hold() === null);
      second.socket.close();
    } finally {
      await web.stop();
    }
    // The session reads the page: the password's value is not in it.
    const read = await tools.get("browser_snapshot")!.run({});
    assert(!read.isError, read.text);
    assert(!read.text.includes(SECRET), read.text);

    // Chrome goes, and helm restarts on the same data.
    chrome.quit();
    await browser.close();
    await host.stop();
    store.close();
    store = new Store(`${data}/helm.db`);
    browser = browserOf(fakeChrome().launch);
    host = hostOn(store);
    await host.start();
  } finally {
    await browser.close();
    await host.stop();
    store.close();
    Object.assign(console, console_);
    Deno.stdout.write = writes.out;
    Deno.stdout.writeSync = writes.outSync;
    Deno.stderr.write = writes.err;
    Deno.stderr.writeSync = writes.errSync;
  }
  assert(filled.includes(SECRET), "the secret did reach the page");
  const encoder = new TextEncoder();
  const files = filesUnder(data);
  assert(files.length > 0);
  for (const needle of [SECRET, SECRET.slice(2), PROMPT]) {
    const bytes = encoder.encode(needle);
    assert(!files.some((file) => holds(file, bytes)), `${needle} in a file`);
    assert(!captured.some((text) => text.includes(needle)), `${needle} output`);
  }
});

Deno.test("a field a secret was entered in is never shown in a snapshot, even revealed, nor a code field", async () => {
  const { chrome, state } = secretChrome({
    "Accessibility.getFullAXTree": () => ({
      nodes: [
        { nodeId: "1", role: { value: "RootWebArea" }, childIds: ["2", "3"] },
        {
          nodeId: "2",
          role: { value: "textbox" },
          name: { value: "Password" },
          value: { value: "hunter2" },
          backendDOMNodeId: 21,
        },
        {
          nodeId: "3",
          role: { value: "textbox" },
          name: { value: "Code" },
          value: { value: "424242" },
          backendDOMNodeId: 22,
        },
      ],
    }),
    // The page revealed the password as text; the code field is text too.
    "DOM.describeNode": (params) =>
      params.nodeId === 9
        ? {
          node: {
            nodeName: "INPUT",
            attributes: ["type", "password"],
            backendNodeId: 21,
          },
        }
        : {
          node: {
            nodeName: "INPUT",
            attributes: params.backendNodeId === 22
              ? ["type", "text", "autocomplete", "one-time-code"]
              : ["type", "text"],
          },
        },
  });
  state.focus = ["type", "password"];
  const browser = browserOn(chrome);
  const tools = toolsFor(browser, "one");
  assert(!(await tools.get("browser_snapshot")!.run({})).isError);
  const view = viewOf(browser);
  await view.viewer.takeOver();
  view.viewer.secretMode(true);
  await until(() => view.hold?.secret !== null);
  await until(() => view.hold?.focus === "password");
  // The view goes and comes back: its secret mode does not come with it.
  const secret = await view.viewer.takeOver();
  view.viewer.close();
  const back = viewOf(browser);
  assert(await back.viewer.resume(secret));
  assertEquals(back.hold?.secret, null);
  assert(back.hold?.secretEnded?.includes("went away"));
  await back.viewer.handBack({ clean: true });
  const read = await tools.get("browser_snapshot")!.run({});
  assert(!read.isError, read.text);
  assert(!read.text.includes("hunter2"), read.text);
  assert(!read.text.includes("424242"), read.text);
  await browser.close();
});

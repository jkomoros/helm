import { assert, assertEquals, assertRejects } from "@std/assert";
import {
  Browser,
  BrowserBusy,
  BrowserTakenOver,
} from "../src/browser/browser.ts";
import { Cdp, chromeArgs, type Launched } from "../src/browser/cdp.ts";
import {
  type AxNode,
  outline,
  OUTLINE_MAX,
  Page,
} from "../src/browser/page.ts";
import {
  dragInput,
  inputCommand,
  keyInputs,
  parseBrowserInput,
  parseViewControl,
  tapInputs,
  type ViewState,
} from "../src/browser/view.ts";
import { exactOrigin } from "../src/web/auth.ts";
import { DatabaseSync } from "node:sqlite";
import { siteAllows, sitesOf } from "../src/browser/sites.ts";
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

/** A Chrome that answers what a test tells it to, and records what it is sent. */
function fakeChrome(answers: Record<string, (params: Json) => Json> = {}) {
  const sent: { method: string; params: Json }[] = [];
  let launches = 0;
  let exit = () => {};
  let current: Cdp | null = null;
  const launch = (): Launched => {
    launches++;
    const cdp: Cdp = current = new Cdp((text) => {
      const { id, method, params } = JSON.parse(text);
      sent.push({ method, params });
      const base: Record<string, (params: Json) => Json> = {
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
          cdp.receive(JSON.stringify({ id, result: answer(params ?? {}) }));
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
    /** An event from the tab. */
    emit: (method: string, params: Json) =>
      current?.receive(
        JSON.stringify({ method, params, sessionId: "tab-session" }),
      ),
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
    assertEquals(json()[0], { type: "state", hold: null });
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

Deno.test("a window a page opens while a session holds the browser is closed", async () => {
  const chrome = fakeChrome();
  const browser = browserOn(chrome);
  try {
    const tools = toolsFor(browser, "one");
    await tools.get("browser_snapshot")!.run({});
    chrome.emit("Target.targetCreated", {
      targetInfo: { targetId: "popup", type: "page", openerId: "tab" },
    });
    await until(() => chrome.methods().includes("Target.closeTarget"));
    const told = await tools.get("browser_snapshot")!.run({});
    assert(told.text.includes("opened a new window"));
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

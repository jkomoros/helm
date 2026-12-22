// A panel opened from a path is live, and browsable among the files under
// its root with no turn of the agent's (docs/agent-panels.md, step 11).
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { join } from "node:path";
import {
  currentPage,
  navStack,
  pageStateKey,
  panelFrameSrc,
  resolvePanelPage,
} from "../src/client/panel-nav.ts";
import { AgentHost } from "../src/host/host.ts";
import { Store } from "../src/host/store.ts";
import {
  type OpenPanel,
  PANEL_DATA_MAX,
  PANEL_HTML_MAX,
} from "../src/host/types.ts";
import { PageAssets } from "../src/web/assets.ts";
import { parsePanelPath } from "../src/web/panel-page.ts";
import { serve } from "../src/web/server.ts";
import { FakeDriver } from "./fake-driver.ts";

/**
 * A session working in `base/app`, whose panel's files are in `base/app/site`,
 * beside `base/outside`. `again()` is helm restarted on the same store.
 */
async function rig() {
  const base = await Deno.realPath(
    await Deno.makeTempDir({ prefix: "helm-panel-live-" }),
  );
  const cwd = join(base, "app");
  const site = join(cwd, "site");
  const outside = join(base, "outside");
  await Deno.mkdir(join(site, "docs"), { recursive: true });
  await Deno.mkdir(outside);
  const store = new Store(":memory:");
  const up = async () => {
    const driver = new FakeDriver();
    const host = new AgentHost({
      store,
      drivers: [driver],
      config: {
        profiles: ["~/.claude"],
        defaultProfile: "~/.claude",
        defaultMode: "auto",
        defaultSandbox: true,
        idleReleaseMinutes: 0,
      },
      resolveRepo: (dir) => ({ repoRoot: dir, externalGitDir: null }),
    });
    await host.start();
    const server = serve({
      host,
      port: 0,
      allowedLogins: ["alice@example.com"],
      localKey: "c".repeat(64),
      assets: new PageAssets({ script: "", styles: "" }, "test-1"),
    });
    return { host, driver, server };
  };
  let r = await up();
  const receipt = await r.host.execute({
    id: "start",
    kind: "start",
    trustDirectory: true,
    issuedBy: "local",
    cwd,
    prompt: "hello",
  });
  assertEquals(receipt.status, "succeeded", JSON.stringify(receipt));
  const id = receipt.sessionId!;
  const down = async () => {
    await r.server.stop();
    await r.host.stop();
  };
  return {
    id,
    cwd,
    site,
    outside,
    get host() {
      return r.host;
    },
    get driver() {
      return r.driver;
    },
    tool: (name: string, args: Record<string, unknown>) =>
      r.driver.tool(id, name, args),
    /** The page as helm's own page is served it, or as another site is. */
    get: (path: string, site = "same-origin") =>
      fetch(`http://127.0.0.1:${r.server.port}${path}`, {
        headers: { "sec-fetch-site": site },
      }),
    panel: () => r.host.openPanels()[0],
    async again() {
      await down();
      r = await up();
    },
    async done() {
      await down();
      await Deno.remove(base, { recursive: true });
    },
  };
}

const openedId = (text: string) => /id (\S+?)[,.]/.exec(text)![1];
/**
 * Waits until `check` holds: what an agent's call starts lands a step or more
 * later, and later still on a busy machine, so wait for it, not for a time.
 */
async function until(check: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 8_000;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

Deno.test("a panel opened from a path is read again each time its page is served, with no call of the agent's", async () => {
  const r = await rig();
  const page = join(r.site, "home.html");
  await Deno.writeTextFile(page, "<p>v1</p>");
  const opened = await r.tool("open_panel", {
    title: "Home",
    html_path: "site/home.html",
  });
  assertEquals(opened.isError, false, opened.text);
  assertStringIncludes(opened.text, "reads the file again");
  const id = openedId(opened.text);
  assertEquals(r.panel().live, { entry: "home.html" });
  assertEquals(await r.host.panelPage(id), "<p>v1</p>");
  const events = r.host.eventsAfter(r.id, 0).length;
  const before = r.panel();

  // A tool writes the file again: the next load shows it.
  await Deno.writeTextFile(page, "<p>v2</p>");
  assertEquals(await r.host.panelPage(id), "<p>v2</p>");
  // What was read is kept, in case the next read fails. The frame is not
  // told to load again, and nothing is written to the log.
  assertEquals(r.host.panelHtml(id), "<p>v2</p>");
  assertEquals(r.panel().revision, before.revision);
  assertEquals(r.host.eventsAfter(r.id, 0).length, events);

  // helm's page is served it, by the panel's address or by the page's.
  for (const path of [`/panel/${id}?r=1`, `/panel/${id}/1/home.html`]) {
    const response = await r.get(path);
    assertEquals(response.status, 200);
    assertStringIncludes(await response.text(), "<p>v2</p>");
  }

  // Given inline, the page is what was given, and the file is let be.
  const inline = await r.tool("update_panel", { panel: id, html: "<p>in</p>" });
  assertEquals(inline.isError, false, inline.text);
  await Deno.writeTextFile(page, "<p>v4</p>");
  assertEquals(r.panel().live, undefined);
  assertEquals(await r.host.panelPage(id), "<p>in</p>");
  assertEquals(await r.host.panelPage(id, "home.html"), undefined);
  // And by a path again, live again.
  await r.tool("update_panel", { panel: id, html_path: page });
  await Deno.writeTextFile(page, "<p>v5</p>");
  assertEquals(await r.host.panelPage(id), "<p>v5</p>");
  // After a restart it is still read from the file.
  await r.again();
  await Deno.writeTextFile(page, "<p>v6</p>");
  assertEquals(r.panel().live, { entry: "home.html" });
  assertEquals(await r.host.panelPage(id), "<p>v6</p>");

  await r.done();
});

Deno.test("a file that is gone or fails a rule leaves the page as last read, and says it is stale and why", async () => {
  const r = await rig();
  const page = join(r.site, "home.html");
  await Deno.writeTextFile(page, "<p>good</p>");
  await Deno.writeTextFile(join(r.outside, "secret.html"), "<p>secret</p>");
  const id = openedId(
    (await r.tool("open_panel", { title: "Home", html_path: page })).text,
  );
  const stale = async (why: string) => {
    assertEquals(await r.host.panelPage(id), "<p>good</p>", why);
    assertStringIncludes(r.panel().live!.stale!, why);
    assertStringIncludes(r.panel().live!.stale!, page);
  };
  await Deno.remove(page);
  await stale("no such file");
  // The record says so across a restart, before anything is served.
  await r.again();
  assertStringIncludes(r.panel().live!.stale!, "no such file");
  await Deno.writeTextFile(page, "x".repeat(PANEL_HTML_MAX + 1));
  await stale(`larger than ${PANEL_HTML_MAX / 1024} KB`);
  await Deno.writeFile(page, new Uint8Array([0x3c, 0xff, 0xfe]));
  await stale("not UTF-8 text");
  await Deno.writeTextFile(page, "  \n");
  await stale("the file is empty");
  await Deno.remove(page);
  await Deno.mkdir(page);
  await stale("not a regular file");
  await Deno.remove(page);
  await Deno.symlink(join(r.outside, "secret.html"), page);
  await stale("a link in the path leads outside");
  // Good again: current again, and nothing said.
  await Deno.remove(page);
  await Deno.writeTextFile(page, "<p>back</p>");
  assertEquals(await r.host.panelPage(id), "<p>back</p>");
  assertEquals(r.panel().live, { entry: "home.html" });
  await r.done();
});

Deno.test("data given by a path is read again as the page is served, and pushed when it changed", async () => {
  const r = await rig();
  const data = join(r.site, "data.json");
  await Deno.writeTextFile(join(r.site, "home.html"), "<p>home</p>");
  await Deno.writeTextFile(join(r.site, "docs/a.html"), "<p>a</p>");
  await Deno.writeTextFile(data, '{"n":1}');
  const id = openedId(
    (await r.tool("open_panel", { title: "T", html_path: "site/home.html" }))
      .text,
  );
  const pushed = await r.tool("update_panel", { panel: id, data_path: data });
  assertEquals(pushed.isError, false, pushed.text);
  assertEquals(r.panel().data, '{"n":1}');
  const seq = r.panel().dataSeq;
  // Served with nothing changed: nothing pushed.
  await r.host.panelPage(id);
  assertEquals(r.panel().dataSeq, seq);
  await Deno.writeTextFile(data, '{"n":2}');
  await r.host.panelPage(id);
  assertEquals(r.panel().data, '{"n":2}');
  assertEquals(r.panel().dataSeq, seq + 1);
  // Another page of the panel is given the newest data too.
  await Deno.writeTextFile(data, '{"n":3}');
  assertEquals(await r.host.panelPage(id, "docs/a.html"), "<p>a</p>");
  assertEquals(r.panel().data, '{"n":3}');
  // Data that fails a rule leaves what was read, and says why.
  for (
    const [text, why] of [
      ["{n: 4", "the file is not JSON"],
      [
        JSON.stringify("x".repeat(PANEL_DATA_MAX)),
        `larger than ${PANEL_DATA_MAX / 1024} KB`,
      ],
    ]
  ) {
    await Deno.writeTextFile(data, text);
    assertEquals(await r.host.panelPage(id), "<p>home</p>");
    assertEquals(r.panel().data, '{"n":3}');
    assertStringIncludes(r.panel().live!.stale!, why);
  }
  // Data given inline is what was given: the file is let be.
  await r.tool("update_panel", { panel: id, data: '{"n":9}' });
  assertEquals(r.panel().live, { entry: "home.html" });
  await Deno.writeTextFile(data, '{"n":10}');
  await r.host.panelPage(id);
  assertEquals(r.panel().data, '{"n":9}');
  // A page given inline with data from a file: the data alone is live.
  await r.tool("update_panel", {
    panel: id,
    html: "<p>in</p>",
    data_path: data,
  });
  assertEquals(r.panel().live, {});
  await Deno.writeTextFile(data, '{"n":11}');
  assertEquals(await r.host.panelPage(id), "<p>in</p>");
  assertEquals(r.panel().data, '{"n":11}');
  await r.done();
});

Deno.test("another page is served only from under the panel's root, inside the session's directories", async () => {
  const r = await rig();
  const write = (path: string, text: string) =>
    Deno.writeTextFile(join(r.cwd, path), text);
  await write("site/home.html", "<p>home</p>");
  await write("site/docs/part 2.html", "<p>two</p>");
  await write("site/docs/deep.html", "<p>deep</p>");
  await write("site/notes.txt", "notes");
  await write("site/big.html", "x".repeat(PANEL_HTML_MAX + 1));
  await write("site/blank.html", " ");
  await Deno.writeFile(
    join(r.site, "binary.html"),
    new Uint8Array([0x3c, 0xff]),
  );
  // In the session's directory, and not under the root.
  await write("beside.html", "<p>beside</p>");
  await write("site-2.html", "<p>beside</p>");
  await Deno.writeTextFile(join(r.outside, "secret.html"), "<p>secret</p>");
  await Deno.symlink(join(r.cwd, "beside.html"), join(r.site, "up.html"));
  await Deno.symlink(join(r.outside, "secret.html"), join(r.site, "out.html"));
  await Deno.symlink(r.outside, join(r.site, "linked"));
  await Deno.symlink(join(r.site, "docs/deep.html"), join(r.site, "in.html"));
  const id = openedId(
    (await r.tool("open_panel", { title: "T", html_path: "site/home.html" }))
      .text,
  );
  const page = (path: string) => r.host.panelPage(id, path);
  assertEquals(await page("home.html"), "<p>home</p>");
  assertEquals(await page("docs/part 2.html"), "<p>two</p>");
  assertEquals(await page("docs/../docs/deep.html"), "<p>deep</p>");
  // A link that stays under the root is followed.
  assertEquals(await page("in.html"), "<p>deep</p>");
  for (
    const path of [
      // Out of the root: by `..`, by a whole path, by a link.
      "../beside.html",
      "../site-2.html",
      "docs/../../beside.html",
      join(r.cwd, "beside.html"),
      join(r.site, "docs/deep.html"),
      "up.html",
      // Out of the session's directories.
      "../../outside/secret.html",
      "out.html",
      "linked/secret.html",
      // Under the root, and not a page.
      "notes.txt",
      "docs",
      "docs/",
      "",
      "missing.html",
      "big.html",
      "blank.html",
      "binary.html",
      "docs\\deep.html",
      "docs/deep.html\0",
    ]
  ) assertEquals(await page(path), undefined, path);

  // By its address: the same page as any panel's, with the same policy;
  // anything else is one answer.
  const entry = await r.get(`/panel/${id}?r=1`);
  const policy = entry.headers.get("content-security-policy")!;
  await entry.body?.cancel();
  const two = await r.get(`/panel/${id}/1/docs/part%202.html?v=3`);
  assertEquals(two.status, 200);
  assertEquals(two.headers.get("content-security-policy"), policy);
  assertStringIncludes(policy, "sandbox allow-scripts;");
  assert(!policy.includes("allow-top-navigation"));
  assertEquals(two.headers.get("cache-control"), "no-store");
  const text = await two.text();
  assertStringIncludes(text, "<p>two</p>");
  // The bridge and the parts first, and its own right to the media.
  assert(text.indexOf("helm.go needs a path") < text.indexOf("<p>two</p>"));
  assertStringIncludes(text, `/panel-media/${id}/`);
  for (
    const path of [
      `/panel/${id}/1/..%2Fbeside.html`,
      `/panel/${id}/1/%2E%2E/beside.html`,
      `/panel/${id}/1/docs%2Fdeep.html`,
      `/panel/${id}/1/up.html`,
      `/panel/${id}/1/out.html`,
      `/panel/${id}/1/notes.txt`,
      `/panel/${id}/1/docs/`,
      `/panel/${id}/1/missing.html`,
      `/panel/${id}/1`,
      `/panel/${id}/`,
    ]
  ) {
    const response = await r.get(path);
    assertEquals(response.status, 404, path);
    assertEquals(await response.text(), "Not found", path);
  }
  // Only helm's own page is served a page: a frame cannot go there itself.
  const framed = await r.get(`/panel/${id}/1/docs/deep.html`, "cross-site");
  assertEquals(framed.status, 403);
  await framed.body?.cancel();

  // A panel given inline, or one that waits, has one page.
  const inline = openedId(
    (await r.tool("open_panel", { title: "I", html: "<p>i</p>" })).text,
  );
  assertEquals(await r.host.panelPage(inline), "<p>i</p>");
  assertEquals(await r.host.panelPage(inline, "home.html"), undefined);
  const held = r.tool("show_panel", {
    title: "W",
    html_path: "site/home.html",
  });
  // It reads its page before it holds, so it is held a step or more later.
  await until(() => r.host.pendingHeldActs().length > 0, "the held panel");
  const [act] = r.host.pendingHeldActs();
  assertEquals(await r.host.panelPage(act.id), "<p>home</p>");
  assertEquals(await r.host.panelPage(act.id, "docs/deep.html"), undefined);
  // What waits is what was shown: read once.
  await write("site/home.html", "<p>later</p>");
  assertEquals(await r.host.panelPage(act.id), "<p>home</p>");
  await r.done();
  await held;
});

Deno.test("a send from a live panel says which page it came from", async () => {
  const r = await rig();
  await Deno.writeTextFile(join(r.site, "home.html"), "<p>home</p>");
  const id = openedId(
    (await r.tool("open_panel", { title: "Site", html_path: "site/home.html" }))
      .text,
  );
  const prompts = () =>
    r.driver.calls.flatMap((call) =>
      call.method === "prompt" && call.id === r.id ? [call.input.text] : []
    );
  const send = async (page?: string) => {
    const seen = prompts().length;
    const sent = await r.host.execute({
      id: crypto.randomUUID(),
      kind: "panel-send",
      issuedBy: "local",
      sessionId: r.id,
      panelId: id,
      data: '{"ok":true}',
      ...(page ? { page } : {}),
    });
    assertEquals(sent.status, "succeeded", JSON.stringify(sent));
    await until(() => prompts().length > seen, "the send's prompt");
    return prompts()[seen];
  };
  assertStringIncludes(
    await send("docs/part-2.html?v=3"),
    `panel "Site" (${id}), from its page "docs/part-2.html?v=3". This was ` +
      "reported by the panel's own script",
  );
  assertEquals(r.panel().sends.at(-1)!.page, "docs/part-2.html?v=3");
  // The entry page, or none named, is the panel itself.
  for (const page of ["home.html", undefined]) {
    assertStringIncludes(await send(page), `panel "Site" (${id}). This was`);
    assertEquals(r.panel().sends.at(-1)!.page, undefined);
  }
  await r.done();
});

Deno.test("helm's page resolves where a panel's page asks to go, and refuses a way out", () => {
  const go = (current: string, to: string) =>
    resolvePanelPage(current, to, "home.html");
  assertEquals(go("home.html", "docs/part-2.html"), "docs/part-2.html");
  assertEquals(
    go("home.html", "./docs/part-2.html?v=3#totals"),
    "docs/part-2.html?v=3#totals",
  );
  assertEquals(go("docs/a.html", "b.html"), "docs/b.html");
  assertEquals(go("docs/a.html?v=1", "../home.html"), "home.html");
  assertEquals(go("docs/a.html", "/docs/deep/c.html"), "docs/deep/c.html");
  assertEquals(go("docs/a.html", "part%202.html"), "docs/part 2.html");
  // A query or a fragment alone stays on the page.
  assertEquals(go("docs/a.html?v=1", "?v=2"), "docs/a.html?v=2");
  assertEquals(go("docs/a.html?v=1", "#top"), "docs/a.html?v=1#top");
  // Out of the root, another site, or not a page.
  for (
    const to of [
      "../x.html",
      "../../x.html",
      "docs/../../x.html",
      "/../x.html",
      "https://example.com/x.html",
      "//example.com/x.html",
      "javascript:alert(1)",
      "data:text/html,x",
      "notes.txt",
      "docs/",
      "..%2Fx.html",
      "%2E%2E/x.html",
      "a\\b.html",
      "a\nb.html",
      "%zz.html",
      "x".repeat(3000) + ".html",
    ]
  ) assertEquals(go("home.html", to), undefined, to);
  assertEquals(go("docs/a.html", "%2E%2E/%2E%2E/x.html"), undefined);
  // The entry page may be gone back to whatever it is called.
  assertEquals(resolvePanelPage("a.html", "index", "index"), "index");
});

Deno.test("where the user has gone in a panel is kept, and each page has its own address and state", () => {
  const panel = (live?: OpenPanel["live"]): OpenPanel => ({
    id: "p 1",
    sessionId: "s",
    title: "T",
    revision: 4,
    dataSeq: 0,
    sends: [],
    createdAt: "",
    updatedAt: "",
    ...(live ? { live } : {}),
  });
  const live = panel({ entry: "home.html" });
  // What the tab kept, whatever it holds.
  assertEquals(navStack('["a.html","b.html?v=1"]'), ["a.html", "b.html?v=1"]);
  for (const kept of [undefined, true, "", "{", '{"a":1}', "[1]"]) {
    assertEquals(navStack(kept), []);
  }
  assertEquals(currentPage(live, []), "home.html");
  assertEquals(currentPage(live, ["a.html", "b.html"]), "b.html");
  // A panel given inline, or whose data alone is read from a file, has no
  // pages: its address is as it was.
  assertEquals(currentPage(panel(), ["a.html"]), undefined);
  assertEquals(currentPage(panel({}), ["a.html"]), undefined);
  assertEquals(panelFrameSrc(panel()), "/panel/p%201?r=4");
  assertEquals(panelFrameSrc(live, "home.html"), "/panel/p%201/4/home.html");
  assertEquals(
    panelFrameSrc(live, "docs/part 2.html?v=3#totals"),
    "/panel/p%201/4/docs/part%202.html?v=3#totals",
  );
  // What the address names is what was asked for.
  assertEquals(parsePanelPath("/panel/p%201"), { id: "p 1" });
  assertEquals(parsePanelPath("/panel/p%201/4/docs/part%202.html"), {
    id: "p 1",
    page: "docs/part 2.html",
  });
  for (
    const path of [
      "/panel/",
      "/panel/p/4",
      "/panel/p/4/",
      "/panel/p/4/../x.html",
      "/panel/p/4/%2E%2E/x.html",
      "/panel/p/4/a%2Fb.html",
      "/panel/p/4/a//b.html",
      "/panel/p/4/a%5Cb.html",
      "/panel/p/4/%zz.html",
      "/other/p",
    ]
  ) assertEquals(parsePanelPath(path), undefined, path);
  // The entry page's state is the panel's, as before; any other page, and
  // any other query, has its own. A fragment is the same page.
  assertEquals(pageStateKey(panel(), undefined), "");
  assertEquals(pageStateKey(live, "home.html"), "");
  assertEquals(pageStateKey(live, "home.html#top"), "");
  assertEquals(pageStateKey(live, "home.html?v=2"), "home.html?v=2");
  assertEquals(pageStateKey(live, "docs/a.html?v=3#x"), "docs/a.html?v=3");
});

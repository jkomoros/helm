// An open live panel's page refreshes itself when its file changes
// (docs/agent-panels.md, step 12).
import { assert, assertEquals, assertNotEquals } from "@std/assert";
import { join } from "node:path";
import { panelFrameSrc } from "../src/client/panel-nav.ts";
import type { ShownOffer } from "../src/client/panel-offer.ts";
import {
  readTag,
  type RefreshFacts,
  refreshKey,
  refreshPlan,
} from "../src/client/panel-refresh.ts";
import { AgentHost } from "../src/host/host.ts";
import { Store } from "../src/host/store.ts";
import type { OpenPanel } from "../src/host/types.ts";
import { PageAssets } from "../src/web/assets.ts";
import { pageTag, panelPage } from "../src/web/panel-page.ts";
import type { ServerMessage } from "../src/web/protocol.ts";
import { serve } from "../src/web/server.ts";
import { FakeDriver } from "./fake-driver.ts";

const facts = (change: Partial<RefreshFacts> = {}): RefreshFacts => ({
  loaded: "old",
  current: "new",
  busy: false,
  offer: null,
  words: "",
  reloadedFor: undefined,
  ...change,
});
const offer = (change: Partial<ShownOffer["offer"]> = {}, sent = false) => ({
  offer: { data: '{"take":"a"}', ...change },
  at: 1,
  ...(sent ? { sent } : {}),
});

Deno.test("a page whose file changed is loaded again, unless the user is in the middle of something in it", () => {
  // Nothing to do while the frame shows what would be served, or while
  // either side cannot be told.
  assertEquals(refreshPlan(facts({ current: "old" })), "current");
  assertEquals(refreshPlan(facts({ loaded: undefined })), "current");
  assertEquals(refreshPlan(facts({ current: undefined })), "current");
  // Changed, and nothing of the user's at stake: loaded again at once.
  assertEquals(refreshPlan(facts()), "reload");
  // The page says they are typing, playing, or busy by its own word.
  assertEquals(refreshPlan(facts({ busy: true })), "ask");
  // An answer ready to send and not sent, or words in helm's box.
  assertEquals(refreshPlan(facts({ offer: offer() })), "ask");
  assertEquals(refreshPlan(facts({ words: " why " })), "ask");
  // An answer already sent, one that is not ready, and an untouched page's
  // "nothing filled in" hold nothing back.
  assertEquals(refreshPlan(facts({ offer: offer({}, true) })), "reload");
  assertEquals(
    refreshPlan(facts({ offer: offer({ missing: "Nothing filled in yet" }) })),
    "reload",
  );
  assertEquals(
    refreshPlan(facts({ offer: { offer: { missing: "x" }, at: 1 } })),
    "reload",
  );
  assertEquals(refreshPlan(facts({ words: "  " })), "reload");
  // A page that still names an older text after helm reloaded it for this
  // one is not loaded again and again: the user is offered Reload.
  assertEquals(refreshPlan(facts({ reloadedFor: "new" })), "ask");
  assertEquals(refreshPlan(facts({ reloadedFor: "older" })), "reload");
});

Deno.test("a tag is the server's short word, and a page of a panel has its own", () => {
  assertEquals(readTag("aB3_-x"), "aB3_-x");
  for (const not of [undefined, null, 3, "", "a b", "<x>", "a".repeat(65)]) {
    assertEquals(readTag(not), undefined);
  }
  assertNotEquals(refreshKey("p", undefined), refreshKey("p", "a.html"));
  assertNotEquals(refreshKey("p", "a.html"), refreshKey("q", "a.html"));
  // The same text has the same tag, any other text another.
  assertEquals(pageTag("<p>v1</p>"), pageTag("<p>v1</p>"));
  assertNotEquals(pageTag("<p>v1</p>"), pageTag("<p>v2</p>"));
  assertEquals(readTag(pageTag("<p>v1</p>")), pageTag("<p>v1</p>"));
});

Deno.test("the page says which text it is as it loads, and when the user is busy in it", () => {
  const tag = pageTag("<p>v1</p>");
  const page = panelPage("<p>v1</p>", undefined, undefined, tag);
  assert(page.includes(`post({ helm: "ready", tag: "${tag}" })`));
  // No tag, or one that is not a plain word, is none: nothing of it is
  // written into the script.
  for (const none of [undefined, 'x";alert(1);"', "</script>"]) {
    assert(
      panelPage("<p>v1</p>", undefined, undefined, none).includes(
        'post({ helm: "ready", tag: null })',
      ),
    );
  }
  assert(page.includes('post({ helm: "busy", busy })'));
  assert(page.includes("busy(on)"));
});

Deno.test("loading a frame again is a new address, also for a page with a fragment", () => {
  const panel = (live?: OpenPanel["live"]): OpenPanel => ({
    id: "p1",
    sessionId: "s",
    title: "Site",
    revision: 4,
    dataSeq: 0,
    sends: [],
    createdAt: "",
    updatedAt: "",
    ...(live ? { live } : {}),
  });
  const live = panel({ entry: "home.html" });
  assertEquals(panelFrameSrc(panel(), undefined, 0), "/panel/p1?r=4");
  assertEquals(panelFrameSrc(panel(), undefined, 2), "/panel/p1?r=4.2");
  assertEquals(panelFrameSrc(live, "home.html", 0), "/panel/p1/4/home.html");
  assertEquals(
    panelFrameSrc(live, "docs/two.html?v=3#totals", 1),
    "/panel/p1/4.1/docs/two.html?v=3#totals",
  );
});

/** A session whose panel's files are in `base/app/site`, and a page's socket. */
async function rig() {
  const base = await Deno.realPath(
    await Deno.makeTempDir({ prefix: "helm-panel-refresh-" }),
  );
  const cwd = join(base, "app");
  const site = join(cwd, "site");
  await Deno.mkdir(join(site, "docs"), { recursive: true });
  await Deno.writeTextFile(join(base, "secret.html"), "<p>secret</p>");
  const store = new Store(":memory:");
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
  const receipt = await host.execute({
    id: "start",
    kind: "start",
    trustDirectory: true,
    issuedBy: "local",
    cwd,
    prompt: "hello",
  });
  const id = receipt.sessionId!;
  const at = `127.0.0.1:${server.port}`;
  // Deno's WebSocket takes request headers; the DOM types do not know it.
  const socket = new WebSocket(
    `ws://${at}/ws`,
    {
      headers: {
        origin: `http://${at}`,
        "tailscale-user-login": "alice@example.com",
      },
    } as unknown as string[],
  );
  const messages: ServerMessage[] = [];
  let wake = () => {};
  socket.onmessage = (event) => {
    messages.push(JSON.parse(event.data));
    wake();
  };
  await new Promise<void>((resolve, reject) => {
    socket.onopen = () => resolve();
    socket.onerror = () => reject(new Error("socket refused"));
  });
  let read = 0;
  async function next<T extends ServerMessage["type"]>(type: T) {
    while (true) {
      while (read < messages.length) {
        const message = messages[read++];
        if (message.type === type) {
          return message as Extract<ServerMessage, { type: T }>;
        }
      }
      await new Promise<void>((resolve) => (wake = resolve));
    }
  }
  return {
    site,
    host,
    tool: (name: string, args: Record<string, unknown>) =>
      driver.tool(id, name, args),
    /** Asks as a page showing the panel does, and gives the answer. */
    async check(panelId: string, page?: string) {
      socket.send(JSON.stringify({
        type: "panel-check",
        panelId,
        ...(page !== undefined ? { page } : {}),
      }));
      return await next("panel-tag");
    },
    next,
    async done() {
      const closed = new Promise((resolve) => (socket.onclose = resolve));
      socket.close();
      await closed;
      await server.stop();
      await host.stop();
      await Deno.remove(base, { recursive: true });
    },
  };
}

const openedId = (text: string) => /id (\S+?)[,.]/.exec(text)![1];

Deno.test("a page showing a live panel is told what its file holds now, and data that changed is pushed", async () => {
  const r = await rig();
  const write = (path: string, text: string) =>
    Deno.writeTextFile(join(r.site, path), text);
  await write("home.html", "<p>v1</p>");
  await write("docs/two.html", "<p>two v1</p>");
  await write("data.json", '{"n":1}');
  const opened = await r.tool("open_panel", {
    title: "Home",
    html_path: "site/home.html",
  });
  assertEquals(opened.isError, false, opened.text);
  const id = openedId(opened.text);
  await r.tool("update_panel", { panel: id, data_path: "site/data.json" });
  const revision = r.host.openPanels()[0].revision;

  // The file as it was loaded: the tag of what the frame was served.
  assertEquals(await r.check(id), {
    type: "panel-tag",
    panelId: id,
    tag: pageTag("<p>v1</p>"),
  });
  // Written again: the answer is the new text's tag, with no call of the
  // agent's, no new revision, and what was read kept.
  await write("home.html", "<p>v2</p>");
  assertEquals((await r.check(id)).tag, pageTag("<p>v2</p>"));
  assertEquals((await r.check(id, "home.html")).tag, pageTag("<p>v2</p>"));
  assertEquals(r.host.openPanels()[0].revision, revision);
  assertEquals(r.host.panelHtml(id), "<p>v2</p>");

  // Another page under the root has a tag of its own.
  const two = await r.check(id, "docs/two.html");
  assertEquals(two, {
    type: "panel-tag",
    panelId: id,
    page: "docs/two.html",
    tag: pageTag("<p>two v1</p>"),
  });
  await write("docs/two.html", "<p>two v2</p>");
  assertEquals(
    (await r.check(id, "docs/two.html")).tag,
    pageTag("<p>two v2</p>"),
  );

  // The data's file written again: the check reads it, and it is pushed to
  // the running pages as update_panel would push it. The page is the same.
  const seq = r.host.openPanels()[0].dataSeq;
  await write("data.json", '{"n":2}');
  assertEquals((await r.check(id)).tag, pageTag("<p>v2</p>"));
  const pushed = r.host.openPanels()[0];
  assertEquals(pushed.data, '{"n":2}');
  assertEquals(pushed.dataSeq, seq + 1);
  // And from another page of the panel too.
  await write("data.json", '{"n":3}');
  await r.check(id, "docs/two.html");
  assertEquals(r.host.openPanels()[0].data, '{"n":3}');

  // A file that is gone: the entry page is served as last read, so its
  // tag stands, and the panel says it is not current.
  await Deno.remove(join(r.site, "home.html"));
  assertEquals((await r.check(id)).tag, pageTag("<p>v2</p>"));
  assert(r.host.openPanels()[0].live?.stale?.includes("no such file"));

  // What would not be served has no tag: a page that is not there, one
  // outside the root, and a panel that is not open.
  for (
    const [panel, page] of [
      [id, "docs/none.html"],
      [id, "../../secret.html"],
      [id, "data.json"],
      ["nope", undefined],
    ] as const
  ) {
    const answer = await r.check(panel, page);
    assertEquals(answer.tag, undefined, `${panel} ${page}`);
  }
  await r.done();
});

Deno.test("the kit's player shows a first frame on a phone, and says when it cannot play", async () => {
  const { PANEL_KIT } = await import("../src/web/panel-kit.ts");
  // Inline, a moment in (iOS draws no picture for a video not yet played),
  // and words in place of a black box for a file it cannot play.
  assert(PANEL_KIT.includes('node.setAttribute("playsinline", "")'));
  assert(PANEL_KIT.includes('(tag === "video" ? "#t=0.001" : "")'));
  assert(PANEL_KIT.includes("hk-media-error"));
  // The moment in is no time: an untouched player's value is zero.
  assert(PANEL_KIT.includes("t < 0.01 ? 0"));
  // A part changed by hand says the user is busy in the page.
  assert(PANEL_KIT.includes("kit.touched()"));
});

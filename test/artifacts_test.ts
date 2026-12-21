// A session's artifacts: what its agent showed the user to look at, derived
// from its messages and panels, and a closed panel viewed again read-only
// (docs/artifacts.md).
import { assert, assertEquals } from "@std/assert";
import {
  artifactKind,
  artifactPathsIn,
  artifactsFrom,
  excerpt,
  MENTIONS_MAX,
  parsePastPanelPath,
  pastPanelHref,
} from "../src/host/artifacts.ts";
import { AgentHost } from "../src/host/host.ts";
import { Store } from "../src/host/store.ts";
import { PageAssets } from "../src/web/assets.ts";
import { serve } from "../src/web/server.ts";
import { artifactView } from "../src/client/artifacts-view.ts";
import { claudeEvents, FakeDriver } from "./fake-driver.ts";

Deno.test("the paths a message names are found as the chat finds them, by kind", () => {
  const text = [
    "To compare them, open `/Users/alice/Code/app/models/gift/index.html`.",
    "![Top view](/Users/alice/Code/app/models/gift/renders/top.png)",
    "The part is /tmp/demo/part.STL, and the toolpath [here](/tmp/demo/part.gcode).",
    "Again: /tmp/demo/part.STL.",
    "Not these: ~/rel/page.html, https://example.com/x.png, a/b/c.svg,",
    "/Users/alice/.secret/key.png, /tmp/../etc/x.html, /tmp/x.html5",
  ].join("\n");
  assertEquals(artifactPathsIn(text), [
    { kind: "page", path: "/Users/alice/Code/app/models/gift/index.html" },
    {
      kind: "image",
      path: "/Users/alice/Code/app/models/gift/renders/top.png",
    },
    { kind: "model", path: "/tmp/demo/part.STL" },
    { kind: "model", path: "/tmp/demo/part.gcode" },
  ]);
  assertEquals(artifactKind("/a/b.htm"), "page");
  assertEquals(artifactKind("/a/b.svg"), "image");
  assertEquals(artifactKind("/a/b.3mf"), "model");
  assertEquals(artifactKind("/a/b.txt"), undefined);
});

Deno.test("an excerpt is a message's first line, plain and short", () => {
  assertEquals(
    excerpt("\n```\ncode\n```\n**Here are** the [finals](/x.html) for you."),
    "Here are the finals for you.",
  );
  assertEquals(
    excerpt("## Here are the `finals`\nmore"),
    "Here are the finals",
  );
  assertEquals(excerpt("x".repeat(200)).length, 100);
});

Deno.test("artifacts are one per path, each message a mention, and panels besides, newest first", () => {
  const list = artifactsFrom(
    [
      {
        seq: 9,
        ts: "2026-12-20T10:09:00.000Z",
        text: "Again: `/tmp/d/a.html`",
      },
      { seq: 3, ts: "2026-12-20T10:03:00.000Z", text: "Open /tmp/d/a.html." },
      { seq: 5, ts: "2026-12-20T10:05:00.000Z", text: "![x](/tmp/d/x.png)" },
      { seq: 6, ts: "2026-12-20T10:06:00.000Z", text: "nothing here /etc/" },
    ],
    [
      {
        id: "p1",
        title: "Steer",
        status: "closed",
        createdAt: "2026-12-20T10:01:00.000Z",
        updatedAt: "2026-12-20T10:02:00.000Z",
        closedAt: "2026-12-20T10:07:00.000Z",
        home: false,
        seq: 7,
      },
      {
        id: "p2",
        title: "Home",
        status: "open",
        createdAt: "2026-12-20T10:00:00.000Z",
        updatedAt: "2026-12-20T10:04:00.000Z",
        home: true,
        seq: 4,
      },
    ],
  );
  assertEquals(list.map((each) => each.key), [
    "path:/tmp/d/a.html",
    "panel:p1",
    "path:/tmp/d/x.png",
    "panel:p2",
  ]);
  const [page, closed, image, home] = list;
  assertEquals(page.kind, "page");
  assertEquals(page.title, "a.html");
  assertEquals(page.mentions.map((each) => each.seq), [3, 9]);
  assertEquals(page.mentions[0].excerpt, "Open a.html.");
  assertEquals(image.kind, "image");
  assertEquals(closed.panelStatus, "closed");
  assertEquals(home.home, true);
  assertEquals(home.panelStatus, "open");
});

Deno.test("an artifact keeps only its newest mentions", () => {
  const messages = Array.from({ length: MENTIONS_MAX + 5 }, (_, at) => ({
    seq: at + 1,
    ts: `2026-12-20T10:${String(at).padStart(2, "0")}:00.000Z`,
    text: "/tmp/d/a.html",
  }));
  const [only] = artifactsFrom(messages, []);
  assertEquals(only.mentions.length, MENTIONS_MAX);
  assertEquals(only.mentions.at(-1)!.seq, MENTIONS_MAX + 5);
});

Deno.test("each artifact opens where it first opened; an open panel goes to its card", () => {
  const base = { at: "t", seq: 1, mentions: [] };
  assertEquals(
    artifactView("s1", {
      ...base,
      key: "path:/tmp/d/a b.html",
      kind: "page",
      title: "a b.html",
      path: "/tmp/d/a b.html",
    })?.href,
    "/local-files/s1/tmp/d/a%20b.html",
  );
  assertEquals(
    artifactView("s1", {
      ...base,
      key: "path:/tmp/x.png",
      kind: "image",
      title: "x.png",
      path: "/tmp/x.png",
    })?.href,
    "/local-images/s1?path=%2Ftmp%2Fx.png",
  );
  assertEquals(
    artifactView("s1", {
      ...base,
      key: "path:/tmp/p.stl",
      kind: "model",
      title: "p.stl",
      path: "/tmp/p.stl",
    })?.href,
    "/model-view/s1?path=%2Ftmp%2Fp.stl",
  );
  const panel = {
    ...base,
    key: "panel:p1",
    kind: "panel" as const,
    title: "Steer",
    panelId: "p1",
  };
  assertEquals(
    artifactView("s1", { ...panel, panelStatus: "closed" })?.href,
    "/panel-past/p1",
  );
  assertEquals(
    artifactView("s1", { ...panel, panelStatus: "open" }),
    undefined,
  );
  assertEquals(parsePastPanelPath(pastPanelHref("id-12")), "id-12");
  assertEquals(parsePastPanelPath("/panel-past/a/b"), undefined);
  assertEquals(parsePastPanelPath("/panel-past/a%2Fb"), undefined);
  assertEquals(parsePastPanelPath("/panel-past/"), undefined);
});

async function rig() {
  const driver = new FakeDriver();
  let next = 0;
  const host = new AgentHost({
    store: new Store(":memory:"),
    drivers: [driver],
    config: {
      profiles: ["~/.claude"],
      defaultProfile: "~/.claude",
      defaultMode: "auto",
      defaultSandbox: true,
      idleReleaseMinutes: 0,
    },
    newId: () => `id-${++next}`,
    resolveRepo: (dir) => ({ repoRoot: dir, externalGitDir: null }),
  });
  await host.start();
  const cwd = await Deno.makeTempDir({ prefix: "helm-artifacts-" });
  const receipt = await host.execute({
    id: "start",
    kind: "start",
    trustDirectory: true,
    issuedBy: "local",
    cwd,
    prompt: "hello",
  });
  const server = serve({
    host,
    port: 0,
    allowedLogins: ["alice@example.com"],
    localKey: "c".repeat(64),
    assets: new PageAssets({ script: "", styles: "" }, "test-1"),
  });
  return {
    host,
    driver,
    id: receipt.sessionId!,
    base: `http://127.0.0.1:${server.port}`,
    async stop() {
      await server.stop();
      await host.stop();
      await Deno.remove(cwd, { recursive: true });
    },
  };
}

Deno.test("the host lists a session's artifacts from its log and panels, and keeps closed panels viewable read-only", async () => {
  const r = await rig();
  r.driver.emit(
    r.id,
    claudeEvents.assistant("Here it is: `/tmp/demo/index.html`"),
  );
  const opened = await r.driver.tool(r.id, "open_panel", {
    title: "Dial",
    html: "<p>dial v1</p>",
  });
  const panelId = /id (\S+)\./.exec(opened.text)![1];
  let list = r.host.artifacts(r.id)!;
  assertEquals(list.artifacts.map((each) => each.key).sort(), [
    "panel:" + panelId,
    "path:/tmp/demo/index.html",
  ]);
  assertEquals(
    list.artifacts.find((each) => each.kind === "panel")!.panelStatus,
    "open",
  );
  // Open: not viewable read-only; its card is live on the page.
  assertEquals(await r.host.pastPanelHtml(panelId), undefined);
  const refusedOpen = await fetch(`${r.base}${pastPanelHref(panelId)}`, {
    headers: { "sec-fetch-site": "same-origin" },
  });
  await refusedOpen.body?.cancel();
  assertEquals(refusedOpen.status, 404);

  await r.driver.tool(r.id, "update_panel", {
    panel: panelId,
    html: "<p>dial v2</p>",
  });
  await r.driver.tool(r.id, "close_panel", { panel: panelId });
  list = r.host.artifacts(r.id)!;
  assertEquals(
    list.artifacts.find((each) => each.kind === "panel")!.panelStatus,
    "closed",
  );
  assertEquals(await r.host.pastPanelHtml(panelId), "<p>dial v2</p>");

  // Only helm's own page loads it, under a panel's policy, with no media.
  const page = await fetch(`${r.base}${pastPanelHref(panelId)}`, {
    headers: { "sec-fetch-site": "same-origin" },
  });
  const text = await page.text();
  assertEquals(page.status, 200, text);
  assert(text.includes("<p>dial v2</p>"));
  assert(text.includes("const media = null;"), "no capability to read media");
  const policy = page.headers.get("content-security-policy")!;
  assert(policy.startsWith("sandbox allow-scripts; default-src 'none'"));
  assert(!policy.includes("connect-src"));
  const elsewhere = await fetch(`${r.base}${pastPanelHref(panelId)}`, {
    headers: { "sec-fetch-site": "cross-site" },
  });
  await elsewhere.body?.cancel();
  assertEquals(elsewhere.status, 403);
  await r.stop();
});

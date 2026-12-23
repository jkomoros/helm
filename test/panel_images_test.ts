// A panel's images by path: helm checks those the page names as the agent
// gives it, takes a plain <img src> as media, and says why one will not load
// (docs/agent-panels.md, Step 6).

import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { join } from "node:path";
import { AgentHost } from "../src/host/host.ts";
import { isMediaPath, panelMediaRefs } from "../src/host/panel-refs.ts";
import { Store } from "../src/host/store.ts";
import { PageAssets } from "../src/web/assets.ts";
import { panelPage } from "../src/web/panel-page.ts";
import { serve } from "../src/web/server.ts";
import { FakeDriver } from "./fake-driver.ts";

const PNG = new Uint8Array([
  0x89,
  ..."PNG\r\n".split("").map((c) => c.charCodeAt(0)),
  0x1a,
  0x0a,
  ..."\0\0\0\rIHDR\0\0\0\x01".split("").map((c) => c.charCodeAt(0)),
]);

Deno.test("the media a page names is read without running it", () => {
  const html = `
<helm-choices name="front" options='[
 {"label":"A","media":"renders/a.png"},
 {"label":"B","image":"/abs/b.png","preview":"<img src=\\"c.png\\">"},
 {"label":"C"}]'></helm-choices>
<helm-rank name="order" items="[{&quot;id&quot;:&quot;x&quot;,&quot;image&quot;:&quot;x.png&quot;}]"></helm-rank>
<helm-media name="cut" src="cut.mp4"></helm-media>
<helm-live src="live/frame.jpg"></helm-live>
<img src="plain.png"><img src="data:image/png;base64,AAAA">
<img src="https://example.com/x.png"><video poster="poster.jpg"></video>
<img src="/panel-media/p/cap?path=a.png">
<!-- <img src="commented.png"> -->
<script>
  a.src = helm.media("scripted.png");
  b.innerHTML = '<img src="' + name + '">';
  c.src = helm.media(name);
  d.innerHTML = \`<img src="\${name}.png">\`;
</script>`;
  assertEquals(panelMediaRefs(html), [
    { path: "scripted.png", plain: false },
    { path: "renders/a.png", plain: false },
    { path: "/abs/b.png", plain: false },
    { path: "c.png", plain: true },
    { path: "x.png", plain: false },
    { path: "cut.mp4", plain: false },
    { path: "plain.png", plain: true },
    { path: "poster.jpg", plain: true },
  ]);
  for (const path of ["a.png", "/a/b c.png".replace(" ", ""), "../x.jpg"]) {
    assert(isMediaPath(path), path);
  }
  for (
    const path of [
      "",
      "data:x",
      "blob:x",
      "https://x/y.png",
      "//x/y.png",
      "#top",
      "/panel-media/p/c",
      "${x}.png",
      "a b.png",
    ]
  ) assert(!isMediaPath(path), path);
});

Deno.test("the page's bridge takes as a path what helm checks as one", () => {
  const page = panelPage("<p>x</p>");
  const source = /const isPath = ([\s\S]*?\.test\(text\));/.exec(page)![1];
  const isPath = new Function(`return ${source}`)() as (t: string) => boolean;
  for (
    const path of [
      "a.png",
      "/a/b.png",
      "../x.jpg",
      "",
      "data:x",
      "https://x/y.png",
      "//x/y.png",
      "#top",
      "/panel-media/p/c",
      "${x}.png",
      "a b.png",
      "a\\b.png",
      "' + p + '",
    ]
  ) assertEquals(isPath(path), isMediaPath(path), path);
});

async function rig() {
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
  const base = `http://127.0.0.1:${server.port}`;
  return {
    host,
    driver,
    base,
    async start(cwd: string) {
      return (await host.execute({
        id: crypto.randomUUID(),
        kind: "start",
        trustDirectory: true,
        issuedBy: "local",
        cwd,
        prompt: "hi",
      })).sessionId!;
    },
    /** What the panel's page is given to ask for its media with. */
    async media(panel: string, page?: string) {
      const response = await fetch(
        `${base}/panel/${panel}${page ? `/1/${page}` : ""}`,
        { headers: { "sec-fetch-site": "same-origin" } },
      );
      const text = await response.text();
      assertEquals(response.status, 200, text);
      return JSON.parse(/const media = (\{.*?\});/.exec(text)![1]) as {
        base: string;
        info: string;
        dir?: string;
      };
    },
    async stop() {
      await server.stop();
      await host.stop();
      store.close();
    },
  };
}

async function tempDir(): Promise<string> {
  return await Deno.realPath(
    await Deno.makeTempDir({ prefix: "helm-images-" }),
  );
}

Deno.test("a page whose images would not load is refused, saying where helm looked", async () => {
  // The session works in a folder of projects; its renders are in one of
  // them, where the agent's shell had gone.
  const dir = await tempDir();
  await Deno.mkdir(join(dir, "app/renders"), { recursive: true });
  await Deno.writeFile(join(dir, "app/renders/front.png"), PNG);
  await Deno.writeTextFile(join(dir, "app/renders/fake.png"), "<svg/>");
  const r = await rig();
  const id = await r.start(dir);
  const page = (path: string) =>
    `<helm-choices name="front" options='[{"label":"A","media":"${path}"}]'>` +
    `</helm-choices>`;

  for (const tool of ["show_panel", "open_panel"]) {
    const refused = await r.driver.tool(id, tool, {
      title: "Pick",
      html: page("renders/front.png"),
    });
    assert(refused.isError, refused.text);
    assertStringIncludes(
      refused.text,
      `not found: ${join(dir, "renders/front.png")}`,
    );
    assertStringIncludes(refused.text, `session's directory, ${dir}`);
  }
  assertEquals(r.host.pendingHeldActs(), []);
  assertEquals(r.host.openPanels(), []);

  const outside = await r.driver.tool(id, "open_panel", {
    title: "Pick",
    html: '<img src="/etc/hosts">' + page("app/renders/fake.png"),
  });
  assert(outside.isError);
  assertStringIncludes(outside.text, "2 files");
  assertStringIncludes(outside.text, "not allowed (outside");
  assertStringIncludes(outside.text, "not an image");

  // The same page, by a path that is there, is shown.
  for (
    const path of ["app/renders/front.png", join(dir, "app/renders/front.png")]
  ) {
    const opened = await r.driver.tool(id, "open_panel", {
      title: "Pick",
      html: page(path) + `<img src="${path}">`,
    });
    assertEquals(opened.isError, false, opened.text);
  }
  // A page replaced with one that would not load is refused, and stays.
  const panel = r.host.openPanels()[0].id;
  const update = await r.driver.tool(id, "update_panel", {
    panel,
    html: page("gone.png"),
  });
  assert(update.isError);
  assertStringIncludes(update.text, "not found");
  await r.stop();
  await Deno.remove(dir, { recursive: true });
});

Deno.test("a plain <img src> in a page that is a file is taken from its own directory", async () => {
  const dir = await tempDir();
  await Deno.mkdir(join(dir, "docs/shots"), { recursive: true });
  await Deno.writeFile(join(dir, "docs/shots/a.png"), PNG);
  await Deno.writeTextFile(
    join(dir, "docs/page.html"),
    '<img src="shots/a.png"><a href="more/sub.html">more</a>',
  );
  await Deno.mkdir(join(dir, "docs/more"));
  await Deno.writeTextFile(join(dir, "docs/more/sub.html"), "<p>sub</p>");
  const r = await rig();
  const id = await r.start(dir);
  const opened = await r.driver.tool(id, "open_panel", {
    title: "Docs",
    html_path: "docs/page.html",
  });
  assertEquals(opened.isError, false, opened.text);
  const panel = r.host.openPanels()[0].id;
  assertEquals((await r.media(panel)).dir, join(dir, "docs"));
  assertEquals(
    (await r.media(panel, "more/sub.html")).dir,
    join(dir, "docs/more"),
  );
  // A question given by a file is held as it was read, and still knows
  // where it was.
  const asked = r.driver.tool(id, "show_panel", {
    title: "Docs",
    html_path: "docs/page.html",
  });
  while (!r.host.pendingHeldActs().length) {
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
  const [act] = r.host.pendingHeldActs();
  assertEquals((await r.media(act.id)).dir, join(dir, "docs"));
  await r.host.execute({
    id: "a",
    kind: "answer-held-act",
    issuedBy: "local",
    sessionId: id,
    heldActId: act.id,
    digest: act.digest,
    decision: "deny",
  });
  await asked;
  // Given inline, the page has no directory of its own: the session's.
  const inline = await r.driver.tool(id, "open_panel", {
    title: "Inline",
    html: '<img src="docs/shots/a.png">',
  });
  assertEquals(inline.isError, false, inline.text);
  const other = r.host.openPanels().find((each) => each.id !== panel)!;
  assertEquals((await r.media(other.id)).dir, undefined);
  // The same file page with the path from the session's directory is
  // refused: the page's own directory is where it would be looked for.
  const wrong = await r.driver.tool(id, "update_panel", {
    panel,
    html: '<img src="docs/shots/a.png">',
  });
  assertEquals(wrong.isError, false, "inline html has no directory");
  await Deno.writeTextFile(
    join(dir, "docs/page.html"),
    '<img src="docs/shots/a.png">',
  );
  const fromFile = await r.driver.tool(id, "update_panel", {
    panel,
    html_path: "docs/page.html",
  });
  assert(fromFile.isError, fromFile.text);
  assertStringIncludes(
    fromFile.text,
    `not found: ${join(dir, "docs/docs/shots/a.png")}`,
  );
  await r.stop();
  await Deno.remove(dir, { recursive: true });
});

Deno.test("an image a page builds at run time says why it will not load, and the agent is told once", async () => {
  const dir = await tempDir();
  await Deno.writeFile(join(dir, "there.png"), PNG);
  const r = await rig();
  const id = await r.start(dir);
  const call = r.driver.tool(id, "show_panel", {
    title: "Pick",
    html: "<img id=p><script>p.src = helm.media(name)</script>",
  });
  while (!r.host.pendingHeldActs().length) {
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
  const [act] = r.host.pendingHeldActs();
  const { info } = await r.media(act.id);
  const ask = async (path: string, why = true) => {
    const response = await fetch(
      `${r.base}${info}?${why ? "why=1&" : ""}path=${encodeURIComponent(path)}`,
    );
    // Readable by the page's opaque origin, as an age is.
    if (why && response.status === 404) {
      assertEquals(response.headers.get("access-control-allow-origin"), "null");
    }
    return { status: response.status, text: await response.text() };
  };
  // Asked without why, every refusal is the same, as before.
  assertEquals(await ask("missing.png", false), {
    status: 404,
    text: "Not found",
  });
  const missing = await ask("missing.png");
  assertEquals(missing.status, 404);
  assertEquals(JSON.parse(missing.text), {
    missing: `not found: ${join(dir, "missing.png")}`,
  });
  const outside = await ask("/etc/hosts");
  assertStringIncludes(JSON.parse(outside.text).missing, "not allowed");
  // One that is there is its age and size, as ever.
  assertEquals((await ask("there.png")).status, 200);
  // Without the panel's capability, nothing is said.
  const wrong = await fetch(
    `${r.base}${info.replace(/\/[^/]+$/, "/0.bad")}?why=1&path=x.png`,
  );
  assertEquals(await wrong.text(), "Not found");

  await r.host.execute({
    id: "a",
    kind: "answer-held-act",
    issuedBy: "local",
    sessionId: id,
    heldActId: act.id,
    digest: act.digest,
    decision: "allow",
    panelData: '{"pick":1}',
  });
  const result = await call;
  assertStringIncludes(result.text, '{"pick":1}');
  assertStringIncludes(result.text, "showed these in words");
  assertStringIncludes(result.text, `- not found: ${join(dir, "missing.png")}`);
  assertStringIncludes(result.text, "- not allowed");
  await r.stop();
  await Deno.remove(dir, { recursive: true });
});

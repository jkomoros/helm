// A panel's page and data given as a file's path in place of inline text
// (docs/agent-panels.md, step 9).
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { join } from "node:path";
import { AgentHost } from "../src/host/host.ts";
import { Store } from "../src/host/store.ts";
import { PANEL_DATA_MAX, PANEL_HTML_MAX } from "../src/host/types.ts";
import { FakeDriver } from "./fake-driver.ts";

const PAGE = "<button onclick='helm.send({pick: 2})'>Two — ✓</button>";

/**
 * A session working in `base/worktree`, a linked worktree whose repository's
 * primary checkout is `base/repo`, beside `base/outside`.
 */
async function rig() {
  const base = await Deno.realPath(
    await Deno.makeTempDir({ prefix: "helm-panel-file-" }),
  );
  const repo = join(base, "repo");
  const cwd = join(base, "worktree");
  const outside = join(base, "outside");
  for (const dir of [repo, join(cwd, "out"), outside]) {
    await Deno.mkdir(dir, { recursive: true });
  }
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
    resolveRepo: (dir) =>
      dir === cwd
        ? { repoRoot: repo, externalGitDir: join(repo, ".git") }
        : { repoRoot: dir, externalGitDir: null },
  });
  await host.start();
  const receipt = await host.execute({
    id: "start",
    kind: "start",
    trustDirectory: true,
    issuedBy: "local",
    cwd,
    prompt: "hello",
  });
  assertEquals(receipt.status, "succeeded", JSON.stringify(receipt));
  const id = receipt.sessionId!;
  const tool = (name: string, args: Record<string, unknown>) =>
    driver.tool(id, name, args);
  const done = async () => {
    await host.stop();
    await Deno.remove(base, { recursive: true });
  };
  return { host, id, tool, cwd, repo, outside, done };
}

const openedId = (text: string) => /id (\S+?)[,.]/.exec(text)![1];

Deno.test("show_panel shows the page a file holds, as if it were inline", async () => {
  const { host, id, tool, cwd, done } = await rig();
  await Deno.writeTextFile(join(cwd, "out/page.html"), PAGE);
  const call = tool("show_panel", {
    title: "Pick",
    html_path: "out/page.html",
  });
  await Promise.resolve();
  for (let turn = 0; turn < 50 && !host.pendingHeldActs().length; turn++) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  const [act] = host.pendingHeldActs();
  assertEquals(host.panelHtml(act.id), PAGE);
  await host.execute({
    id: "answer",
    kind: "answer-held-act",
    issuedBy: "local",
    sessionId: id,
    heldActId: act.id,
    digest: act.digest,
    decision: "allow",
    panelData: '{"pick":2}',
  });
  assertStringIncludes((await call).text, '{"pick":2}');
  await done();
});

Deno.test("open_panel and update_panel take the page and the data from files", async () => {
  const { host, tool, cwd, done } = await rig();
  const page = join(cwd, "out/page.html");
  const data = join(cwd, "out/data.json");
  await Deno.writeTextFile(page, PAGE);
  await Deno.writeTextFile(data, '{"level":3}');
  // A whole path, or one from where the session works.
  const opened = await tool("open_panel", { title: "Board", html_path: page });
  assertEquals(opened.isError, false, opened.text);
  const panelId = openedId(opened.text);
  assertEquals(host.panelHtml(panelId), PAGE);
  // The file is not watched: nothing changes until the page is served
  // (test/panel_live_test.ts).
  await Deno.writeTextFile(page, "<p>v2</p>");
  assertEquals(host.panelHtml(panelId), PAGE);
  const pushed = await tool("update_panel", {
    panel: panelId,
    data_path: "out/data.json",
  });
  assertEquals(pushed.isError, false, pushed.text);
  assertEquals(host.openPanels()[0].data, '{"level":3}');
  // Both at once, and one of each form.
  await Deno.writeTextFile(data, "[1,2]");
  const both = await tool("update_panel", {
    panel: panelId,
    html_path: "./out/page.html",
    data_path: data,
  });
  assertEquals(both.isError, false, both.text);
  assertEquals(host.panelHtml(panelId), "<p>v2</p>");
  assertEquals(host.openPanels()[0].data, "[1,2]");
  const mixed = await tool("update_panel", {
    panel: panelId,
    html: "<p>v3</p>",
    data_path: data,
  });
  assertEquals(mixed.isError, false, mixed.text);
  assertEquals(host.panelHtml(panelId), "<p>v3</p>");
  await done();
});

Deno.test("a session in a linked worktree reads a file from its repository's primary checkout", async () => {
  const { host, tool, repo, done } = await rig();
  await Deno.writeTextFile(join(repo, "home.html"), PAGE);
  const whole = await tool("open_panel", {
    title: "Home",
    html_path: join(repo, "home.html"),
  });
  assertEquals(whole.isError, false, whole.text);
  assertEquals(host.panelHtml(openedId(whole.text)), PAGE);
  const relative = await tool("open_panel", {
    title: "Home",
    html_path: "../repo/home.html",
  });
  assertEquals(relative.isError, false, relative.text);
  await done();
});

Deno.test("a file outside the session's directories is refused, and the error says which rule", async () => {
  const { host, tool, cwd, outside, done } = await rig();
  await Deno.writeTextFile(join(outside, "secret.html"), "<p>secret</p>");
  await Deno.writeTextFile(join(outside, "secret.json"), "1");
  await Deno.writeTextFile(join(cwd, "out/page.html"), PAGE);
  await Deno.symlink(join(outside, "secret.html"), join(cwd, "link.html"));
  await Deno.symlink(outside, join(cwd, "linked"));
  await Deno.symlink(join(cwd, "out/page.html"), join(cwd, "same.html"));
  const refusal = async (html_path: string) => {
    const result = await tool("open_panel", { title: "T", html_path });
    assertEquals(result.isError, true, html_path);
    return result.text;
  };
  const OUTSIDE = "is outside your working directory and repository";
  assertStringIncludes(await refusal("../outside/secret.html"), OUTSIDE);
  assertStringIncludes(await refusal("out/../../outside/secret.html"), OUTSIDE);
  assertStringIncludes(await refusal(join(outside, "secret.html")), OUTSIDE);
  // Outside answers the same whether or not the file is there.
  assertStringIncludes(await refusal(join(outside, "nothing.html")), OUTSIDE);
  assertStringIncludes(await refusal("link.html"), "a link in the path leads");
  assertStringIncludes(
    await refusal("linked/secret.html"),
    "a link in the path leads",
  );
  assertStringIncludes(await refusal("nothing.html"), "no such file");
  assertStringIncludes(await refusal("out"), "not a regular file");
  assertStringIncludes(await refusal(""), "no such file");
  assertEquals(host.openPanels(), []);
  // A link that stays inside is followed.
  const same = await tool("open_panel", { title: "T", html_path: "same.html" });
  assertEquals(same.isError, false, same.text);
  const panel = openedId(same.text);
  // The data's path is held to the same rule; nothing of the call is done.
  const data = await tool("update_panel", {
    panel,
    html: "<p>new</p>",
    data_path: "../outside/secret.json",
  });
  assert(data.isError);
  assertStringIncludes(data.text, OUTSIDE);
  assertEquals(host.panelHtml(panel), PAGE);
  await done();
});

Deno.test("a file too large, not text, not JSON, or given beside the inline form is refused", async () => {
  const { host, tool, cwd, done } = await rig();
  const write = (name: string, text: string | Uint8Array) =>
    typeof text === "string"
      ? Deno.writeTextFile(join(cwd, name), text)
      : Deno.writeFile(join(cwd, name), text);
  await write("page.html", PAGE);
  await write("fits.html", "x".repeat(PANEL_HTML_MAX));
  await write("big.html", "x".repeat(PANEL_HTML_MAX + 1));
  await write("blank.html", " \n");
  await write("binary.html", new Uint8Array([0x3c, 0x70, 0x3e, 0xff, 0xfe]));
  await write("big.json", JSON.stringify("x".repeat(PANEL_DATA_MAX)));
  await write("bad.json", "{level: 3");
  await write("binary.json", new Uint8Array([0x22, 0xc3, 0x28, 0x22]));
  const open = (args: Record<string, unknown>) =>
    tool("open_panel", { title: "T", ...args });
  const fits = await open({ html_path: "fits.html" });
  assertEquals(fits.isError, false, fits.text);
  const panel = openedId(fits.text);
  const refused = async (
    run: ReturnType<typeof tool>,
    why: string,
  ) => {
    const result = await run;
    assertEquals(result.isError, true, why);
    assertStringIncludes(result.text, why);
  };
  const kb = `larger than ${PANEL_HTML_MAX / 1024} KB`;
  await refused(open({ html_path: "big.html" }), kb);
  await refused(tool("show_panel", { title: "T", html_path: "big.html" }), kb);
  await refused(open({ html_path: "binary.html" }), "not UTF-8 text");
  await refused(open({ html_path: "blank.html" }), "needs html_path or html");
  await refused(open({}), "needs html_path or html");
  await refused(
    open({ html_path: "page.html", html: PAGE }),
    "Give html_path or html, not both.",
  );
  await refused(
    tool("show_panel", { title: "T", html_path: "page.html", html: PAGE }),
    "Give html_path or html, not both.",
  );
  const update = (args: Record<string, unknown>) =>
    tool("update_panel", { panel, ...args });
  await refused(update({ html_path: "big.html" }), kb);
  await refused(
    update({ data_path: "big.json" }),
    `larger than ${PANEL_DATA_MAX / 1024} KB`,
  );
  await refused(update({ data_path: "bad.json" }), "data must be JSON text.");
  await refused(update({ data_path: "binary.json" }), "not UTF-8 text");
  await refused(
    update({ data_path: "bad.json", data: "1" }),
    "Give data_path or data, not both.",
  );
  await refused(
    update({ html_path: "page.html", html: PAGE }),
    "Give html_path or html, not both.",
  );
  await refused(update({}), "Give a page");
  // Nothing refused changed the panel.
  assertEquals(host.panelHtml(panel), "x".repeat(PANEL_HTML_MAX));
  assertEquals(host.openPanels()[0].data ?? null, null);
  await done();
});

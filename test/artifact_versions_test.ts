// Versions of a session's artifacts, and publish_artifact for what the agent
// means (docs/artifacts.md, slice 2).
import { assert, assertEquals, assertRejects } from "@std/assert";
import { join } from "node:path";
import {
  artifactsFrom,
  parseVersionPath,
  versionPath,
} from "../src/host/artifacts.ts";
import { readArtifactFile } from "../src/host/artifact-store.ts";
import { modelDirectory } from "../src/host/model-paths.ts";
import { AgentHost } from "../src/host/host.ts";
import { Store } from "../src/host/store.ts";
import type { ArtifactVersionRow } from "../src/host/types.ts";
import { artifactView } from "../src/client/artifacts-view.ts";
import { claudeEvents, FakeDriver } from "./fake-driver.ts";

Deno.test("a version's address puts its segment before the file's name, and is read back", () => {
  assertEquals(versionPath("/a/b/page.html", 12), "/a/b/@helm-v12/page.html");
  assertEquals(parseVersionPath("/a/b/@helm-v12/page.html"), {
    id: 12,
    path: "/a/b/page.html",
  });
  assertEquals(parseVersionPath("/a/b/@helm-v12/img/x.png"), {
    id: 12,
    path: "/a/b/img/x.png",
  });
  assertEquals(parseVersionPath("/a/b/page.html"), undefined);
  assertEquals(parseVersionPath("/a/@helm-v1/@helm-v2/x.png"), undefined);
  assertEquals(parseVersionPath("/a/@helm-vx/x.png"), undefined);
});

Deno.test("a file is kept only where its viewer would serve it", async () => {
  const root = await Deno.realPath(
    await Deno.makeTempDir({ prefix: "helm-av-root-" }),
  );
  const tmp = await Deno.realPath(
    await Deno.makeTempDir({ prefix: "helm-av-tmp-" }),
  );
  const elsewhere = await Deno.realPath(
    await Deno.makeTempDir({ prefix: "helm-av-else-" }),
  );
  await Deno.mkdir(join(root, ".hidden"));
  await Deno.mkdir(join(tmp, "demo"));
  await Deno.writeTextFile(join(root, "page.html"), "<p>hi</p>");
  await Deno.writeTextFile(join(root, ".hidden/page.html"), "<p>no</p>");
  await Deno.writeTextFile(join(root, "notes.txt"), "no");
  await Deno.writeTextFile(join(tmp, "demo/index.html"), "<p>tmp</p>");
  await Deno.writeTextFile(join(tmp, "loose.html"), "<p>loose</p>");
  await Deno.writeFile(join(tmp, "demo/x.png"), new Uint8Array([1]));
  await Deno.writeTextFile(join(elsewhere, "far.html"), "<p>far</p>");
  await Deno.symlink(join(elsewhere, "far.html"), join(root, "link.html"));
  const read = (path: string, max?: number) =>
    readArtifactFile(path, root, [root], [tmp], max);

  const page = await read("page.html");
  assertEquals(page.path, join(root, "page.html"));
  assertEquals(page.kind, "page");
  assertEquals(new TextDecoder().decode(page.data), "<p>hi</p>");
  assertEquals((await read(join(tmp, "demo/index.html"))).kind, "page");
  await assertRejects(
    () => read(join(root, ".hidden/page.html")),
    Error,
    "dot",
  );
  await assertRejects(() => read("notes.txt"), Error, "extension");
  await assertRejects(
    () => read(join(tmp, "loose.html")),
    Error,
    "only a file",
  );
  await assertRejects(
    () => read(join(tmp, "demo/x.png")),
    Error,
    "only a file",
  );
  await assertRejects(() => read(join(elsewhere, "far.html")), Error, "only");
  await assertRejects(() => read("link.html"), Error, "only a file");
  await assertRejects(() => read("page.html", 3), Error, "larger");
  await assertRejects(() => read("gone.html"), Error, "no such file");
  for (const dir of [root, tmp, elsewhere]) {
    await Deno.remove(dir, { recursive: true });
  }
});

function row(
  fields: Partial<ArtifactVersionRow> & Pick<ArtifactVersionRow, "id">,
): ArtifactVersionRow {
  return {
    sessionId: "s",
    artifact: "path:/w/a.html",
    version: 1,
    kind: "page",
    path: "/w/a.html",
    title: "a.html",
    seq: 1,
    origin: "named",
    sha256: String(fields.id).repeat(64).slice(0, 64),
    size: 10,
    type: "text/html",
    createdAt: "2026-12-20T10:00:00.000Z",
    ...fields,
  };
}

Deno.test("an artifact the agent published takes in the paths its versions are of, with their mentions and versions", () => {
  const list = artifactsFrom(
    [
      { seq: 2, ts: "t2", text: "First cut: `/w/screw_v2.stl`" },
      { seq: 6, ts: "t6", text: "Now `/w/screw_v3.stl`" },
      { seq: 8, ts: "t8", text: "And the page /w/a.html" },
    ],
    [],
    [
      row({
        id: 1,
        artifact: "path:/w/screw_v2.stl",
        kind: "model",
        path: "/w/screw_v2.stl",
        title: "screw_v2.stl",
        seq: 2,
      }),
      row({
        id: 2,
        artifact: "a1",
        kind: "model",
        path: "/w/screw_v2.stl",
        title: "The screw",
        seq: 3,
        origin: "published",
      }),
      row({
        id: 3,
        artifact: "a1",
        version: 2,
        kind: "model",
        path: "/w/screw_v3.stl",
        title: "The screw",
        note: "thicker thread",
        seq: 7,
        origin: "published",
      }),
      row({ id: 4, seq: 8 }),
    ],
  );
  assertEquals(list.map((each) => each.key), ["path:/w/a.html", "a1"]);
  const screw = list[1];
  assertEquals(screw.published, "a1");
  assertEquals(screw.title, "The screw");
  assertEquals(screw.path, "/w/screw_v3.stl");
  assertEquals(screw.mentions.map((each) => each.seq), [2, 6]);
  assertEquals(
    screw.versions!.map((each) => [each.id, each.version, each.origin]),
    [[1, 1, "named"], [2, 2, "published"], [3, 3, "published"]],
  );
  assertEquals(screw.versions![0].excerpt, "First cut: screw_v2.stl");
  assertEquals(screw.versions![2].note, "thicker thread");
  assertEquals(list[0].versions!.length, 1);

  // The viewer: as it is now, then each version, newest first.
  const view = artifactView("s1", screw, () => "now")!;
  assertEquals(view.versions!.map((each) => each.id), [null, 3, 2, 1]);
  assertEquals(
    view.versions![0].href,
    "/model-view/s1?path=%2Fw%2Fscrew_v3.stl",
  );
  assertEquals(
    view.versions![1].href,
    "/model-view/s1?path=%2Fw%2F%40helm-v3%2Fscrew_v3.stl",
  );
  assertEquals(view.versions![1].label, "v3 · now · thicker thread");
  assertEquals(
    view.versions![3].label,
    "v1 · now · screw_v2.stl · “First cut: screw_v2.stl”",
  );
  assertEquals(
    artifactView("s1", screw, () => "now", 2)!.href,
    "/model-view/s1?path=%2Fw%2F%40helm-v2%2Fscrew_v2.stl",
  );
  // A page's version: its siblings resolve beside it, under the same segment.
  assertEquals(
    artifactView("s1", list[0], () => "now")!.versions![1].href,
    "/local-files/s1/w/%40helm-v4/a.html",
  );
});

async function rig(maxBytes?: number) {
  const driver = new FakeDriver();
  let next = 0;
  const dataDir = await Deno.makeTempDir({ prefix: "helm-av-data-" });
  const cwd = await Deno.realPath(
    await Deno.makeTempDir({ prefix: "helm-av-cwd-" }),
  );
  const host = new AgentHost({
    store: new Store(":memory:"),
    drivers: [driver],
    config: {
      profiles: ["~/.claude"],
      defaultProfile: "~/.claude",
      defaultMode: "auto",
      defaultSandbox: true,
      idleReleaseMinutes: 0,
      dataDir,
      ...(maxBytes !== undefined ? { artifacts: { maxBytes } } : {}),
    },
    newId: () => `id-${++next}`,
    resolveRepo: (dir) => ({ repoRoot: dir, externalGitDir: null }),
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
  const id = receipt.sessionId!;
  return {
    host,
    driver,
    id,
    cwd,
    dataDir,
    async say(text: string) {
      driver.emit(id, claudeEvents.assistant(text));
      await host.artifactsSettled(id);
    },
    versions(key: string) {
      return host.artifacts(id)!.artifacts.find((each) => each.key === key)
        ?.versions ?? [];
    },
    async stop() {
      await host.stop();
      await Deno.remove(dataDir, { recursive: true });
      await Deno.remove(cwd, { recursive: true });
    },
  };
}

const text = (data: Uint8Array | undefined) =>
  data && new TextDecoder().decode(data);

Deno.test("what a message names is kept as it was then, once per change, and an old version is served with its siblings as they are now", async () => {
  const r = await rig();
  const page = join(r.cwd, "out/index.html");
  await Deno.mkdir(join(r.cwd, "out"));
  await Deno.writeTextFile(page, "<p>first</p>");
  await Deno.writeTextFile(join(r.cwd, "out/style.css"), "p { color: red }");
  await r.say(`Open \`${page}\``);
  await r.say(`Again: ${page}`);
  await Deno.writeTextFile(page, "<p>second</p>");
  await r.say(`Revised: ${page}`);
  const versions = r.versions(`path:${page}`);
  assertEquals(versions.map((each) => each.origin), ["named", "named"]);
  assertEquals(versions[0].excerpt, "Open index.html");

  const old = await r.host.localFile(r.id, versionPath(page, versions[0].id));
  assertEquals(text(old?.data), "<p>first</p>");
  const sibling = await r.host.localFile(
    r.id,
    versionPath(join(r.cwd, "out/style.css"), versions[0].id),
  );
  assertEquals(text(sibling?.data), "p { color: red }");
  // A version of another session, or of the wrong path, is not served.
  assertEquals(
    await r.host.localFile("other", versionPath(page, versions[0].id)),
    undefined,
  );
  assertEquals(
    await r.host.localFile(
      r.id,
      versionPath(join(r.cwd, "out/other.html"), versions[0].id),
    ),
    undefined,
  );
  const files = [...Deno.readDirSync(join(r.dataDir, "artifacts"))];
  assertEquals(files.length, 2, "the bytes, kept once per content");

  // Viewed after the agent overwrote it: kept again, as seen.
  await Deno.writeTextFile(page, "<p>third</p>");
  await r.host.localFile(r.id, page);
  await r.host.artifactsSettled(r.id);
  assertEquals(
    r.versions(`path:${page}`).map((each) => each.origin),
    ["named", "named", "seen"],
  );
  // Viewed again unchanged: nothing new.
  await r.host.localFile(r.id, page);
  await r.host.artifactsSettled(r.id);
  assertEquals(r.versions(`path:${page}`).length, 3);
  await r.stop();
});

Deno.test("publish_artifact makes a new artifact, or with of a new version, in the log, and takes the path's history in", async () => {
  const r = await rig();
  const png = join(r.cwd, "render.png");
  await Deno.writeFile(png, new Uint8Array([137, 80, 78, 71, 1]));
  await r.say(`![top](${png})`);
  const first = await r.driver.tool(r.id, "publish_artifact", {
    path: "render.png",
    title: "Top render",
  });
  assertEquals(first.isError, false, first.text);
  assert(first.text.includes("artifact a1, version 1"), first.text);
  await Deno.writeFile(png, new Uint8Array([137, 80, 78, 71, 2]));
  const second = await r.driver.tool(r.id, "publish_artifact", {
    path: png,
    of: "a1",
    note: "brighter",
  });
  assert(second.text.includes("artifact a1, version 2"), second.text);
  const third = await r.driver.tool(r.id, "publish_artifact", {
    path: png,
    title: "Another use of it",
  });
  assert(third.text.includes("artifact a2"), third.text);

  const refusals = await Promise.all([
    r.driver.tool(r.id, "publish_artifact", { path: png, of: "a9" }),
    r.driver.tool(r.id, "publish_artifact", {}),
    r.driver.tool(r.id, "publish_artifact", { path: png, panel: "p" }),
    r.driver.tool(r.id, "publish_artifact", { path: "/etc/hosts.png" }),
    r.driver.tool(r.id, "publish_artifact", { panel: "nope" }),
  ]);
  assert(refusals.every((each) => each.isError));
  assert(refusals[0].text.includes("a1 to a2"), refusals[0].text);

  const events = r.host.eventsAfter(r.id, 0)
    .filter((event) => event.kind === "helm.artifact.published");
  assertEquals(events.length, 3);
  assert(events[1].text!.includes("a1, version 2: brighter"));

  const list = r.host.artifacts(r.id)!.artifacts;
  // The path's own artifact is taken in by the newer one that is of it.
  assertEquals(list.map((each) => each.key).sort(), ["a1", "a2"]);
  const a2 = list.find((each) => each.key === "a2")!;
  assertEquals(a2.title, "Another use of it");
  assertEquals(a2.mentions.length, 1);
  const a1 = list.find((each) => each.key === "a1")!;
  assertEquals(a1.versions!.map((each) => each.note ?? ""), ["", "brighter"]);
  // Each version's bytes, as they were.
  const v1 = r.host.localImage(r.id, versionPath(png, a1.versions![0].id));
  assertEquals(v1?.data, new Uint8Array([137, 80, 78, 71, 1]));
  assertEquals(v1?.type, "image/png");
  await r.stop();
});

Deno.test("a panel's page is a version each time it is replaced, and a published panel keeps them", async () => {
  const r = await rig();
  const opened = await r.driver.tool(r.id, "open_panel", {
    title: "Dial",
    html: "<p>v1</p>",
  });
  const panel = /id (\S+)\./.exec(opened.text)![1];
  await r.driver.tool(r.id, "update_panel", { panel, data: "1" });
  await r.driver.tool(r.id, "update_panel", { panel, html: "<p>v2</p>" });
  await r.host.artifactsSettled(r.id);
  let versions = r.versions(`panel:${panel}`);
  assertEquals(versions.map((each) => each.origin), ["panel", "panel"]);
  assertEquals(await r.host.pastPanelHtml(panel, versions[0].id), "<p>v1</p>");
  // Not another panel's version.
  assertEquals(await r.host.pastPanelHtml("other", versions[0].id), undefined);

  const published = await r.driver.tool(r.id, "publish_artifact", {
    panel,
    note: "the dial",
  });
  assert(published.text.includes("artifact a1"), published.text);
  await r.driver.tool(r.id, "update_panel", { panel, html: "<p>v3</p>" });
  await r.host.artifactsSettled(r.id);
  const list = r.host.artifacts(r.id)!.artifacts;
  assertEquals(list.map((each) => each.key), ["a1"]);
  versions = list[0].versions!;
  // Published as it was: one version with the agent's note, not two.
  assertEquals(versions.map((each) => each.origin), [
    "panel",
    "published",
    "panel",
  ]);
  assertEquals(versions[1].note, "the dial");
  assertEquals(list[0].panelStatus, "open");
  assertEquals(await r.host.pastPanelHtml(panel, versions[2].id), "<p>v3</p>");
  await r.stop();
});

Deno.test("past the budget the oldest versions go, never an artifact's newest, and their bytes with them", async () => {
  const r = await rig(45);
  const page = join(r.cwd, "p.html");
  for (const word of ["one-one-one", "two-two-two-2", "three-three-33"]) {
    await Deno.writeTextFile(page, `<p>${word}</p>`);
    await r.say(`See ${page}`);
  }
  const versions = r.versions(`path:${page}`);
  assertEquals(versions.length, 2, JSON.stringify(versions));
  assertEquals(
    text(
      await r.host.localFile(r.id, versionPath(page, versions[1].id))
        .then((file) => file?.data),
    ),
    "<p>three-three-33</p>",
  );
  const kept = [...Deno.readDirSync(join(r.dataDir, "artifacts"))]
    .flatMap((
      dir,
    ) => [...Deno.readDirSync(join(r.dataDir, "artifacts", dir.name))]);
  assertEquals(kept.length, 2);
  await r.stop();
});

Deno.test("a model's old version is read from what was kept, under its viewer's directory only", async () => {
  const r = await rig();
  const model = join(r.cwd, "part.stl");
  await Deno.writeTextFile(model, "solid one\nendsolid one\n");
  await r.say(`The part: ${model}`);
  await Deno.writeTextFile(model, "solid two, longer\nendsolid two\n");
  await r.say(`Revised: ${model}`);
  const [first] = r.versions(`path:${model}`);
  const at = versionPath(model, first.id);
  const kept = await r.host.modelFile(r.id, at, modelDirectory(at));
  assert(kept);
  const bytes = new Uint8Array(kept.size);
  await kept.file.read(bytes);
  kept.file.close();
  assertEquals(text(bytes), "solid one\nendsolid one\n");
  // Under another directory's capability: refused.
  assertEquals(await r.host.modelFile(r.id, at, r.cwd), undefined);
  await r.stop();
});

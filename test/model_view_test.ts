// A 3D model a session's message names opens in helm's own viewer
// (docs/rich-views.md, slice 5): the paths found, the viewer's capability,
// and what its routes serve and refuse.
import { assert, assertEquals } from "@std/assert";
import { join } from "node:path";
import { AgentHost } from "../src/host/host.ts";
import {
  modelDirectory,
  modelPathsIn,
  modelViewHref,
  wholeModelPath,
} from "../src/host/model-paths.ts";
import { Store } from "../src/host/store.ts";
import { PageAssets } from "../src/web/assets.ts";
import {
  mintModelCap,
  modelCapDirectory,
  modelViewHtml,
  parseModelFilesPath,
} from "../src/web/model-view.ts";
import { serve } from "../src/web/server.ts";
import { readVendor } from "../src/web/vendor.ts";
import { FakeDriver } from "./fake-driver.ts";

/** A binary STL of one triangle. */
function stl(): Uint8Array<ArrayBuffer> {
  const data = new Uint8Array(84 + 50);
  const view = new DataView(data.buffer);
  view.setUint32(80, 1, true);
  const floats = [0, 0, 1, 0, 0, 0, 10, 0, 0, 0, 10, 0];
  floats.forEach((value, index) =>
    view.setFloat32(84 + index * 4, value, true)
  );
  return data;
}

Deno.test("a message's absolute model paths are found, and nothing else", () => {
  assertEquals(
    modelPathsIn(
      "Wrote /tmp/out/part.stl and (/a/b.3MF), then /a/plate.gcode. " +
        "Not out/rel.stl, /a/notes.txt, x/a/b.stl or /a/b.stl.bak; " +
        "/tmp/out/part.stl again.",
    ),
    ["/tmp/out/part.stl", "/a/b.3MF", "/a/plate.gcode"],
  );
  assertEquals(wholeModelPath(" /a/b c/x.glb "), undefined);
  assertEquals(wholeModelPath(" /a/x.glb "), "/a/x.glb");
  assertEquals(wholeModelPath("out/x.glb"), undefined);
  assertEquals(wholeModelPath("/a/x.html"), undefined);
  assertEquals(modelDirectory("/a/b/x.stl"), "/a/b");
  assertEquals(modelDirectory("/x.stl"), "/");
  assertEquals(
    modelViewHref("s 1", "/a/x y.stl"),
    "/model-view/s%201?path=%2Fa%2Fx%20y.stl",
  );
});

Deno.test("the viewer's capability holds for its session and directory, below it, for a day", () => {
  const key = new Uint8Array(32).fill(7);
  const now = 1_000_000;
  const cap = mintModelCap(key, "s1", "/w/out", now);
  const holds = (session: string, path: string, at = now) =>
    modelCapDirectory(key, session, path, cap, at);
  assertEquals(holds("s1", "/w/out/part.stl"), "/w/out");
  assertEquals(holds("s1", "/w/out/tex/skin.png"), "/w/out");
  assertEquals(holds("s1", "/w/other/part.stl"), undefined);
  assertEquals(holds("s1", "/w/part.stl"), undefined);
  assertEquals(holds("s2", "/w/out/part.stl"), undefined);
  assertEquals(holds("s1", "/w/out/part.stl", now + 86_400_001), undefined);
  assertEquals(
    modelCapDirectory(new Uint8Array(32), "s1", "/w/out/x.stl", cap, now),
    undefined,
  );
  assertEquals(
    modelCapDirectory(key, "s1", "/w/out/x.stl", cap + "x", now),
    undefined,
  );
  assertEquals(parseModelFilesPath(`/model-files/s1/${cap}/a/w/out/x.stl`), {
    sessionId: "s1",
    cap,
    path: "/w/out/x.stl",
  });
  assertEquals(
    parseModelFilesPath(`/model-files/s1/${cap}/a/w/../x.stl`),
    undefined,
  );
  assertEquals(
    parseModelFilesPath(`/model-files/s1/${cap}/r/x.stl`),
    undefined,
  );
  assertEquals(
    parseModelFilesPath(`/model-files/s1/${cap}/a/w/%2Fx.stl`),
    undefined,
  );
});

Deno.test("the viewer's page is one model, Z up for a printer's formats, its name escaped", () => {
  const page = modelViewHtml('/w/"<b>.stl');
  assert(page.includes('src="/w/&#34;&#60;b&#62;.stl" up="z"'), page);
  assert(!page.includes("<b>"));
  assert(!modelViewHtml("/w/a.glb").includes('up="z"'));
  assert(modelViewHtml("/w/a.gcode").includes('up="z"'));
});

Deno.test("the viewer opens only in helm's page, and reads the model's directory, models only", async () => {
  const dir = await Deno.realPath(
    await Deno.makeTempDir({ prefix: "helm-model-view-" }),
  );
  await Deno.mkdir(join(dir, "out"));
  const model = stl();
  await Deno.writeFile(join(dir, "out/part.stl"), model);
  await Deno.writeFile(
    join(dir, "out/notes.txt"),
    new TextEncoder().encode("hi"),
  );
  await Deno.writeFile(join(dir, "loose.stl"), model);
  const outside = await Deno.realPath(
    await Deno.makeTempDir({ prefix: "helm-model-out-" }),
  );
  await Deno.writeFile(join(outside, "far.stl"), model);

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
    resolveRepo: (d) => ({ repoRoot: d, externalGitDir: null }),
  });
  await host.start();
  const vendor = await readVendor(Deno.cwd());
  const server = serve({
    host,
    port: 0,
    allowedLogins: ["alice@example.com"],
    localKey: "c".repeat(64),
    assets: new PageAssets({ script: "", styles: "", vendor }, "test-1"),
  });
  const base = `http://127.0.0.1:${server.port}`;
  const id = (await host.execute({
    id: crypto.randomUUID(),
    kind: "start",
    trustDirectory: true,
    issuedBy: "local",
    cwd: dir,
    prompt: "hi",
  })).sessionId!;

  const view = (path: string, site = "same-origin") =>
    fetch(`${base}${modelViewHref(id, path)}`, {
      headers: { "sec-fetch-site": site },
    });
  const elsewhere = await view(join(dir, "out/part.stl"), "cross-site");
  assertEquals(elsewhere.status, 403);
  await elsewhere.body?.cancel();
  const notModel = await view(join(dir, "out/notes.txt"));
  assertEquals(notModel.status, 404);
  await notModel.body?.cancel();

  const served = await view(join(dir, "out/part.stl"));
  const text = await served.text();
  assertEquals(served.status, 200, text);
  const policy = served.headers.get("content-security-policy")!;
  assert(policy.startsWith("sandbox allow-scripts;"), policy);
  const origin = new URL(base).host;
  assert(
    policy.includes(`connect-src http://${origin}/model-files/${id}/ `),
    policy,
  );
  assert(policy.includes(`http://${origin}/vendor/`), policy);
  assert(text.includes('<script type="importmap">'));
  assert(text.includes("<helm-model"));
  const files = JSON.parse(/const media = (\{.*?\});/.exec(text)![1])
    .files as string;
  assert(files.startsWith(`/model-files/${id}/`), files);

  const get = (path: string) => fetch(`${base}${files}/a${path}`);
  const read = await get(join(dir, "out/part.stl"));
  assertEquals(read.status, 200);
  assertEquals(read.headers.get("access-control-allow-origin"), "null");
  assertEquals(new Uint8Array(await read.arrayBuffer()), model);
  const gone = async (path: string) => {
    const response = await get(path);
    assertEquals(response.status, 404, path);
    await response.body?.cancel();
  };
  await gone(join(dir, "out/notes.txt"));
  await gone(join(dir, "loose.stl"));
  await gone(join(outside, "far.stl"));
  // A viewer for a model outside the session's directories reads nothing.
  const far = await view(join(outside, "far.stl"));
  const farFiles = JSON.parse(
    /const media = (\{.*?\});/.exec(await far.text())![1],
  )
    .files as string;
  const farRead = await fetch(
    `${base}${farFiles}/a${join(outside, "far.stl")}`,
  );
  assertEquals(farRead.status, 404);
  await farRead.body?.cancel();
  // Another session's capability does not read this one's directory.
  const wrong = await fetch(
    `${base}${files.replace(`/model-files/${id}/`, "/model-files/other/")}/a${
      join(dir, "out/part.stl")
    }`,
  );
  assertEquals(wrong.status, 404);
  await wrong.body?.cancel();

  await server.stop();
  await host.stop();
  store.close();
  await Deno.remove(dir, { recursive: true });
  await Deno.remove(outside, { recursive: true });
});

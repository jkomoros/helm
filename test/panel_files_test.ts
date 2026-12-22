// A panel's page reads the files its agent declared for it, such as a 3D
// model, and imports the libraries helm carries (docs/rich-views.md).
import { assert, assertEquals, assertRejects } from "@std/assert";
import { join } from "node:path";
import { AgentHost } from "../src/host/host.ts";
import {
  declarePanelFiles,
  hasDotSegment,
  openPanelFile,
  panelFileKind,
} from "../src/host/panel-files.ts";
import { Store } from "../src/host/store.ts";
import { PageAssets, pageOnly } from "../src/web/assets.ts";
import { parsePanelFilesPath } from "../src/web/panel-files.ts";
import { panelCsp, panelPage } from "../src/web/panel-page.ts";
import { serve } from "../src/web/server.ts";
import { importMap, readVendor, vendorResponse } from "../src/web/vendor.ts";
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

async function tempDir(prefix: string): Promise<string> {
  return await Deno.realPath(await Deno.makeTempDir({ prefix }));
}

Deno.test("a page may read only model formats, and nothing behind a dot", () => {
  assertEquals(panelFileKind("/a/part.STL")?.type, "model/stl");
  assertEquals(panelFileKind("/a/part.glb")?.type, "model/gltf-binary");
  // Textures beside a model, by their marks.
  const png = panelFileKind("/a/skin.png")!;
  assert(png.mark!(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 13, 10])));
  assert(!png.mark!(new TextEncoder().encode("<svg>")));
  // A viewer the agent brings: its code, styles, fonts and data.
  assertEquals(
    panelFileKind("/a/chart.mjs")?.type.split(";")[0],
    "text/javascript",
  );
  assertEquals(panelFileKind("/a/points.csv")?.type.split(";")[0], "text/csv");
  assertEquals(panelFileKind("/a/map.geojson")?.type, "application/geo+json");
  // Never a page, a script that could be one, or anything unnamed.
  for (
    const name of ["/a/x.html", "/a/x.svg", "/a/x.env", "/a/.stl", "/a/x"]
  ) {
    assertEquals(panelFileKind(name), undefined, name);
  }
  assert(hasDotSegment("/home/alice/.ssh/id.stl"));
  assert(hasDotSegment("out/../x.stl"));
  assert(!hasDotSegment("/home/alice/out/part.stl"));
});

Deno.test("what an agent declares is checked, and given back whole", async () => {
  const dir = await tempDir("helm-files-");
  const out = await tempDir("helm-files-out-");
  await Deno.mkdir(join(dir, "out"));
  await Deno.mkdir(join(dir, ".hidden"));
  await Deno.writeFile(join(dir, "out/part.stl"), stl());
  await Deno.writeFile(join(out, "secret.stl"), stl());
  await Deno.symlink(out, join(dir, "away"));
  const roots = [dir];
  assertEquals(
    await declarePanelFiles(["out/part.stl", "out", "out/"], dir, roots),
    [join(dir, "out/part.stl"), join(dir, "out")],
  );
  const refused = async (entries: unknown, words: string) => {
    const error = await assertRejects(() =>
      declarePanelFiles(entries, dir, roots)
    );
    assert((error as Error).message.includes(words), (error as Error).message);
  };
  await refused([".hidden"], "dot");
  await refused(["out/../out/part.stl"], "dot");
  await refused([join(out, "secret.stl")], "outside");
  await refused(["away/secret.stl"], "link");
  await refused(["out/none.stl"], "no such");
  await refused("out", "list");
  await refused([3], "path");
  await refused(new Array(51).fill("out"), "more than");
  await Deno.remove(dir, { recursive: true });
  await Deno.remove(out, { recursive: true });
});

Deno.test("a file is opened only under what was declared, links resolved", async () => {
  const dir = await tempDir("helm-files-");
  const out = await tempDir("helm-files-out-");
  await Deno.mkdir(join(dir, "out/v2"), { recursive: true });
  await Deno.writeFile(join(dir, "out/part.stl"), stl());
  await Deno.writeFile(join(dir, "out/v2/part.stl"), stl());
  await Deno.writeFile(join(dir, "other.stl"), stl());
  await Deno.writeTextFile(join(dir, "out/notes.html"), "<p>hi");
  await Deno.writeTextFile(join(dir, "out/fake.glb"), "<html>");
  await Deno.writeFile(join(out, "secret.stl"), stl());
  await Deno.symlink(join(out, "secret.stl"), join(dir, "out/away.stl"));
  const roots = [dir];
  const declared = [join(dir, "out")];
  const opens = async (path: string) => {
    const file = await openPanelFile(path, dir, roots, declared);
    file?.file.close();
    return file !== undefined;
  };
  assert(await opens("out/part.stl"));
  assert(await opens("out/v2/part.stl"));
  assert(await opens(join(dir, "out/part.stl")));
  assert(!await opens("other.stl"), "not declared");
  assert(!await opens("out/notes.html"), "not a kind a page reads");
  assert(await opens("out/v2/part.stl"));
  assert(!await opens("out/fake.glb"), "no glTF mark");
  assert(!await opens("out/away.stl"), "a link that leads out");
  assert(!await opens("out/../other.stl"), "a way out by ..");
  assert(!await opens("out/missing.stl"));
  // Declared as one file: that file alone.
  const one = await openPanelFile("out/part.stl", dir, roots, [
    join(dir, "out/part.stl"),
  ]);
  assert(one);
  one.file.close();
  assertEquals(
    await openPanelFile("out/v2/part.stl", dir, roots, [
      join(dir, "out/part.stl"),
    ]),
    undefined,
  );
  await Deno.remove(dir, { recursive: true });
  await Deno.remove(out, { recursive: true });
});

Deno.test("a file's address holds its path, relative or whole", () => {
  assertEquals(parsePanelFilesPath("/panel-files/p1/cap/r/out/a%20b.stl"), {
    panelId: "p1",
    cap: "cap",
    path: "out/a b.stl",
  });
  assertEquals(parsePanelFilesPath("/panel-files/p1/cap/a/Users/x/a.stl"), {
    panelId: "p1",
    cap: "cap",
    path: "/Users/x/a.stl",
  });
  for (
    const bad of [
      "/panel-files/p1/cap/r/../a.stl",
      "/panel-files/p1/cap/r/out/%2e%2e/a.stl",
      "/panel-files/p1/cap/r/a%2Fb.stl",
      "/panel-files/p1/cap/x/a.stl",
      "/panel-files/p1/cap/r/",
      "/panel-files/p1/cap",
    ]
  ) assertEquals(parsePanelFilesPath(bad), undefined, bad);
});

Deno.test("a panel's policy lets its page read its own files and import helm's libraries, nothing else", () => {
  const policy = panelCsp("http://h/panel-media/p/", {
    filesSources: "http://h/panel-files/p/",
    vendorSources: "http://h/vendor/",
  });
  assert(
    policy.includes(
      "script-src 'unsafe-inline' http://h/vendor/ http://h/panel-files/p/;",
    ),
    policy,
  );
  assert(policy.includes("connect-src http://h/panel-files/p/;"), policy);
  assert(
    policy.includes("style-src 'unsafe-inline' http://h/panel-files/p/;"),
    policy,
  );
  assert(policy.includes("font-src data: http://h/panel-files/p/;"), policy);
  assert(policy.includes("sandbox allow-scripts"));
  // Without them, as before: no reads at all.
  assert(!panelCsp().includes("connect-src"));
});

Deno.test("the import map comes before the bridge and the page", () => {
  const page = panelPage(
    "<html><head></head><body><script type=module>1</script></body></html>",
    undefined,
    '{"imports":{"three":"/vendor/three.js","x":"</script>"}}',
  );
  const map = page.indexOf('<script type="importmap">');
  assert(map > 0 && map < page.indexOf("Object.defineProperty(window"));
  assert(map < page.indexOf("<script type=module>"));
  assert(
    !page.slice(map).startsWith(
      '<script type="importmap">{"imports":{"three":"/vendor/three.js","x":"</script>',
    ),
  );
});

Deno.test("helm's vendored files are the bytes pinned, and the import map names only them", async () => {
  const vendor = await readVendor(Deno.cwd());
  assertEquals(vendor.problems, []);
  for (const to of Object.values(vendor.imports)) {
    if (to.endsWith("/")) {
      assert([...vendor.files.keys()].some((path) => path.startsWith(to)), to);
    } else assert(vendor.files.has(to), to);
  }
  const map = JSON.parse(importMap(vendor)!);
  assert(map.imports.three.startsWith("/vendor/three@"));
  assert(map.imports["three/addons/"].endsWith("/examples/jsm/"));
  assertEquals(
    Object.keys(vendor.imports).sort(),
    Object.keys(
      JSON.parse(
        await Deno.readTextFile(join(Deno.cwd(), "vendor/manifest.json")),
      ).imports,
    ).sort(),
  );
  // Every file of the repository's vendor/ is in the manifest: nothing
  // unlisted rides along.
  const listed = new Set(vendor.files.keys());
  const walk = async (dir: string, prefix = ""): Promise<string[]> => {
    const found: string[] = [];
    for await (const entry of Deno.readDir(dir)) {
      const path = prefix + entry.name;
      if (entry.isDirectory) {
        found.push(...await walk(join(dir, entry.name), path + "/"));
      } else if (path !== "manifest.json") found.push(path);
    }
    return found;
  };
  for (const path of await walk(join(Deno.cwd(), "vendor"))) {
    assert(listed.has(path), `${path} is not in vendor/manifest.json`);
  }
  // Served readable by an opaque origin, immutable when pinned.
  const three = vendorResponse(vendor, "/vendor/" + vendor.imports.three);
  assertEquals(three.status, 200);
  assertEquals(three.headers.get("access-control-allow-origin"), "null");
  assert(three.headers.get("content-type")!.startsWith("text/javascript"));
  assert(three.headers.get("cache-control")!.includes("immutable"));
  await three.body?.cancel();
  const own = vendorResponse(vendor, "/vendor/helm-model@1/model.js");
  assertEquals(own.headers.get("cache-control"), "private, no-cache");
  await own.body?.cancel();
  for (
    const path of ["manifest.json", "nope.js", "three@0.187.0/../manifest.json"]
  ) {
    const response = vendorResponse(vendor, "/vendor/" + path);
    assertEquals(response.status, 404, path);
    await response.body?.cancel();
  }
  assert(pageOnly(["vendor/helm-model@1/model.js"], new Set()));
});

Deno.test("a file whose bytes are not as pinned is not served", async () => {
  const dir = await tempDir("helm-vendor-");
  await Deno.mkdir(join(dir, "vendor/lib@1"), { recursive: true });
  await Deno.writeTextFile(join(dir, "vendor/lib@1/a.js"), "export {}");
  await Deno.writeTextFile(join(dir, "vendor/lib@1/b.js"), "export {}");
  await Deno.writeTextFile(
    join(dir, "vendor/manifest.json"),
    JSON.stringify({
      imports: { a: "lib@1/a.js", b: "lib@1/b.js", bad: "../x.js" },
      files: {
        // sha256 of "export {}"
        "lib@1/a.js":
          "f4c5cf9bb78e85f15dc27180260637cf24b2a24bc39e0788783a3accc4dde614",
        "lib@1/b.js": "0".repeat(64),
        "lib@1/missing.js": "helm",
      },
    }),
  );
  const vendor = await readVendor(dir);
  assertEquals(vendor.imports.bad, undefined);
  assert(vendor.files.has("lib@1/a.js"));
  assert(!vendor.files.has("lib@1/b.js"));
  assertEquals(vendor.problems, [
    "lib@1/b.js: not the bytes pinned",
    "lib@1/missing.js: missing",
  ]);
  await Deno.remove(dir, { recursive: true });
});

async function rig(store: Store) {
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
  const vendor = await readVendor(Deno.cwd());
  const server = serve({
    host,
    port: 0,
    allowedLogins: ["alice@example.com"],
    localKey: "c".repeat(64),
    assets: new PageAssets({ script: "", styles: "", vendor }, "test-1"),
  });
  const base = `http://127.0.0.1:${server.port}`;
  return {
    host,
    driver,
    base,
    async page(panel: string) {
      const response = await fetch(`${base}/panel/${panel}`, {
        headers: { "sec-fetch-site": "same-origin" },
      });
      const text = await response.text();
      assertEquals(response.status, 200, text);
      const found = /const media = (\{.*?\});/.exec(text);
      return {
        text,
        files: JSON.parse(found![1]).files as string,
        policy: response.headers.get("content-security-policy")!,
      };
    },
    async stop() {
      await server.stop();
      await host.stop();
    },
  };
}

Deno.test("a panel's page reads its declared model, in ranges, and nothing else", async () => {
  const dir = await tempDir("helm-files-");
  await Deno.mkdir(join(dir, "out"));
  const model = stl();
  await Deno.writeFile(join(dir, "out/part.stl"), model);
  await Deno.writeFile(join(dir, "out/v2.stl"), model);
  await Deno.writeFile(join(dir, "loose.stl"), model);
  const store = new Store(":memory:");
  const r = await rig(store);
  const id = (await r.host.execute({
    id: crypto.randomUUID(),
    kind: "start",
    trustDirectory: true,
    issuedBy: "local",
    cwd: dir,
    prompt: "hi",
  })).sessionId!;

  const badly = await r.driver.tool(id, "open_panel", {
    title: "Part",
    html: "<helm-model src='out/part.stl'></helm-model>",
    files: ["../elsewhere"],
  });
  assertEquals(badly.isError, true);
  const opened = await r.driver.tool(id, "open_panel", {
    title: "Part",
    html: "<helm-model src='out/part.stl'></helm-model>",
    files: ["out/part.stl"],
  });
  assertEquals(opened.isError, false, opened.text);
  const panel = /id (\S+)\./.exec(opened.text)![1];
  const { text, files, policy } = await r.page(panel);
  assert(text.includes('<script type="importmap">'));
  assert(files.startsWith(`/panel-files/${panel}/`), files);
  const host = new URL(r.base).host;
  assert(
    policy.includes(`connect-src http://${host}/panel-files/${panel}/ `),
    policy,
  );
  assert(policy.includes(`http://${host}/vendor/`), policy);

  const get = (path: string, headers: Record<string, string> = {}) =>
    fetch(`${r.base}${path}`, { headers });
  const read = await get(`${files}/r/out/part.stl`);
  assertEquals(read.status, 200);
  assertEquals(read.headers.get("access-control-allow-origin"), "null");
  assertEquals(read.headers.get("cache-control"), "no-store");
  assertEquals(read.headers.get("content-type"), "model/stl");
  assertEquals(new Uint8Array(await read.arrayBuffer()), model);
  const whole = await get(`${files}/a${join(dir, "out/part.stl")}`);
  assertEquals(whole.status, 200);
  await whole.body?.cancel();
  const part = await get(`${files}/r/out/part.stl`, { range: "bytes=80-83" });
  assertEquals(part.status, 206);
  assertEquals(part.headers.get("access-control-allow-origin"), "null");
  assertEquals(new Uint8Array(await part.arrayBuffer()), model.slice(80, 84));
  const gone = async (path: string) => {
    const response = await get(path);
    assertEquals(response.status, 404, path);
    assertEquals(await response.text(), "Not found");
  };
  await gone(`${files}/r/out/v2.stl`);
  await gone(`${files}/r/loose.stl`);
  await gone(`/panel-files/${panel}/wrong/r/out/part.stl`);

  // The agent widens what the page may read.
  const widened = await r.driver.tool(id, "update_panel", {
    panel,
    files: ["out"],
  });
  assertEquals(widened.isError, false, widened.text);
  const v2 = await get(`${files}/r/out/v2.stl`);
  assertEquals(v2.status, 200);
  await v2.body?.cancel();
  await gone(`${files}/r/loose.stl`);

  // A panel with nothing declared reads nothing.
  const bare = await r.driver.tool(id, "open_panel", {
    title: "Bare",
    html: "<p>hi</p>",
  });
  const barePanel = /id (\S+)\./.exec(bare.text)![1];
  const bareServed = await r.page(barePanel);
  // It may ask only how old a file is (helm.fileInfo), never read one.
  assert(
    /connect-src [^;]*\/panel-info\//.test(bareServed.policy),
    bareServed.policy,
  );
  assert(!bareServed.policy.includes("/panel-files/"), bareServed.policy);
  await gone(`${bareServed.files}/r/out/part.stl`);

  // Closed, the same address reads nothing.
  await r.driver.tool(id, "close_panel", { panel });
  await gone(`${files}/r/out/part.stl`);
  await r.stop();
  store.close();
  await Deno.remove(dir, { recursive: true });
});

Deno.test("a waiting panel's page reads its declared files too", async () => {
  const dir = await tempDir("helm-files-");
  await Deno.writeFile(join(dir, "part.stl"), stl());
  const store = new Store(":memory:");
  const r = await rig(store);
  const id = (await r.host.execute({
    id: "s",
    kind: "start",
    trustDirectory: true,
    issuedBy: "local",
    cwd: dir,
    prompt: "hi",
  })).sessionId!;
  const call = r.driver.tool(id, "show_panel", {
    title: "Which?",
    html: "<helm-model name=v src='part.stl'></helm-model>",
    files: ["part.stl"],
  });
  // The declaration is checked on the disk before the panel is held.
  let act;
  for (let tries = 0; !act && tries < 50; tries++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
    act = r.host.pendingHeldActs()[0];
  }
  assert(act);
  const { files } = await r.page(act.id);
  const url = `${r.base}${files}/r/part.stl`;
  const shown = await fetch(url);
  assertEquals(shown.status, 200);
  await shown.body?.cancel();
  await r.host.execute({
    id: "a",
    kind: "answer-held-act",
    issuedBy: "local",
    sessionId: id,
    heldActId: act.id,
    digest: act.digest,
    decision: "deny",
  });
  await call;
  const after = await fetch(url);
  assertEquals(after.status, 404);
  await after.body?.cancel();
  await r.stop();
  store.close();
  await Deno.remove(dir, { recursive: true });
});

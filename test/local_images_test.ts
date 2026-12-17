import { assert, assertEquals } from "@std/assert";
import { join } from "node:path";
import { AgentHost } from "../src/host/host.ts";
import { Store } from "../src/host/store.ts";
import {
  imagePathsIn,
  localImageHref,
  localImageType,
  wholeImagePath,
} from "../src/host/images.ts";
import { readLocalImage } from "../src/host/local-images.ts";
import { PageAssets } from "../src/web/assets.ts";
import { serve } from "../src/web/server.ts";
import { FakeDriver } from "./fake-driver.ts";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** A temporary directory, its links resolved (macOS's /var is a link). */
function tempDir(prefix: string): string {
  const dir = Deno.realPathSync(Deno.makeTempDirSync({ prefix }));
  globalThis.addEventListener("unload", () => {
    try {
      Deno.removeSync(dir, { recursive: true });
    } catch {
      // Gone already.
    }
  });
  return dir;
}

Deno.test("a message's absolute image paths are found, and nothing else", () => {
  assertEquals(
    wholeImagePath(" /Users/a/repo/mockups/option-a.png "),
    "/Users/a/repo/mockups/option-a.png",
  );
  assertEquals(wholeImagePath("/a/b.JPEG"), "/a/b.JPEG");
  assertEquals(wholeImagePath("/a/b.svg"), "/a/b.svg");
  assertEquals(wholeImagePath("a/b.png"), undefined);
  assertEquals(wholeImagePath("~/b.png"), undefined);
  assertEquals(wholeImagePath("https://example.com/b.png"), undefined);
  assertEquals(wholeImagePath("/a/b.png and more"), undefined);
  assertEquals(wholeImagePath("/a/b.txt"), undefined);
  assertEquals(wholeImagePath("/a/b.png.txt"), undefined);

  assertEquals(
    imagePathsIn(
      "Mockups: /x/a.png, /x/b.webp and (/x/c.gif). Again /x/a.png.\n" +
        "Not ./x/d.png, not https://e.com/f.png, not /x/g.pdf, " +
        "not a/x/h.png, and /x/i.jpg!",
    ),
    ["/x/a.png", "/x/b.webp", "/x/c.gif", "/x/i.jpg"],
  );
  assertEquals(imagePathsIn("no paths here"), []);

  assertEquals(localImageType("/a/b.svg"), "image/svg+xml");
  assertEquals(localImageType("/a.png/b"), undefined);
  assertEquals(
    localImageHref("s 1", "/a b/c.png"),
    "/local-images/s%201?path=%2Fa%20b%2Fc.png",
  );
});

Deno.test("only an image under one of the roots is read", () => {
  const root = tempDir("helm-images-root-");
  const outside = tempDir("helm-images-out-");
  Deno.mkdirSync(join(root, "mockups"));
  Deno.writeFileSync(join(root, "mockups", "a.png"), PNG);
  Deno.writeFileSync(join(outside, "secret.png"), PNG);
  Deno.writeTextFileSync(join(root, "notes.txt"), "notes");
  Deno.writeTextFileSync(join(root, "big.png"), "x".repeat(100));
  Deno.mkdirSync(join(root, "dir.png"));
  // Links named like images, out of the root and to something not one.
  Deno.symlinkSync(join(outside, "secret.png"), join(root, "escape.png"));
  Deno.symlinkSync(join(root, "notes.txt"), join(root, "notes.png"));
  Deno.symlinkSync(join(root, "mockups", "a.png"), join(root, "inside.png"));

  const read = (path: string) => readLocalImage(path, [root], 50);
  const served = read(join(root, "mockups", "a.png"));
  assertEquals(served?.type, "image/png");
  assertEquals(served?.data, PNG);
  assertEquals(read(join(root, "inside.png"))?.type, "image/png");

  assertEquals(read(join(outside, "secret.png")), undefined);
  assertEquals(
    read(`${root}/mockups/../../${outside.split("/").at(-1)}/secret.png`),
    undefined,
  );
  assertEquals(read(join(root, "escape.png")), undefined);
  assertEquals(read(join(root, "notes.txt")), undefined);
  assertEquals(read(join(root, "notes.png")), undefined);
  assertEquals(read(join(root, "big.png")), undefined);
  assertEquals(read(join(root, "dir.png")), undefined);
  assertEquals(read(join(root, "missing.png")), undefined);
  assertEquals(read("mockups/a.png"), undefined);
  // No roots, or roots that are not there, allow nothing.
  assertEquals(readLocalImage(join(root, "mockups", "a.png"), []), undefined);
  assertEquals(
    readLocalImage(join(root, "mockups", "a.png"), ["", "relative"]),
    undefined,
  );
  // A root that is a prefix of another directory's name is not its parent.
  Deno.mkdirSync(`${root}-sibling`);
  Deno.writeFileSync(`${root}-sibling/a.png`, PNG);
  try {
    assertEquals(read(`${root}-sibling/a.png`), undefined);
  } finally {
    Deno.removeSync(`${root}-sibling`, { recursive: true });
  }
});

Deno.test("a session's images come from its own directories and its children's, over the route", async () => {
  const dataDir = tempDir("helm-images-data-");
  const mine = tempDir("helm-images-mine-");
  const theirs = tempDir("helm-images-theirs-");
  const child = tempDir("helm-images-child-");
  for (const dir of [mine, theirs, child]) {
    Deno.writeFileSync(join(dir, "shot.png"), PNG);
  }
  Deno.mkdirSync(join(dataDir, "attachments", "x"), { recursive: true });
  Deno.writeFileSync(join(dataDir, "attachments", "x", "1-a.png"), PNG);

  const store = new Store(":memory:");
  let next = 0;
  const host = new AgentHost({
    store,
    drivers: [new FakeDriver("claude")],
    config: {
      profiles: ["~/.claude"],
      defaultProfile: "~/.claude",
      defaultMode: "auto",
      defaultSandbox: true,
      idleReleaseMinutes: 0,
      nameSessions: false,
      dataDir,
    },
    newId: () => `id-${++next}`,
    resolveRepo: (dir) => ({ repoRoot: dir, externalGitDir: null }),
  });
  await host.start();
  const start = async (cwd: string) => {
    const receipt = await host.execute({
      id: `start-${cwd}`,
      kind: "start",
      trustDirectory: true,
      issuedBy: "local",
      cwd,
      prompt: "hello",
      provider: "claude",
    });
    assertEquals(receipt.status, "succeeded", JSON.stringify(receipt));
    return receipt.sessionId!;
  };
  const me = await start(mine);
  const other = await start(theirs);
  const kid = await start(child);

  assertEquals(host.localImage(me, join(mine, "shot.png"))?.type, "image/png");
  assertEquals(host.localImage(me, join(theirs, "shot.png")), undefined);
  assertEquals(host.localImage(other, join(mine, "shot.png")), undefined);
  assertEquals(host.localImage(me, join(child, "shot.png")), undefined);
  store.updateSession(kid, { parentId: me });
  assertEquals(host.localImage(me, join(child, "shot.png"))?.type, "image/png");
  assertEquals(
    host.localImage(me, join(dataDir, "attachments", "x", "1-a.png"))?.type,
    "image/png",
  );
  assertEquals(host.localImage("no-such", join(mine, "shot.png")), undefined);

  const server = serve({
    host,
    port: 0,
    allowedLogins: [],
    assets: new PageAssets({ script: "", styles: "" }, "test-1"),
  });
  const get = async (session: string, path: string, site?: string) => {
    const response = await fetch(
      `http://127.0.0.1:${server.port}${localImageHref(session, path)}`,
      { headers: site ? { "sec-fetch-site": site } : {} },
    );
    await response.body?.cancel();
    return response;
  };
  try {
    const served = await get(me, join(mine, "shot.png"), "same-origin");
    assertEquals(served.status, 200);
    assertEquals(served.headers.get("content-type"), "image/png");
    assertEquals(served.headers.get("x-content-type-options"), "nosniff");
    assert(served.headers.get("content-security-policy")?.includes("sandbox"));
    assertEquals((await get(me, join(mine, "shot.png"))).status, 403);
    assertEquals(
      (await get(me, join(mine, "shot.png"), "cross-site")).status,
      403,
    );
    assertEquals(
      (await get(me, join(theirs, "shot.png"), "same-origin")).status,
      404,
    );
    assertEquals(
      (await get(
        me,
        `${mine}/../${theirs.split("/").at(-1)}/shot.png`,
        "same-origin",
      )).status,
      404,
    );
  } finally {
    await server.stop();
    await host.stop();
    store.close();
  }
});

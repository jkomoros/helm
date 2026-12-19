import { assert, assertEquals } from "@std/assert";
import { join } from "node:path";
import { AgentHost } from "../src/host/host.ts";
import { Store } from "../src/host/store.ts";
import {
  htmlPathsIn,
  htmlPathsInSource,
  localFileHref,
  parseLocalFileHref,
  webFileType,
  wholeHtmlPath,
} from "../src/host/html-files.ts";
import { type LocalFileScope, readLocalFile } from "../src/host/local-files.ts";
import { PageAssets } from "../src/web/assets.ts";
import { LOCAL_FILE_CSP, serve } from "../src/web/server.ts";
import { FakeDriver } from "./fake-driver.ts";

const PAGE = "<!doctype html><p>hi</p>";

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

function write(path: string, text = PAGE) {
  Deno.mkdirSync(join(path, ".."), { recursive: true });
  Deno.writeTextFileSync(path, text);
}

Deno.test("a message's absolute HTML paths are found, and nothing else", () => {
  assertEquals(
    wholeHtmlPath(" /tmp/sidepulse-preview/index.html "),
    "/tmp/sidepulse-preview/index.html",
  );
  assertEquals(wholeHtmlPath("/a/b.HTM"), "/a/b.HTM");
  assertEquals(wholeHtmlPath("a/b.html"), undefined);
  assertEquals(wholeHtmlPath("~/b.html"), undefined);
  assertEquals(wholeHtmlPath("https://example.com/b.html"), undefined);
  assertEquals(wholeHtmlPath("/a/b.html and more"), undefined);
  assertEquals(wholeHtmlPath("/a/b.html.txt"), undefined);
  assertEquals(wholeHtmlPath("/a/b.png"), undefined);

  assertEquals(
    htmlPathsIn("See /tmp/a/index.html, or (/x/y.htm). Not a/b.html."),
    ["/tmp/a/index.html", "/x/y.htm"],
  );
  assertEquals(htmlPathsIn("https://e.com/a.html"), []);

  // The host reads the source, code spans and links included.
  assertEquals(
    htmlPathsInSource(
      "Animated preview: `/tmp/sidepulse-preview/index.html` and " +
        "[it](/tmp/b/c.html); not https://e.com/d.html or ~/e.html",
    ),
    ["/tmp/sidepulse-preview/index.html", "/tmp/b/c.html"],
  );
});

Deno.test("a local file's address round-trips, and refuses what is not plain", () => {
  const href = localFileHref("s 1", "/tmp/a b/index.html");
  assertEquals(href, "/local-files/s%201/tmp/a%20b/index.html");
  assertEquals(parseLocalFileHref(href), {
    sessionId: "s 1",
    path: "/tmp/a b/index.html",
  });
  // Relative assets resolve to the same route.
  assertEquals(
    new URL("style.css", `http://h${href}`).pathname,
    "/local-files/s%201/tmp/a%20b/style.css",
  );
  for (
    const bad of [
      "/local-files/s/tmp/../etc/passwd.html",
      "/local-files/s/tmp/%2e%2e/etc/x.html",
      "/local-files/s/tmp/a%2Fb.html",
      "/local-files/s/tmp//a.html",
      "/local-files/s/tmp/./a.html",
      "/local-files/s/tmp/a%00.html",
      "/local-files/s/tmp/%E0%A4%A.html",
      "/local-files/s",
      "/local-files//tmp/a.html",
    ]
  ) assertEquals(parseLocalFileHref(bad), undefined, bad);
  assertEquals(webFileType("/a/b.js"), "text/javascript; charset=utf-8");
  assertEquals(webFileType("/a/.env"), undefined);
  assertEquals(webFileType("/a/key.pem"), undefined);
});

Deno.test("in a root, only the tree of a page the session named, links resolved", async () => {
  const root = tempDir("helm-files-root-");
  const outside = tempDir("helm-files-outside-");
  write(join(root, "site", "index.html"));
  write(join(root, "site", "app.js"), "1");
  write(join(root, "site", ".hidden", "x.js"), "1");
  write(join(root, "site", "env.js.map"), "{}");
  write(join(root, "config.js"), "window.CONFIG = 1");
  write(join(root, ".env"), "SECRET=1");
  write(join(outside, "secret.html"));
  Deno.symlinkSync(
    join(outside, "secret.html"),
    join(root, "site", "link.html"),
  );
  Deno.symlinkSync(join(root, ".env"), join(root, "site", "env.js"));
  const scope: LocalFileScope = {
    roots: [root],
    tmp: [],
    pages: new Set([
      join(root, "site", "index.html"),
      join(outside, "secret.html"),
    ]),
  };
  const read = async (path: string) => (await readLocalFile(path, scope))?.type;

  assertEquals(
    await read(join(root, "site", "index.html")),
    "text/html; charset=utf-8",
  );
  assertEquals(
    await read(join(root, "site", "app.js")),
    "text/javascript; charset=utf-8",
  );
  assertEquals(
    await read(join(root, "site", "env.js.map")),
    "application/json",
  );
  // Beside the named page's directory, not in it: the rest of the repo.
  assertEquals(await read(join(root, "config.js")), undefined);
  assertEquals(await read(join(root, ".env")), undefined);
  // A dot-segment, even inside the tree.
  assertEquals(await read(join(root, "site", ".hidden", "x.js")), undefined);
  // Named, but outside every root and not in a temporary directory.
  assertEquals(await read(join(outside, "secret.html")), undefined);
  // Out of the tree through a link, or to a file of another kind.
  assertEquals(await read(join(root, "site", "link.html")), undefined);
  assertEquals(await read(join(root, "site", "env.js")), undefined);
  // Traversal, even where it would land back inside.
  assertEquals(await read(`${root}/site/../site/index.html`), undefined);
  assertEquals(await read("site/index.html"), undefined);
  assertEquals(await read(join(root, "site")), undefined);
  // Named by no message.
  assertEquals(
    await readLocalFile(join(root, "site", "index.html"), {
      ...scope,
      pages: new Set(),
    }),
    undefined,
  );
  // Too big.
  assertEquals(
    await readLocalFile(join(root, "site", "app.js"), scope, 0),
    undefined,
  );
});

Deno.test("under a temporary directory, only the tree of a named page, never all of it", async () => {
  const tmp = tempDir("helm-files-tmp-");
  write(join(tmp, "demo", "index.html"));
  write(join(tmp, "demo", "css", "s.css"), "p{}");
  write(join(tmp, "demo", "deep", "other.html"));
  write(join(tmp, "loose.html"));
  write(join(tmp, "unnamed.html"));
  write(join(tmp, "elsewhere", "x.html"));
  Deno.symlinkSync(
    join(tmp, "elsewhere", "x.html"),
    join(tmp, "demo", "x.html"),
  );
  // A directory that is a link to the temporary directory itself.
  Deno.symlinkSync(tmp, join(tmp, "squat"));
  const said = [
    `Animated preview: \`${tmp}/demo/index.html\``,
    `Also ${tmp}/loose.html.`,
    `And ${tmp}/squat/index.html`,
  ];
  const scope: LocalFileScope = {
    roots: [],
    tmp: [tmp],
    pages: new Set(said.flatMap(htmlPathsInSource)),
  };
  const read = async (path: string) => (await readLocalFile(path, scope))?.type;

  assert(await read(join(tmp, "demo", "index.html")));
  assert(await read(join(tmp, "demo", "css", "s.css")));
  assert(await read(join(tmp, "demo", "deep", "other.html")));
  assert(await read(join(tmp, "loose.html")));
  // Right in the temporary directory, a page named only opens itself.
  assertEquals(await read(join(tmp, "unnamed.html")), undefined);
  assertEquals(await read(join(tmp, "elsewhere", "x.html")), undefined);
  // A link out of the named tree, even to elsewhere in the tmp directory.
  assertEquals(await read(join(tmp, "demo", "x.html")), undefined);
  // A named directory that links back to the whole temporary directory.
  assertEquals(await read(join(tmp, "squat", "unnamed.html")), undefined);
  assertEquals(await read(join(tmp, "squat", "demo", "index.html")), undefined);
});

Deno.test("the route serves a session's page sandboxed, and nothing else", async () => {
  const mine = tempDir("helm-files-mine-");
  const theirs = tempDir("helm-files-theirs-");
  write(join(mine, "p", "index.html"));
  write(join(mine, "p", "app.js"), "1");
  write(join(theirs, "index.html"));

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
    cwd: mine,
    prompt: "hello",
    provider: "claude",
  });
  const me = receipt.sessionId!;
  store.appendEvent(me, {
    source: "provider",
    kind: "assistant",
    role: "assistant",
    text: `See ${join(mine, "p", "index.html")}`,
    toolName: null,
    toolUseId: null,
    parentToolUseId: null,
    native: {},
  });

  const server = serve({
    host,
    port: 0,
    allowedLogins: ["alice@example.com"],
    assets: new PageAssets({ script: "", styles: "" }, "test-1"),
  });
  const get = async (path: string, headers: Record<string, string> = {}) => {
    const response = await fetch(`http://127.0.0.1:${server.port}${path}`, {
      headers,
    });
    const body = await response.text();
    return { response, body };
  };
  try {
    const page = await get(localFileHref(me, join(mine, "p", "index.html")));
    assertEquals(page.response.status, 200);
    assertEquals(page.body, PAGE);
    assertEquals(
      page.response.headers.get("content-type"),
      "text/html; charset=utf-8",
    );
    assertEquals(
      page.response.headers.get("x-content-type-options"),
      "nosniff",
    );
    assertEquals(
      page.response.headers.get("content-security-policy"),
      LOCAL_FILE_CSP,
    );
    assertEquals(
      LOCAL_FILE_CSP,
      "sandbox allow-scripts",
    );
    assertEquals(page.response.headers.get("referrer-policy"), "no-referrer");

    const script = await get(localFileHref(me, join(mine, "p", "app.js")));
    assertEquals(script.response.status, 200);
    assertEquals(
      script.response.headers.get("content-security-policy"),
      LOCAL_FILE_CSP,
    );

    // Another session's directory, an unknown session, traversal.
    assertEquals(
      (await get(localFileHref(me, join(theirs, "index.html")))).response
        .status,
      404,
    );
    assertEquals(
      (await get(localFileHref("nobody", join(mine, "p", "index.html"))))
        .response.status,
      404,
    );
    assertEquals(
      (await get(
        // The URL parser folds the dots, landing in the other directory.
        `${localFileHref(me, mine)}/%2e%2e/${
          theirs.split("/").at(-1)
        }/index.html`,
      )).response.status,
      404,
    );
    // authorize() first: proxied with no login, or a login not allowed.
    const href = localFileHref(me, join(mine, "p", "index.html"));
    assertEquals(
      (await get(href, { "x-forwarded-for": "100.64.0.9" })).response.status,
      403,
    );
    assertEquals(
      (await get(href, { "tailscale-user-login": "mallory@example.com" }))
        .response.status,
      403,
    );
    assertEquals(
      (await get(href, { "tailscale-user-login": "alice@example.com" }))
        .response.status,
      200,
    );
    const post = await fetch(`http://127.0.0.1:${server.port}${href}`, {
      method: "POST",
    });
    await post.body?.cancel();
    assertEquals(post.status, 405);
  } finally {
    await server.stop();
    await host.stop();
  }
});

Deno.test("a session's /tmp page opens once its own message names it", async () => {
  const store = new Store(":memory:");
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
    },
    newId: () => "s1",
    resolveRepo: (dir) => ({ repoRoot: dir, externalGitDir: null }),
  });
  await host.start();
  const cwd = tempDir("helm-files-cwd-");
  await host.execute({
    id: "start",
    kind: "start",
    trustDirectory: true,
    issuedBy: "local",
    cwd,
    prompt: "hello",
    provider: "claude",
  });
  const dir = Deno.makeTempDirSync({ dir: "/tmp", prefix: "helm-files-" });
  try {
    write(join(dir, "index.html"));
    const page = join(dir, "index.html");
    assertEquals(await host.localFile("s1", page), undefined);
    store.appendEvent("s1", {
      source: "provider",
      kind: "assistant",
      role: "assistant",
      text: `Animated preview: \`${page}\``,
      toolName: null,
      toolUseId: null,
      parentToolUseId: null,
      native: {},
    });
    assertEquals(
      (await host.localFile("s1", page))?.type,
      "text/html; charset=utf-8",
    );
  } finally {
    Deno.removeSync(dir, { recursive: true });
    await host.stop();
  }
});

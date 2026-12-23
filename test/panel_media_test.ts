// A panel's page shows media of its session's by path: a video too big to
// inline, served in ranges, to that panel alone (docs/agent-panels.md,
// step 6).
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { join } from "node:path";
import { AgentHost } from "../src/host/host.ts";
import { openPanelMedia, sniffMedia } from "../src/host/panel-media.ts";
import { Store } from "../src/host/store.ts";
import { PageAssets } from "../src/web/assets.ts";
import {
  byteRange,
  MEDIA_CAP_MS,
  mediaCapHolds,
  mediaKey,
  mintMediaCap,
  panelMediaSources,
} from "../src/web/panel-media.ts";
import { panelCsp, panelPage } from "../src/web/panel-page.ts";
import { serve } from "../src/web/server.ts";
import { FakeDriver } from "./fake-driver.ts";

const bytes = (...parts: (string | number[])[]) =>
  new Uint8Array(
    parts.flatMap((part) =>
      typeof part === "string"
        ? [...part].map((char) => char.charCodeAt(0))
        : part
    ),
  );

/** The start of an MP4, then `size` bytes that count up, to tell ranges by. */
function mp4(size: number): Uint8Array {
  const head = bytes([0, 0, 0, 24], "ftypisom", [0, 0, 2, 0], "isomiso2");
  const data = new Uint8Array(size);
  for (let index = 0; index < size; index++) data[index] = index % 251;
  data.set(head);
  return data;
}

const PNG = bytes([0x89], "PNG\r\n", [0x1a, 0x0a], "\0\0\0\rIHDR\0\0\0\x01");

Deno.test("media is known by its own bytes, never by its name alone", () => {
  const type = (head: Uint8Array, name: string) => sniffMedia(head, name);
  assertEquals(type(mp4(64), "take.mp4"), "video/mp4");
  assertEquals(type(mp4(64), "take.m4a"), "audio/mp4");
  assertEquals(type(mp4(64), "anything.txt"), "video/mp4");
  assertEquals(
    type(bytes([0, 0, 0, 20], "ftypqt  ", "\0\0\0\0"), "a.mov"),
    "video/quicktime",
  );
  assertEquals(
    type(bytes([0, 0, 0, 28], "ftypavif", "\0\0\0\0"), "a.avif"),
    "image/avif",
  );
  assertEquals(type(PNG, "a.png"), "image/png");
  assertEquals(
    type(bytes([0xff, 0xd8, 0xff, 0xe0], "\0\x10JFIF\0\x01\x01"), "a"),
    "image/jpeg",
  );
  assertEquals(type(bytes("GIF89a", "\x01\0\x01\0\0\0"), "a.gif"), "image/gif");
  assertEquals(type(bytes("RIFF", "\0\0\0\0", "WEBPVP8 "), "a"), "image/webp");
  assertEquals(type(bytes("RIFF", "\0\0\0\0", "WAVEfmt "), "a"), "audio/wav");
  assertEquals(
    type(bytes([0x1a, 0x45, 0xdf, 0xa3], "\0\0\0\0\0\0\0\0"), "a.webm"),
    "video/webm",
  );
  assertEquals(type(bytes("OggS", "\0\0\0\0\0\0\0\0"), "a.ogg"), "audio/ogg");
  assertEquals(type(bytes("fLaC", "\0\0\0\0\0\0\0\0"), "a"), "audio/flac");
  assertEquals(type(bytes("ID3", "\x04\0\0\0\0\0\0\0\0"), "a"), "audio/mpeg");
  // Frame sync alone is two bytes: only with the name.
  const sync = bytes([0xff, 0xfb, 0x90, 0], "\0\0\0\0\0\0\0\0");
  assertEquals(type(sync, "a.mp3"), "audio/mpeg");
  assertEquals(type(sync, "a.mp4"), undefined);
  // Nothing that could run, whatever it is named.
  for (
    const text of [
      '<svg xmlns="http://www.w3.org/2000/svg"><script>1</script></svg>',
      "<!doctype html><script>alert(1)</script>",
      '<?xml version="1.0"?><svg></svg>',
      "SECRET=abcdefghijklmnop",
      "%PDF-1.7 abcdefghijkl",
    ]
  ) {
    for (const name of ["a.mp4", "a.png", "a.svg", "a.mp3", "a.mov"]) {
      assertEquals(type(bytes(text), name), undefined, `${text} as ${name}`);
    }
  }
  // Too short to say.
  assertEquals(type(bytes("GIF89a"), "a.gif"), undefined);
});

Deno.test("a media file is opened only inside the session's directories, links resolved", async () => {
  const base = await Deno.realPath(
    await Deno.makeTempDir({ prefix: "helm-media-" }),
  );
  const repo = join(base, "repo");
  const cwd = join(repo, "work");
  const outside = join(base, "outside");
  await Deno.mkdir(join(cwd, "renders"), { recursive: true });
  await Deno.mkdir(outside);
  await Deno.writeFile(join(cwd, "renders/take.mp4"), mp4(100));
  await Deno.writeFile(join(repo, "poster.png"), PNG);
  await Deno.writeFile(join(outside, "secret.mp4"), mp4(100));
  await Deno.writeTextFile(join(cwd, "page.mp4"), "<!doctype html><p>x</p>");
  await Deno.writeTextFile(join(cwd, "drawing.svg"), "<svg></svg>      ");
  await Deno.symlink(join(outside, "secret.mp4"), join(cwd, "link.mp4"));
  await Deno.symlink(outside, join(cwd, "linked"));
  await Deno.symlink(join(cwd, "renders/take.mp4"), join(cwd, "same.mp4"));
  const open = async (path: string, roots = [cwd, repo]) => {
    const media = await openPanelMedia(path, cwd, roots);
    media?.file.close();
    return media && { type: media.type, size: media.size };
  };
  const take = { type: "video/mp4", size: 100 };
  // By a path from where the session works, or a whole one.
  assertEquals(await open("renders/take.mp4"), take);
  assertEquals(await open("./renders/../renders/take.mp4"), take);
  assertEquals(await open(join(cwd, "renders/take.mp4")), take);
  // Its repository, above where it works.
  assertEquals(await open("../poster.png"), {
    type: "image/png",
    size: PNG.length,
  });
  assertEquals(await open("../poster.png", [cwd]), undefined);
  // A link that stays inside is followed; one that leads out is not.
  assertEquals(await open("same.mp4"), take);
  assertEquals(await open("link.mp4"), undefined);
  assertEquals(await open("linked/secret.mp4"), undefined);
  // Out by `..`, or by a whole path: missing and forbidden answer alike.
  assertEquals(await open("../../outside/secret.mp4"), undefined);
  assertEquals(await open(join(outside, "secret.mp4")), undefined);
  assertEquals(await open(join(outside, "nothing.mp4")), undefined);
  assertEquals(await open("nothing.mp4"), undefined);
  // Inside, and not media.
  assertEquals(await open("page.mp4"), undefined);
  assertEquals(await open("drawing.svg"), undefined);
  assertEquals(await open("renders"), undefined);
  assertEquals(await open(""), undefined);
  assertEquals(await open("take\0.mp4"), undefined);
  await Deno.remove(base, { recursive: true });
});

Deno.test("a capability is for one panel, from one helm, for a day", () => {
  const key = mediaKey("a".repeat(64));
  const now = Date.parse("2026-01-01T00:00:00Z");
  const cap = mintMediaCap(key, "p1", now);
  assert(mediaCapHolds(key, "p1", cap, now));
  assert(mediaCapHolds(key, "p1", cap, now + MEDIA_CAP_MS - 1));
  assert(!mediaCapHolds(key, "p1", cap, now + MEDIA_CAP_MS));
  assert(!mediaCapHolds(key, "p2", cap, now));
  // The same local key gives the same key after a restart; another does not.
  assert(mediaCapHolds(mediaKey("a".repeat(64)), "p1", cap, now));
  assert(!mediaCapHolds(mediaKey("b".repeat(64)), "p1", cap, now));
  assert(!mediaCapHolds(mediaKey(undefined), "p1", cap, now));
  // A later end cannot be written in.
  const [, mac] = cap.split(".");
  const later = `${(now + 10 * MEDIA_CAP_MS).toString(36)}.${mac}`;
  assert(!mediaCapHolds(key, "p1", later, now));
  for (const bad of ["", ".", cap.slice(0, -1), `${cap}x`, "zz.zz"]) {
    assert(!mediaCapHolds(key, "p1", bad, now), bad);
  }
});

Deno.test("a Range header names bytes, or is not followed", () => {
  assertEquals(byteRange(null, 100), "whole");
  assertEquals(byteRange("bytes=0-", 100), { start: 0, end: 99 });
  assertEquals(byteRange("bytes=0-1", 100), { start: 0, end: 1 });
  assertEquals(byteRange("bytes=10-19", 100), { start: 10, end: 19 });
  assertEquals(byteRange("bytes=90-500", 100), { start: 90, end: 99 });
  assertEquals(byteRange("bytes=-10", 100), { start: 90, end: 99 });
  assertEquals(byteRange("bytes=-500", 100), { start: 0, end: 99 });
  assertEquals(byteRange("bytes=100-", 100), "none");
  assertEquals(byteRange("bytes=-0", 100), "none");
  assertEquals(byteRange("bytes=5-2", 100), "whole");
  assertEquals(byteRange("bytes=0-1,5-6", 100), "whole");
  assertEquals(byteRange("items=0-1", 100), "whole");
  assertEquals(byteRange("bytes=-", 100), "whole");
});

Deno.test("a panel's policy lets in its own media and nothing else of helm's", () => {
  const headers = new Headers({ host: "127.0.0.1:8787" });
  const sources = panelMediaSources("p1", headers);
  assertEquals(
    sources,
    "http://127.0.0.1:8787/panel-media/p1/ https://127.0.0.1:8787/panel-media/p1/",
  );
  const policy = panelCsp(sources);
  assertStringIncludes(policy, `img-src data: blob: ${sources};`);
  assertStringIncludes(policy, `media-src data: blob: ${sources};`);
  assertStringIncludes(policy, "default-src 'none'");
  assert(!policy.includes("connect-src"));
  assert(!policy.includes("'self';"));
  assert(!policy.includes("allow-same-origin"));
  // Behind a proxy, the name the browser used too.
  assertStringIncludes(
    panelMediaSources(
      "p1",
      new Headers({
        host: "127.0.0.1:8787",
        "x-forwarded-host": "mac.example.ts.net",
      }),
    ),
    "https://mac.example.ts.net/panel-media/p1/",
  );
  // Nothing that could add to the policy is echoed into it.
  assertEquals(panelMediaSources("p1; script-src *", headers), "");
  assertEquals(
    panelMediaSources("p1", new Headers({ host: "a; script-src *" })),
    "",
  );
  // The page is told where to ask; one with no media is told nothing.
  const page = panelPage("<p>hi</p>", {
    base: "/panel-media/p1/cap</script>",
    refreshMs: 5,
  });
  assertStringIncludes(
    page,
    'const media = {"base":"/panel-media/p1/cap\\u003c/script>","refreshMs":5};',
  );
  assertStringIncludes(panelPage("<p>hi</p>"), "const media = null;");
  assertStringIncludes(page, 'customElements.define("helm-media"');
});

/** A helm with a server, whose session works in `dir`. */
async function rig(store: Store, clock: { now: number }) {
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
    now: () => clock.now,
    assets: new PageAssets({ script: "", styles: "" }, "test-1"),
  });
  const base = `http://127.0.0.1:${server.port}`;
  return {
    host,
    driver,
    base,
    /** The media address the panel's page is given, less the `?path=`. */
    async mediaBase(panel: string) {
      const response = await fetch(`${base}/panel/${panel}`, {
        headers: { "sec-fetch-site": "same-origin" },
      });
      const text = await response.text();
      assertEquals(response.status, 200, text);
      const found = /const media = (\{.*?\});/.exec(text);
      return {
        base: JSON.parse(found![1]).base as string,
        policy: response.headers.get("content-security-policy")!,
      };
    },
    async stop() {
      await server.stop();
      await host.stop();
    },
  };
}

Deno.test("a panel's page plays its session's media in ranges, with its capability, across a restart", async () => {
  const dir = await Deno.realPath(
    await Deno.makeTempDir({ prefix: "helm-media-" }),
  );
  const elsewhere = await Deno.realPath(
    await Deno.makeTempDir({ prefix: "helm-media-out-" }),
  );
  const video = mp4(1000);
  await Deno.mkdir(join(dir, "renders"));
  await Deno.writeFile(join(dir, "renders/take a.mp4"), video);
  await Deno.writeTextFile(join(dir, "notes.mp4"), "<script>alert(1)</script>");
  await Deno.writeFile(join(elsewhere, "other.mp4"), video);

  const store = new Store(":memory:");
  const clock = { now: Date.parse("2026-01-01T00:00:00Z") };
  let r = await rig(store, clock);
  const start = async (cwd: string) =>
    (await r.host.execute({
      id: crypto.randomUUID(),
      kind: "start",
      trustDirectory: true,
      issuedBy: "local",
      cwd,
      prompt: "hi",
    })).sessionId!;
  const id = await start(dir);
  const other = await start(elsewhere);
  const open = async (session: string, src = "renders/take a.mp4") => {
    const opened = await r.driver.tool(session, "open_panel", {
      title: "Pick a take",
      html: `<helm-media name='cut' src='${src}'></helm-media>`,
    });
    assertEquals(opened.isError, false, opened.text);
    return /id (\S+)\./.exec(opened.text)![1];
  };
  const panel = await open(id);
  const otherPanel = await open(other, "other.mp4");

  const { base: mediaBase, policy } = await r.mediaBase(panel);
  assert(mediaBase.startsWith(`/panel-media/${panel}/`), mediaBase);
  // The policy names this panel's media at this host, and no more of helm.
  const origin = new URL(r.base).host;
  assertStringIncludes(
    policy,
    `media-src data: blob: http://${origin}/panel-media/${panel}/ `,
  );
  assertStringIncludes(policy, "default-src 'none'");
  // A script may ask how old a file is, at this panel's own info route, and
  // nowhere else.
  assertStringIncludes(
    policy,
    `connect-src http://${origin}/panel-info/${panel}/ ` +
      `https://${origin}/panel-info/${panel}/; `,
  );

  const get = (url: string, headers: Record<string, string> = {}) =>
    fetch(`${r.base}${url}`, { headers });
  const at = (base: string, path: string) =>
    `${base}?path=${encodeURIComponent(path)}`;
  const gone = async (url: string, headers: Record<string, string> = {}) => {
    const response = await get(url, headers);
    assertEquals(response.status, 404, url);
    assertEquals(await response.text(), "Not found");
  };

  // The whole file, as any page in an opaque origin would ask: no word of
  // where it comes from, and no credentials.
  const whole = await get(at(mediaBase, "renders/take a.mp4"), {
    "sec-fetch-site": "cross-site",
  });
  assertEquals(whole.status, 200);
  assertEquals(whole.headers.get("content-type"), "video/mp4");
  assertEquals(whole.headers.get("content-length"), "1000");
  assertEquals(whole.headers.get("accept-ranges"), "bytes");
  assertEquals(whole.headers.get("x-content-type-options"), "nosniff");
  // A page may show it; its script may not read it.
  assertEquals(whole.headers.get("access-control-allow-origin"), null);
  assertEquals(new Uint8Array(await whole.arrayBuffer()), video);
  // When it was written, so a page can tell a live feed from a dead one;
  // a browser asking again for the same file is told it has not changed.
  const written = (await Deno.stat(join(dir, "renders/take a.mp4"))).mtime!
    .getTime();
  assertEquals(whole.headers.get("x-helm-mtime"), String(written));
  assertEquals(
    whole.headers.get("last-modified"),
    new Date(written).toUTCString(),
  );
  assertEquals(whole.headers.get("cache-control"), "private, no-cache");
  const tag = whole.headers.get("etag")!;
  assert(tag.startsWith('W/"'), tag);
  const again = await get(at(mediaBase, "renders/take a.mp4"), {
    "if-none-match": tag,
  });
  assertEquals(again.status, 304);
  assertEquals(await again.text(), "");
  const changed = await get(at(mediaBase, "renders/take a.mp4"), {
    "if-none-match": 'W/"nope"',
  });
  assertEquals(changed.status, 200);
  await changed.body?.cancel();

  // How old it is, by helm's clock, and never its bytes: the page's script
  // may read that much.
  const infoBase = mediaBase.replace("/panel-media/", "/panel-info/");
  const info = await get(at(infoBase, "renders/take a.mp4"), {
    "sec-fetch-site": "cross-site",
  });
  assertEquals(info.status, 200);
  assertEquals(info.headers.get("access-control-allow-origin"), "null");
  assertEquals(info.headers.get("cache-control"), "no-store");
  assertEquals(await info.json(), {
    mtime: written,
    size: 1000,
    now: clock.now,
  });
  // Rewritten, it says so.
  const rewritten = new Date(written + 90_000);
  await Deno.utime(join(dir, "renders/take a.mp4"), rewritten, rewritten);
  const fresher = await get(at(infoBase, "renders/take a.mp4"));
  assertEquals((await fresher.json()).mtime, rewritten.getTime());
  // The same refusals as for the file itself, in one answer.
  await gone(at(infoBase, "renders/nothing.mp4"));
  await gone(at(infoBase, join(elsewhere, "other.mp4")));
  await gone(at(infoBase, "notes.mp4"));
  await gone(at(`/panel-info/${panel}/nope`, "renders/take a.mp4"));
  await gone(
    at(`/panel-info/${otherPanel}/${mediaBase.split("/").at(-1)}`, "other.mp4"),
  );

  // Ranges, as a player seeking asks.
  const range = async (value: string) => {
    const response = await get(at(mediaBase, "renders/take a.mp4"), {
      range: value,
    });
    return {
      status: response.status,
      range: response.headers.get("content-range"),
      length: response.headers.get("content-length"),
      body: new Uint8Array(await response.arrayBuffer()),
    };
  };
  assertEquals(await range("bytes=0-1"), {
    status: 206,
    range: "bytes 0-1/1000",
    length: "2",
    body: video.slice(0, 2),
  });
  assertEquals(await range("bytes=500-"), {
    status: 206,
    range: "bytes 500-999/1000",
    length: "500",
    body: video.slice(500),
  });
  assertEquals(await range("bytes=-100"), {
    status: 206,
    range: "bytes 900-999/1000",
    length: "100",
    body: video.slice(900),
  });
  const past = await range("bytes=1000-");
  assertEquals(past.status, 416);
  assertEquals(past.range, "bytes */1000");

  // Missing, forbidden and not media: one answer.
  await gone(at(mediaBase, "renders/nothing.mp4"));
  await gone(at(mediaBase, join(elsewhere, "other.mp4")));
  await gone(at(mediaBase, "../" + elsewhere.split("/").at(-1) + "/other.mp4"));
  await gone(at(mediaBase, join(elsewhere, "nothing.mp4")));
  await gone(at(mediaBase, "notes.mp4"));
  await gone(mediaBase);

  // Without the capability, with a wrong one, or with another panel's:
  // the same answer, though the request itself is authorized.
  await gone(at(`/panel-media/${panel}`, "renders/take a.mp4"));
  await gone(at(`/panel-media/${panel}/`, "renders/take a.mp4"));
  await gone(at(`/panel-media/${panel}/nope`, "renders/take a.mp4"));
  await gone(at(`${mediaBase.slice(0, -1)}x`, "renders/take a.mp4"), {
    "sec-fetch-site": "same-origin",
  });
  const cap = mediaBase.split("/").at(-1)!;
  await gone(at(`/panel-media/${otherPanel}/${cap}`, "other.mp4"));
  // Another panel's own capability reads its own session's files only.
  const { base: otherBase } = await r.mediaBase(otherPanel);
  const own = await get(at(otherBase, "other.mp4"));
  assertEquals(own.status, 200);
  await own.body?.cancel();
  await gone(at(otherBase, join(dir, "renders/take a.mp4")));
  // And a request that is not authorized is refused before any of it.
  const proxied = await get(at(mediaBase, "renders/take a.mp4"), {
    "x-forwarded-for": "203.0.113.5",
  });
  assertEquals(proxied.status, 403);
  await proxied.body?.cancel();
  const tailnet = await get(at(mediaBase, "renders/take a.mp4"), {
    "tailscale-user-login": "alice@example.com",
    "x-forwarded-for": "100.64.0.2",
  });
  assertEquals(tailnet.status, 200);
  await tailnet.body?.cancel();

  // helm restarts; the session's process is not started again. The address
  // the open page holds still plays, and a reloaded page is given a new one.
  await r.stop();
  clock.now += 60 * 60 * 1000;
  r = await rig(store, clock);
  assertEquals(r.driver.calls, []);
  const after = await get(at(mediaBase, "renders/take a.mp4"), {
    range: "bytes=10-19",
  });
  assertEquals(after.status, 206);
  assertEquals(new Uint8Array(await after.arrayBuffer()), video.slice(10, 20));
  const { base: fresh } = await r.mediaBase(panel);
  assert(fresh !== mediaBase);

  // A day after it was minted the first ends; the newer still holds.
  clock.now += MEDIA_CAP_MS - 60 * 60 * 1000;
  await gone(at(mediaBase, "renders/take a.mp4"));
  const later = await get(at(fresh, "renders/take a.mp4"));
  assertEquals(later.status, 200);
  await later.body?.cancel();

  // Once the panel is closed, its capability reads nothing.
  const closed = await r.host.execute({
    id: crypto.randomUUID(),
    kind: "panel-close",
    issuedBy: "local",
    sessionId: id,
    panelId: panel,
  });
  assertEquals(closed.status, "succeeded", JSON.stringify(closed));
  await gone(at(fresh, "renders/take a.mp4"));

  await r.stop();
  store.close();
  await Deno.remove(dir, { recursive: true });
  await Deno.remove(elsewhere, { recursive: true });
});

Deno.test("a waiting panel's page is given its media too", async () => {
  const dir = await Deno.realPath(
    await Deno.makeTempDir({ prefix: "helm-media-" }),
  );
  await Deno.writeFile(join(dir, "poster.png"), PNG);
  const store = new Store(":memory:");
  const r = await rig(store, { now: Date.now() });
  const id = (await r.host.execute({
    id: "s",
    kind: "start",
    trustDirectory: true,
    issuedBy: "local",
    cwd: dir,
    prompt: "hi",
  })).sessionId!;
  const call = r.driver.tool(id, "show_panel", {
    title: "Pick",
    html: "<img id=p><script>p.src = helm.media('poster.png')</script>",
  });
  // helm looks at the media the page names before it holds it.
  while (!r.host.pendingHeldActs().length) {
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
  const [act] = r.host.pendingHeldActs();
  const { base } = await r.mediaBase(act.id);
  const url = `${r.base}${base}?path=poster.png`;
  const shown = await fetch(url);
  assertEquals(shown.status, 200);
  assertEquals(shown.headers.get("content-type"), "image/png");
  assertEquals(new Uint8Array(await shown.arrayBuffer()), PNG);
  // Once answered, the same address reads nothing.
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

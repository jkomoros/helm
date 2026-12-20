// deno-lint-ignore-file no-explicit-any -- browsers' replies are untyped JSON
/**
 * Checks helm's panels in WebKit as well as Chrome (docs/agent-panels.md,
 * "Safari and phones"): video in a sandboxed frame, the home and its pages,
 * a page that refreshes itself when its file changes, and the question's
 * sheet with helm's one Send. The scenarios run inside helm's page
 * (scripts/panel-webkit-driver.ts, put after the page's own script), so any
 * browser that can open an address runs them:
 *
 *   chrome     a headless Chrome, at a desktop's and a phone's size
 *   webkit     the system's WebKit in a window (scripts/webkit-runner.swift,
 *              built with swiftc), at both sizes
 *   simulator  Safari in an iOS Simulator (Xcode's `simctl`); $SIM names the
 *              device, else "iPhone 17". It is booted if it is not, and shut
 *              down again if this script booted it.
 *   touch      the same Safari under real fingers: an XCUITest (built with
 *              xcodebuild in a temporary directory) taps Answer, types in
 *              helm's box with the soft keyboard and turns the phone, while
 *              the page watches that helm's box and Send stay on screen
 *   safari     Safari itself, by safaridriver: needs "Allow remote
 *              automation" in Safari's Developer settings
 *
 *   deno run -A scripts/panel-webkit-check.ts <browser>[,<browser>…] [shotDir]
 *
 * Each runs twice: on loopback, and by a name that is not loopback's, as
 * behind `tailscale serve` (a proxy of this script's adds the headers
 * Tailscale would, and the page is asked for as helm-check.localhost);
 * $VIA=loopback or tailnet runs one. $SIZE=desktop or phone runs one size.
 * Every run has a throwaway host of its own, with a fake provider (no
 * agent, no quota). The videos are made with ffmpeg. Exits 1 on a failure.
 */

import http from "node:http";
import type { Socket } from "node:net";
import { join } from "node:path";
import { AgentHost } from "../src/host/host.ts";
import { Store } from "../src/host/store.ts";
import { buildPage, PageAssets } from "../src/web/assets.ts";
import { loadLocalKey } from "../src/web/auth.ts";
import { bundleClient } from "../src/web/bundle.ts";
import { serve } from "../src/web/server.ts";
import { claudeEvents, FakeDriver } from "../test/fake-driver.ts";

const browsers = (Deno.args[0] ?? "").split(",").filter(Boolean);
const shots = Deno.args[1];
const KINDS = ["chrome", "webkit", "simulator", "touch", "safari"];
if (browsers.length === 0 || browsers.some((each) => !KINDS.includes(each))) {
  console.error(
    `usage: panel-webkit-check.ts <${KINDS.join("|")}>[,…] [shotDir]`,
  );
  Deno.exit(2);
}
if (shots) await Deno.mkdir(shots, { recursive: true });
const codeDir = join(import.meta.dirname!, "..");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const LOGIN = "alice@example.com";
const TAILNET = "helm-check.localhost";
const SIZES = { desktop: [1200, 900], phone: [390, 844] } as const;
type Size = keyof typeof SIZES;
type Via = "loopback" | "tailnet";

async function run(
  command: string,
  args: string[],
): Promise<{ ok: boolean; out: string }> {
  const { success, stdout, stderr } = await new Deno.Command(command, {
    args,
    stdout: "piped",
    stderr: "piped",
  }).output();
  const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
  return { ok: success, out: text(stdout) + text(stderr) };
}

// The page's script with the driver after it, built once.
const files = await buildPage(codeDir);
// In a function of its own: its names are not the page's.
files.script += `\n(() => {\n${await bundleClient(
  join(codeDir, "scripts/panel-webkit-driver.ts"),
)}\n})();`;

// The media, made once: two takes in H.264, and one in a format no current
// browser plays (Theora in Ogg).
const mediaDir = await Deno.makeTempDir({ prefix: "helm-webkit-media-" });
async function film(name: string, source: string, codec: string[]) {
  const made = await run("ffmpeg", [
    "-y",
    "-f",
    "lavfi",
    "-i",
    `${source}=duration=10:size=640x360:rate=30`,
    ...codec,
    join(mediaDir, name),
  ]);
  if (!made.ok) throw new Error(made.out);
}
const H264 = [
  "-c:v",
  "libx264",
  "-pix_fmt",
  "yuv420p",
  "-b:v",
  "2M",
  "-movflags",
  "+faststart",
];
await film("take_a.mp4", "testsrc", H264);
await film("take_b.mp4", "testsrc2", H264);
await film("old.ogv", "testsrc", ["-c:v", "libtheora", "-b:v", "1M"]);

/** What every page of the site says to the check, and does at its word. */
const REPORT = `<script>
const say = (event, extra) => parent.postMessage({ check: {
  event, path: location.pathname, search: location.search, hash: location.hash,
  origin, marker: document.getElementById("marker")?.textContent, ...extra,
} }, "*");
helm.on("state", (saved) => say("state", { state: saved }));
helm.on("data", (value) => say("data", { data: value }));
const acts = {
  click: (selector) => document.querySelector(selector).click(),
  go: (to) => helm.go(to),
  save: (value) => helm.save(value),
  self: (to) => { location.href = to; },
  busy: (on) => helm.busy(on),
  focus: (selector) => {
    document.querySelector(selector).focus();
    setTimeout(() => say("focused", {
      active: document.activeElement === document.querySelector(selector),
    }), 100);
  },
  blur: (selector) => document.querySelector(selector).blur(),
  type: ([selector, text]) => {
    const field = document.querySelector(selector);
    field.value = text;
    field.dispatchEvent(new Event("input", { bubbles: true }));
  },
  scroll: () => {
    scrollTo(0, 100000);
    setTimeout(() => say("scrolled", {
      y: scrollY, height: document.documentElement.scrollHeight,
      inner: innerHeight,
    }), 200);
  },
  top: () => scrollTo(0, 0),
  values: () => say("values", { values: helmCollect() }),
};
addEventListener("message", (event) => {
  const ask = event.source === parent && event.data && event.data.checkAct;
  if (ask) acts[ask](event.data.arg);
});
</script>`;
const BODIES: Record<string, string> = {
  "home.html": `<p>A project's plan.</p>
    <a id="two" href="docs/part-2.html?v=3">Part 2</a>
    <p><input id="field" placeholder="A note"></p>`,
  "docs/part-2.html": `<a id="three" href="part-3.html">Part 3</a>
    <a id="up" href="../home.html">Home</a>`,
  "docs/part-3.html": `<a id="out" href="../../beside.html">Out of the root</a>
    <a id="within" href="#marker">Within the page</a>`,
};
const sitePage = (path: string, marker: string) =>
  `<!doctype html><title>${marker}</title>
<style>body { font: 14px system-ui; color: var(--text); margin: 12px; }</style>
<h1 id="marker">${marker}</h1>${BODIES[path]}${REPORT}`;

const QUESTION = `<style>
  .tall { height: 900px; border-left: 2px dashed var(--line); margin: 8px; }
</style>
<p id="marker">Which take opens the film?</p>
<helm-choices name="pick"
  options='["Take A","Take B","Another round"]'></helm-choices>
<textarea name="why" placeholder="Why?"></textarea>
<div class="tall"></div>
<helm-send label="Use this take"></helm-send>${REPORT}`;

const mediaPage = (outside: string) =>
  `<p id="marker">Which take? Comment at a timecode.</p>
<helm-choices name="take" options='[
  {"id":"a","label":"Take A","media":"renders/take_a.mp4"},
  {"id":"b","label":"Take B","media":"renders/take_b.mp4"}]'></helm-choices>
<helm-media name="cut" src="renders/take_a.mp4"></helm-media>
<div id="bad"><helm-media src="renders/old.ogv"></helm-media></div>
<input name="note" placeholder="Note at this timecode" value="too dark here">
<helm-send label="Send comment"></helm-send>
<script>
const state = { event: "media", origin, reloaded: false };
helm.on("state", (saved) => { state.reloaded = saved !== null; });
const video = document.querySelector("helm-media[name=cut] video");
state.inline = video.hasAttribute("playsinline") && video.controls;
state.can = Object.fromEntries([
  'video/mp4; codecs="avc1.42E01E"', 'video/mp4; codecs="hvc1"',
  'video/webm; codecs="vp9"', 'video/ogg; codecs="theora"',
].map((type) => [type, video.canPlayType(type)]));
const loads = (tag, src) => new Promise((resolve) => {
  const node = document.createElement(tag);
  node.onerror = () => resolve("error");
  node[tag === "img" ? "onload" : "onloadedmetadata"] = () => resolve("loaded");
  setTimeout(() => resolve("nothing"), 4000);
  if (tag !== "img") node.preload = "metadata";
  node.src = src;
});
// Whether a video plays with no tap: muted, as a page may; then with sound.
const plays = (muted) => new Promise((resolve) => {
  const node = document.createElement("video");
  node.muted = muted;
  node.setAttribute("playsinline", "");
  node.src = helm.media("renders/take_b.mp4");
  node.style.width = "120px";
  document.body.append(node);
  setTimeout(() => resolve("nothing"), 5000);
  node.play().then(
    () => { resolve(node.webkitDisplayingFullscreen ? "full screen" : "played");
      node.pause(); node.remove(); },
    (error) => { resolve(error.name); node.remove(); },
  );
});
let told = false;
const tell = async (extra) => {
  if (told) return;
  told = true;
  Object.assign(state, extra);
  state.value = document.querySelector("helm-media[name=cut]").value;
  state.collected = helmCollect();
  // Shown, not read: a canvas it is drawn on gives nothing back.
  const canvas = document.createElement("canvas");
  canvas.getContext("2d").drawImage(video, 0, 0);
  try { canvas.toDataURL(); state.pixels = "read"; } catch { state.pixels = "blocked"; }
  try { await fetch(helm.media("renders/take_a.mp4")); state.fetch = "read"; }
  catch { state.fetch = "blocked"; }
  try { await fetch("/version"); state.helm = "read"; } catch { state.helm = "blocked"; }
  state.outside = await loads("video", helm.media(${
    JSON.stringify(`${outside}/secret.mp4`)
  }));
  state.missing = await loads("video", helm.media("renders/none.mp4"));
  state.inside = await loads("video", helm.media("renders/take_b.mp4"));
  state.otherRoute = await loads("img", "/favicon.svg");
  state.mutedPlay = await plays(true);
  state.loudPlay = await plays(false);
  state.unplayable =
    document.querySelector("#bad .hk-media-error")?.textContent ?? null;
  state.badShown = document.querySelector("#bad video")?.offsetHeight ?? null;
  parent.postMessage({ check: state }, "*");
  // Once: ask helm's page for the page again, as it does when its media's
  // address is about to end.
  if (!state.reloaded) {
    helm.save({ once: true });
    parent.postMessage({ helm: "reload" }, "*");
  }
};
video.addEventListener("loadedmetadata", () => {
  state.duration = video.duration;
  state.width = video.videoWidth;
  // By the part, which holds its place on an iPhone too.
  if (!state.reloaded) document.querySelector("helm-media[name=cut]").value = { t: 7.5 };
}, { once: true });
// Not the seek to the moment in that a player starts at.
video.addEventListener("seeked", () => {
  if (video.currentTime > 1) tell({ seeked: video.currentTime });
});
video.addEventListener("error", () => tell({ failed: video.error?.code }));
setTimeout(() => tell({ late: true, ready: video.readyState,
  network: video.networkState }), 15000);
</script>`;

interface Report {
  ok?: boolean;
  info?: boolean;
  what: string;
  detail?: unknown;
}
/** A browser to run the page in: where it goes, and how its picture is taken. */
interface Browser {
  open(url: string): Promise<void>;
  shot(path: string): Promise<void>;
  close(): Promise<void>;
}

/** One run: a host of its own, the proxy, the browser, and what it found. */
async function check(
  name: string,
  via: Via,
  launch: () => Promise<Browser>,
  fingers?: () => Promise<void>,
): Promise<string[]> {
  const label = `${name}/${via}`;
  const dataDir = await Deno.makeTempDir({ prefix: "helm-webkit-check-" });
  const base = await Deno.realPath(
    await Deno.makeTempDir({ prefix: "helm-webkit-cwd-" }),
  );
  const workDir = join(base, "app");
  const site = join(workDir, "site");
  await Deno.mkdir(join(site, "docs"), { recursive: true });
  await Deno.mkdir(join(workDir, "renders"));
  await Deno.mkdir(join(base, "outside"));
  for (const each of ["take_a.mp4", "take_b.mp4", "old.ogv"]) {
    await Deno.copyFile(join(mediaDir, each), join(workDir, "renders", each));
  }
  await Deno.copyFile(
    join(mediaDir, "take_a.mp4"),
    join(base, "outside/secret.mp4"),
  );
  await Deno.writeTextFile(join(workDir, "beside.html"), "<p>beside</p>");
  const write = (path: string, marker: string) =>
    Deno.writeTextFile(join(site, path), sitePage(path, marker));
  await write("home.html", "home v1");
  await write("docs/part-2.html", "two v1");
  await write("docs/part-3.html", "three v1");
  await Deno.writeTextFile(join(site, "data.json"), '{"n":1}');
  await Deno.writeTextFile(join(site, "question.html"), QUESTION);

  const store = new Store(join(dataDir, "helm.db"));
  const key = loadLocalKey(dataDir);
  const driver = new FakeDriver("claude");
  const host = new AgentHost({
    store,
    drivers: [driver, new FakeDriver("codex"), new FakeDriver("antigravity")],
    config: {
      profiles: ["~/.claude"],
      defaultProfile: "~/.claude",
      defaultMode: "auto",
      defaultSandbox: true,
      idleReleaseMinutes: 0,
      dataDir,
      resumeInterrupted: false,
      suggestTemplates: false,
      reapWorktrees: false,
    },
    resolveRepo: (dir) => ({ repoRoot: dir, externalGitDir: null }),
  });
  await host.start();
  const server = serve({
    host,
    port: 0,
    allowedLogins: [LOGIN],
    localKey: key,
    assets: new PageAssets(files, "panel-webkit-check"),
  });
  async function start(prompt: string, title: string): Promise<string> {
    const receipt = await host.execute({
      id: crypto.randomUUID(),
      kind: "start",
      trustDirectory: true,
      cwd: workDir,
      prompt,
      title,
      issuedBy: "local",
    });
    const id = receipt.sessionId!;
    driver.emit(id, claudeEvents.init());
    driver.emit(id, claudeEvents.assistant("On it."));
    driver.emit(id, claudeEvents.result());
    return id;
  }
  const tool = async (
    id: string,
    name: string,
    args: Record<string, unknown>,
  ) => {
    const done = await driver.tool(id, name, args);
    if (done.isError) throw new Error(done.text);
    return /id (\S+?)[,.]/.exec(done.text)?.[1] ?? "";
  };
  const media = await start("Review the cut.", "Review the cut");
  await tool(media, "open_panel", {
    title: "Review the cut",
    html: mediaPage(join(base, "outside")),
  });
  const lead = await start("Lead the project.", "Project lead");
  const homePanel = await tool(lead, "open_panel", {
    title: "The project",
    html_path: "site/home.html",
    home: true,
  });
  await tool(lead, "update_panel", {
    panel: homePanel,
    data_path: "site/data.json",
  });
  const asker = await start("Ask on a page.", "Asker");
  const askerPanel = await tool(asker, "open_panel", {
    title: "Which take opens the film?",
    html_path: "site/question.html",
  });
  await tool(asker, "park_until", {
    conditions: [{ kind: "helm", action: "panel-sent", panel: askerPanel }],
    summary: "which take opens the film",
  });
  driver.emit(asker, claudeEvents.assistant("Asked on a page."));
  driver.emit(asker, claudeEvents.result("Asked on a page."));

  // The proxy in front: the check's own answers, and helm behind it, with
  // what `tailscale serve` adds when the page is asked for by its name.
  const reports: Report[] = [];
  const ranges: unknown[] = [];
  let browser: Browser | undefined;
  let finished = () => {};
  const done = new Promise<void>((resolve) => finished = resolve);
  let shotCount = 0;
  let fingersDone = false;
  const doing: Record<string, (arg: any) => unknown> = {
    write: ([path, marker]: [string, string]) => write(path, marker),
    data: (text: string) => Deno.writeTextFile(join(site, "data.json"), text),
    remove: (path: string) => Deno.remove(join(site, path)),
    ranges: () => ranges,
    prompts: (id: string) =>
      driver.calls.filter((call) => call.method === "prompt" && call.id === id)
        .map((call) => JSON.stringify((call as any).input)),
  };
  const answers: Record<string, (body: any) => unknown> = {
    config: () => ({
      run: label,
      media,
      lead,
      asker,
      askerPanel,
      site,
      touch: fingers !== undefined,
    }),
    touched: () => ({ done: fingersDone }),
    report: (report: Report) => {
      reports.push(report);
      const mark = report.info ? "info" : report.ok ? "ok" : "FAIL";
      const detail = report.detail === undefined || (report.ok && !report.info)
        ? ""
        : ` ${JSON.stringify(report.detail)}`;
      console.log(`[${label}] ${mark}: ${report.what}${detail}`);
      return {};
    },
    shot: async ({ name: shotName }: { name: string }) => {
      if (shots && browser) {
        const path = join(
          shots,
          `${name}-${via}-${++shotCount}-${shotName}.png`,
        );
        await browser.shot(path).catch((error) =>
          console.log(`[${label}] no picture: ${error}`)
        );
      }
      return {};
    },
    do: async ({ action, arg }: { action: string; arg: unknown }) =>
      (await doing[action](arg)) ?? {},
    done: () => {
      finished();
      return {};
    },
  };
  const agent = new http.Agent();
  const forwarded = (request: http.IncomingMessage) => {
    const headers = { ...request.headers };
    for (const name of Object.keys(headers)) {
      if (name.startsWith("tailscale-") || name.startsWith("x-forwarded-")) {
        delete headers[name];
      }
    }
    if (request.headers.host?.startsWith(TAILNET)) {
      headers["x-forwarded-host"] = request.headers.host;
      headers["x-forwarded-for"] = "100.64.0.7";
      headers["x-forwarded-proto"] = "https";
      headers["tailscale-user-login"] = LOGIN;
    }
    return {
      agent,
      host: "127.0.0.1",
      port: server.port,
      method: request.method,
      path: request.url,
      headers,
    };
  };
  const proxy = http.createServer((request, response) => {
    const path = request.url ?? "";
    if (path.startsWith("/__check/")) {
      const chunks: Uint8Array[] = [];
      request.on("data", (chunk) => chunks.push(chunk));
      request.on("end", async () => {
        let answer: unknown = {};
        try {
          const text = new TextDecoder().decode(
            await new Blob(chunks as BlobPart[]).arrayBuffer(),
          );
          answer = await answers[path.slice("/__check/".length)](
            text ? JSON.parse(text) : {},
          );
        } catch (error) {
          console.log(`[${label}] the check's own answer failed: ${error}`);
        }
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify(answer ?? {}));
      });
      return;
    }
    const up = http.request(forwarded(request), (answer) => {
      if (path.startsWith("/panel-media/")) {
        ranges.push({
          file: new URL(path, "http://x").searchParams.get("path"),
          range: request.headers.range ?? null,
          status: answer.statusCode,
          site: request.headers["sec-fetch-site"] ?? null,
        });
      }
      response.writeHead(answer.statusCode ?? 502, answer.headers);
      answer.pipe(response);
    });
    up.on("error", () => response.destroy());
    request.pipe(up);
  });
  const sockets = new Set<Socket>();
  proxy.on("connection", (socket: Socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  proxy.on("upgrade", (request, socket: Socket, head) => {
    const up = http.request(forwarded(request));
    up.on("upgrade", (answer, upSocket: Socket, upHead) => {
      sockets.add(upSocket);
      const lines = [`HTTP/1.1 101 Switching Protocols`];
      for (let i = 0; i < answer.rawHeaders.length; i += 2) {
        lines.push(`${answer.rawHeaders[i]}: ${answer.rawHeaders[i + 1]}`);
      }
      socket.write(lines.join("\r\n") + "\r\n\r\n");
      if (upHead.length) socket.write(upHead);
      if (head.length) upSocket.write(head);
      upSocket.pipe(socket);
      socket.pipe(upSocket);
      upSocket.on("error", () => socket.destroy());
      socket.on("error", () => upSocket.destroy());
      socket.on("close", () => upSocket.destroy());
      upSocket.on("close", () => socket.destroy());
    });
    up.on("error", () => socket.destroy());
    up.end();
  });
  await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
  const port = (proxy.address() as { port: number }).port;
  const url = via === "tailnet"
    ? `http://${TAILNET}:${port}/`
    : `http://127.0.0.1:${port}/#key=${key}`;

  const failures: string[] = [];
  try {
    browser = await launch();
    console.log(`[${label}] ${url}`);
    await browser.open(url);
    if (fingers) {
      await fingers().catch((error) => failures.push(`${label}: ${error}`));
      fingersDone = true;
    }
    const timedOut = await Promise.race([
      done.then(() => false),
      sleep(240_000).then(() => true),
    ]);
    if (timedOut) failures.push(`${label}: the check did not finish`);
    for (const report of reports) {
      if (!report.info && !report.ok) failures.push(`${label}: ${report.what}`);
    }
    if (reports.filter((each) => !each.info).length === 0) {
      failures.push(`${label}: nothing was checked`);
    }
  } catch (error) {
    failures.push(`${label}: ${error}`);
  } finally {
    // No step of the tidying may hold the next run up.
    const within = async (what: string, step: Promise<unknown>) => {
      const late = await Promise.race([
        step.then(() => false, () => false),
        sleep(8000).then(() => true),
      ]);
      if (late) console.log(`[${label}] still ${what} after 8 s: left`);
    };
    await within("closing the browser", browser?.close() ?? Promise.resolve());
    for (const socket of sockets) socket.destroy();
    agent.destroy();
    await within(
      "closing the proxy",
      new Promise((resolve) => proxy.close(resolve)),
    );
    await within("stopping the server", server.stop());
    await within("stopping the host", host.stop());
    store.close();
    for (const dir of [dataDir, base]) {
      await Deno.remove(dir, { recursive: true }).catch(() => {});
    }
  }
  return failures;
}

/** A headless Chrome, spoken to over the DevTools protocol. */
async function chrome(size: Size): Promise<Browser> {
  const binary = Deno.env.get("CHROME") ??
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  const profile = await Deno.makeTempDir({ prefix: "helm-webkit-chrome-" });
  const child = new Deno.Command(binary, {
    args: [
      "--headless=new",
      "--remote-debugging-port=0",
      `--user-data-dir=${profile}`,
      "--no-first-run",
      "--hide-scrollbars",
      "about:blank",
    ],
    stderr: "piped",
    stdout: "null",
  }).spawn();
  const reader = child.stderr.pipeThrough(new TextDecoderStream()).getReader();
  let wsUrl = "";
  for (let seen = ""; !wsUrl;) {
    const { value, done } = await reader.read();
    if (done) throw new Error("Chrome ended before it listened");
    seen += value;
    wsUrl = /DevTools listening on (ws:\S+)/.exec(seen)?.[1] ?? "";
  }
  reader.releaseLock();
  child.stderr.cancel().catch(() => {});
  const ws = new WebSocket(wsUrl);
  await new Promise((resolve) => ws.onopen = resolve);
  let next = 0;
  const pending = new Map<number, (m: any) => void>();
  ws.onmessage = (event) => {
    const message = JSON.parse(event.data);
    pending.get(message.id)?.(message);
    pending.delete(message.id);
  };
  const send = async (method: string, params = {}, sessionId?: string) => {
    const id = ++next;
    ws.send(JSON.stringify({ id, method, params, sessionId }));
    const reply = await new Promise<any>((resolve) => pending.set(id, resolve));
    if (reply.error) {
      throw new Error(`${method}: ${JSON.stringify(reply.error)}`);
    }
    return reply.result;
  };
  const { targetId } = await send("Target.createTarget", {
    url: "about:blank",
  });
  const { sessionId } = await send("Target.attachToTarget", {
    targetId,
    flatten: true,
  });
  const [width, height] = SIZES[size];
  await send("Emulation.setDeviceMetricsOverride", {
    width,
    height,
    deviceScaleFactor: 1,
    mobile: size === "phone",
  }, sessionId);
  return {
    open: (url) => send("Page.navigate", { url }, sessionId),
    async shot(path) {
      const { data } = await send("Page.captureScreenshot", {}, sessionId);
      await Deno.writeFile(
        path,
        Uint8Array.from(atob(data), (c) => c.charCodeAt(0)),
      );
    },
    async close() {
      ws.close();
      child.kill();
      await child.status;
      await Deno.remove(profile, { recursive: true }).catch(() => {});
    },
  };
}

/** The system's WebKit in a window of its own (webkit-runner.swift). */
let runner: string | undefined;
async function webkit(size: Size): Promise<Browser> {
  if (!runner) {
    const dir = await Deno.makeTempDir({ prefix: "helm-webkit-runner-" });
    runner = join(dir, "webkit-runner");
    const built = await run("swiftc", [
      "-O",
      "-o",
      runner,
      join(codeDir, "scripts/webkit-runner.swift"),
    ]);
    if (!built.ok) throw new Error(built.out);
  }
  const [width, height] = SIZES[size];
  let child: Deno.ChildProcess | undefined;
  let lines: ReadableStreamDefaultReader<string> | undefined;
  let input: WritableStreamDefaultWriter<Uint8Array> | undefined;
  const say = (line: string) =>
    input!.write(new TextEncoder().encode(`${line}\n`));
  return {
    open(url) {
      child = new Deno.Command(runner!, {
        args: [url, String(width), String(height)],
        stdin: "piped",
        stdout: "piped",
        stderr: "null",
      }).spawn();
      lines = child.stdout.pipeThrough(new TextDecoderStream()).getReader();
      input = child.stdin.getWriter();
      return Promise.resolve();
    },
    async shot(path) {
      await say(`snap ${path}`);
      for (let seen = ""; !seen.includes(`snapped ${path}`);) {
        const { value, done } = await lines!.read();
        if (done) break;
        seen += value;
      }
    },
    async close() {
      await say("quit").catch(() => {});
      await input?.close().catch(() => {});
      await lines?.cancel().catch(() => {});
      await child?.status;
    },
  };
}

/** Safari in an iOS Simulator, by Xcode's simctl. */
let booted: string | undefined;
async function simulatorDevice(): Promise<string> {
  const wanted = Deno.env.get("SIM") ?? "iPhone 17";
  const listed = await run("xcrun", ["simctl", "list", "devices", "-j"]);
  if (!listed.ok) throw new Error(`simctl: ${listed.out}`);
  const devices = Object.values(
    JSON.parse(listed.out).devices as Record<string, any[]>,
  ).flat().filter((each) => each.isAvailable);
  const device = devices.find((each) =>
    each.udid === wanted || each.name === wanted
  );
  if (!device) throw new Error(`No simulator named ${wanted}`);
  if (device.state !== "Booted") {
    const boot = await run("xcrun", ["simctl", "boot", device.udid]);
    if (!boot.ok) throw new Error(boot.out);
    booted = device.udid;
    await run("xcrun", ["simctl", "bootstatus", device.udid, "-b"]);
  }
  return device.udid;
}
async function simulator(): Promise<Browser> {
  const udid = await simulatorDevice();
  return {
    async open(url) {
      const opened = await run("xcrun", ["simctl", "openurl", udid, url]);
      if (!opened.ok) throw new Error(opened.out);
    },
    async shot(path) {
      await run("xcrun", ["simctl", "io", udid, "screenshot", path]);
    },
    close: () => Promise.resolve(),
  };
}

/** Safari itself, by safaridriver. */
async function safari(size: Size): Promise<Browser> {
  const port = 4700 + Math.floor(Math.random() * 200);
  const child = new Deno.Command("safaridriver", {
    args: ["-p", String(port)],
    stdout: "null",
    stderr: "null",
  }).spawn();
  await sleep(1500);
  const call = async (method: string, path: string, body?: unknown) => {
    const response = await fetch(`http://127.0.0.1:${port}${path}`, {
      method,
      headers: { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const { value } = await response.json();
    if (value?.error) throw new Error(`safaridriver: ${value.message}`);
    return value;
  };
  let session: string;
  try {
    session = (await call("POST", "/session", {
      capabilities: { alwaysMatch: { browserName: "safari" } },
    })).sessionId;
  } catch (error) {
    child.kill();
    await child.status;
    throw error;
  }
  const [width, height] = SIZES[size];
  await call("POST", `/session/${session}/window/rect`, { width, height });
  return {
    open: (url) => call("POST", `/session/${session}/url`, { url }),
    async shot(path) {
      const data = await call("GET", `/session/${session}/screenshot`);
      await Deno.writeFile(
        path,
        Uint8Array.from(atob(data), (c) => c.charCodeAt(0)),
      );
    },
    async close() {
      await call("DELETE", `/session/${session}`).catch(() => {});
      child.kill();
      await child.status;
    },
  };
}

/**
 * Fingers for Safari in the Simulator: a UI test of a stub app's, which
 * works Safari as it stands (the question's page already open in it). The
 * project is written to a temporary directory and built there.
 */
const TOUCH_TEST = `import XCTest

final class TouchTests: XCTestCase {
  func testAnswerSheet() throws {
    let safari = XCUIApplication(bundleIdentifier: "com.apple.mobilesafari")
    safari.activate()
    let answer = safari.buttons["Answer"]
    XCTAssertTrue(answer.waitForExistence(timeout: 60), "the question's card shows")
    answer.tap()
    sleep(4)
    // Turned on its side and back, before the keyboard is up.
    XCUIDevice.shared.orientation = .landscapeLeft
    sleep(4)
    XCUIDevice.shared.orientation = .portrait
    sleep(4)
    let box = safari.textFields["Or answer in words…"]
    XCTAssertTrue(box.waitForExistence(timeout: 20), "helm's box is in the sheet")
    box.tap()
    sleep(4)
    safari.typeText("hello")
    sleep(5)
    XCUIDevice.shared.orientation = .landscapeLeft
    sleep(5)
    XCUIDevice.shared.orientation = .portrait
    sleep(5)
  }
}
`;
const TOUCH_APP = `import SwiftUI

@main
struct TouchApp: App {
  var body: some Scene {
    WindowGroup { Text("helm touch check") }
  }
}
`;
function touchProject(): string {
  const ids = new Map<string, string>();
  const i = (name: string) => {
    if (!ids.has(name)) {
      ids.set(name, "AA" + String(ids.size + 1).padStart(22, "0"));
    }
    return ids.get(name)!;
  };
  const settings = (extra: Record<string, string>) =>
    "{" + Object.entries({
      PRODUCT_NAME: '"$(TARGET_NAME)"',
      SWIFT_VERSION: "5.0",
      IPHONEOS_DEPLOYMENT_TARGET: "17.0",
      SDKROOT: "iphoneos",
      CODE_SIGNING_ALLOWED: "NO",
      GENERATE_INFOPLIST_FILE: "YES",
      ...extra,
    }).map(([key, value]) => `${key} = ${value};`).join(" ") + "}";
  const sources = (name: string) =>
    `{isa = PBXSourcesBuildPhase; buildActionMask = 2147483647; files = (${
      i(`${name}Build`)
    }); runOnlyForDeploymentPostprocessing = 0; }`;
  const configs = (name: string) =>
    `{isa = XCConfigurationList; buildConfigurations = (${
      i(`${name}Debug`)
    }); defaultConfigurationIsVisible = 0; defaultConfigurationName = Debug; }`;
  const config = (extra: Record<string, string>) =>
    `{isa = XCBuildConfiguration; buildSettings = ${
      settings(extra)
    }; name = Debug; }`;
  const file = (path: string) =>
    `{isa = PBXFileReference; lastKnownFileType = sourcecode.swift; path = ${path}; sourceTree = "<group>"; }`;
  const product = (type: string, path: string) =>
    `{isa = PBXFileReference; explicitFileType = ${type}; includeInIndex = 0; path = ${path}; sourceTree = BUILT_PRODUCTS_DIR; }`;
  const target = (name: string, title: string, type: string, deps: string) =>
    `{isa = PBXNativeTarget; buildConfigurationList = ${
      i(`${name}Configs`)
    }; buildPhases = (${
      i(`${name}Sources`)
    }); buildRules = (); dependencies = (${deps}); name = ${title}; productName = ${title}; productReference = ${
      i(`${name}Product`)
    }; productType = "com.apple.product-type.${type}"; }`;
  const objects: [string, string][] = [
    ["appBuild", `{isa = PBXBuildFile; fileRef = ${i("appSwift")}; }`],
    ["testBuild", `{isa = PBXBuildFile; fileRef = ${i("testSwift")}; }`],
    ["appSwift", file("App.swift")],
    ["testSwift", file("TouchTests.swift")],
    ["appProduct", product("wrapper.application", "Touch.app")],
    ["testProduct", product("wrapper.cfbundle", "TouchUITests.xctest")],
    [
      "root",
      `{isa = PBXGroup; children = (${i("appSwift")}, ${i("testSwift")}, ${
        i("products")
      }); sourceTree = "<group>"; }`,
    ],
    [
      "products",
      `{isa = PBXGroup; children = (${i("appProduct")}, ${
        i("testProduct")
      }); name = Products; sourceTree = "<group>"; }`,
    ],
    ["appSources", sources("app")],
    ["testSources", sources("test")],
    [
      "proxy",
      `{isa = PBXContainerItemProxy; containerPortal = ${
        i("project")
      }; proxyType = 1; remoteGlobalIDString = ${
        i("appTarget")
      }; remoteInfo = Touch; }`,
    ],
    [
      "dep",
      `{isa = PBXTargetDependency; target = ${i("appTarget")}; targetProxy = ${
        i("proxy")
      }; }`,
    ],
    ["appTarget", target("app", "Touch", "application", "")],
    [
      "testTarget",
      target("test", "TouchUITests", "bundle.ui-testing", i("dep")),
    ],
    [
      "project",
      `{isa = PBXProject; attributes = {LastUpgradeCheck = 1600; TargetAttributes = {${
        i("testTarget")
      } = {TestTargetID = ${i("appTarget")};};};}; buildConfigurationList = ${
        i("projConfigs")
      }; compatibilityVersion = "Xcode 14.0"; developmentRegion = en; hasScannedForEncodings = 0; knownRegions = (en, Base); mainGroup = ${
        i("root")
      }; productRefGroup = ${
        i("products")
      }; projectDirPath = ""; projectRoot = ""; targets = (${i("appTarget")}, ${
        i("testTarget")
      }); }`,
    ],
    ["projDebug", config({ ONLY_ACTIVE_ARCH: "YES" })],
    ["appDebug", config({ PRODUCT_BUNDLE_IDENTIFIER: "dev.helm.check.touch" })],
    [
      "testDebug",
      config({
        PRODUCT_BUNDLE_IDENTIFIER: "dev.helm.check.touch.uitests",
        TEST_TARGET_NAME: "Touch",
      }),
    ],
    ["projConfigs", configs("proj")],
    ["appConfigs", configs("app")],
    ["testConfigs", configs("test")],
  ];
  return `// !$*UTF8*$!
{
archiveVersion = 1; classes = {}; objectVersion = 56;
objects = {
${objects.map(([name, body]) => `${i(name)} = ${body};`).join("\n")}
};
rootObject = ${i("project")};
}
`;
}
async function fingers(): Promise<void> {
  const udid = await simulatorDevice();
  const dir = await Deno.makeTempDir({ prefix: "helm-webkit-touch-" });
  try {
    await Deno.mkdir(join(dir, "Touch.xcodeproj"));
    await Deno.writeTextFile(
      join(dir, "Touch.xcodeproj/project.pbxproj"),
      touchProject(),
    );
    await Deno.writeTextFile(join(dir, "App.swift"), TOUCH_APP);
    await Deno.writeTextFile(join(dir, "TouchTests.swift"), TOUCH_TEST);
    const tested = await run("xcodebuild", [
      "test",
      "-project",
      join(dir, "Touch.xcodeproj"),
      "-scheme",
      "TouchUITests",
      "-destination",
      `platform=iOS Simulator,id=${udid}`,
      "-derivedDataPath",
      join(dir, "build"),
    ]);
    if (!tested.ok) {
      throw new Error(
        "the fingers failed:\n" +
          tested.out.split("\n").filter((line) =>
            /error|XCTAssert|failed|FAILED/.test(line)
          ).slice(0, 12).join("\n"),
      );
    }
  } finally {
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
}

const onlySize = Deno.env.get("SIZE") as Size | undefined;
const onlyVia = Deno.env.get("VIA") as Via | undefined;
const sizes: Size[] = onlySize ? [onlySize] : ["desktop", "phone"];
const vias: Via[] = onlyVia ? [onlyVia] : ["loopback", "tailnet"];
const failures: string[] = [];
try {
  for (const kind of browsers) {
    for (const via of vias) {
      if (kind === "touch") {
        failures.push(...await check("touch", via, simulator, fingers));
        continue;
      }
      if (kind === "simulator") {
        failures.push(...await check("simulator", via, simulator));
        continue;
      }
      for (const size of sizes) {
        const launch = kind === "chrome"
          ? () => chrome(size)
          : kind === "webkit"
          ? () => webkit(size)
          : () => safari(size);
        failures.push(...await check(`${kind}-${size}`, via, launch));
      }
    }
  }
} finally {
  if (booted) await run("xcrun", ["simctl", "shutdown", booted]);
  await Deno.remove(mediaDir, { recursive: true }).catch(() => {});
}
if (failures.length) {
  console.error(`${failures.length} failed:\n${failures.join("\n")}`);
  Deno.exit(1);
}
console.log("all passed");
Deno.exit(0);

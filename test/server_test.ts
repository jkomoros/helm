import { assert, assertEquals } from "@std/assert";
import { AgentHost } from "../src/host/host.ts";
import { Store } from "../src/host/store.ts";
import type { ServerMessage } from "../src/web/protocol.ts";
import { PageAssets } from "../src/web/assets.ts";
import { serve, VERSION_HEADER } from "../src/web/server.ts";
import { touchIconKey } from "../src/shared/instance.ts";
import { patchOverview } from "../src/web/overview-diff.ts";
import { claudeEvents, FakeDriver } from "./fake-driver.ts";

const cwd = Deno.makeTempDirSync({ prefix: "helm-test-" });
globalThis.addEventListener("unload", () => Deno.removeSync(cwd));

async function rig(folderDialog?: string[]) {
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
      folderDialog,
    },
    resolveRepo: (dir) => ({ repoRoot: dir, externalGitDir: null }),
  });
  await host.start();
  const assets = new PageAssets({
    script: "/* script */",
    styles: "/* styles */",
    favicon: "<svg></svg>",
    touchIcon: new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
  }, "test-1");
  const server = serve({
    host,
    port: 0,
    allowedLogins: ["alice@example.com"],
    assets,
  });
  const base = `127.0.0.1:${server.port}`;
  return {
    host,
    assets,
    driver,
    base,
    async stop() {
      await server.stop();
      await host.stop();
      store.close();
    },
  };
}

/** A page's socket, with the messages it has received. */
async function connect(
  base: string,
  headers: Record<string, string> = {},
  protocols: string[] = [],
) {
  // Deno's WebSocket takes request headers; the DOM types do not know it.
  const options = {
    headers: { origin: `http://${base}`, ...headers },
    protocols,
  };
  const socket = new WebSocket(
    `ws://${base}/ws`,
    options as unknown as string[],
  );
  const messages: ServerMessage[] = [];
  let wake = () => {};
  socket.onmessage = (event) => {
    messages.push(JSON.parse(event.data));
    wake();
  };
  await new Promise<void>((resolve, reject) => {
    socket.onopen = () => resolve();
    socket.onerror = () => reject(new Error("socket refused"));
  });
  let read = 0;
  return {
    socket,
    send: (message: unknown) => socket.send(JSON.stringify(message)),
    /** The next message of the given type, in arrival order. */
    async next<T extends ServerMessage["type"]>(type: T) {
      while (true) {
        while (read < messages.length) {
          const message = messages[read++];
          if (message.type === type) {
            return message as Extract<ServerMessage, { type: T }>;
          }
        }
        await new Promise<void>((resolve) => (wake = resolve));
      }
    },
    async close() {
      const closed = new Promise((resolve) => (socket.onclose = resolve));
      socket.close();
      await closed;
    },
  };
}

Deno.test("pages are served to this machine and refused to strangers", async () => {
  const { base, stop } = await rig();
  const get = async (path: string, headers: Record<string, string> = {}) => {
    const response = await fetch(`http://${base}${path}`, { headers });
    await response.body?.cancel();
    return response;
  };
  const page = await get("/");
  assertEquals(page.status, 200);
  assertEquals(page.headers.get(VERSION_HEADER), "test-1");
  assert(
    page.headers.get("content-security-policy")!.includes("default-src 'none'"),
  );
  assertEquals((await get("/assets/app.js")).status, 200);
  assertEquals((await get("/nope")).status, 404);
  assertEquals(
    (await get("/", { "tailscale-user-login": "mallory@x.com" })).status,
    403,
  );
  assertEquals((await get("/", { "x-forwarded-for": "1.2.3.4" })).status, 403);
  assertEquals(
    (await get("/", { "tailscale-user-login": "alice@example.com" })).status,
    200,
  );
  // A browser may install the page as an app, and the policy lets it read
  // how.
  assert(
    page.headers.get("content-security-policy")!.includes(
      "manifest-src 'self'",
    ),
  );
  const manifest = await fetch(`http://${base}/manifest.webmanifest`);
  assertEquals(
    manifest.headers.get("content-type"),
    "application/manifest+json",
  );
  assertEquals((await manifest.json()).display, "standalone");
  const icon = await get("/favicon.svg");
  assertEquals(icon.status, 200);
  assertEquals(icon.headers.get("content-type"), "image/svg+xml");
  assertEquals(
    (await get("/apple-touch-icon.png")).headers.get("content-type"),
    "image/png",
  );
  for (const path of ["/favicon.svg", "/apple-touch-icon.png"]) {
    assertEquals(
      (await get(path, { "x-forwarded-for": "1.2.3.4" })).status,
      403,
    );
    assertEquals(
      (await get(path, { "tailscale-user-login": "mallory@x.com" })).status,
      403,
    );
  }
  // The worker that covers a reload while helm restarts, behind the same
  // door as the page.
  const worker = await fetch(`http://${base}/sw.js`);
  assertEquals(
    worker.headers.get("content-type"),
    "text/javascript; charset=utf-8",
  );
  const workerText = await worker.text();
  assert(workerText.includes("helm is restarting"));
  new Function(workerText); // it parses
  assertEquals(
    (await get("/sw.js", { "x-forwarded-for": "1.2.3.4" })).status,
    403,
  );
  const post = await fetch(`http://${base}/`, { method: "POST" });
  await post.body?.cancel();
  assertEquals(post.status, 405);
  await stop();
});

Deno.test("a WebSocket from another origin or login is refused", async () => {
  const { base, stop } = await rig();
  const refused = async (headers: Record<string, string>) => {
    try {
      const page = await connect(base, headers);
      await page.close();
      return false;
    } catch {
      return true;
    }
  };
  assertEquals(await refused({ origin: "https://evil.example" }), true);
  assertEquals(
    await refused({ "tailscale-user-login": "mallory@x.com" }),
    true,
  );
  assertEquals(await refused({ "x-forwarded-for": "1.2.3.4" }), true);
  assertEquals(await refused({}), false);
  await stop();
});

Deno.test("a page starts a session, follows it live, and catches up after a gap", async () => {
  const { base, driver, stop } = await rig();
  const page = await connect(base, {
    "tailscale-user-login": "alice@example.com",
  });
  const hello = await page.next("hello");
  assertEquals(hello.version, "test-1");
  assertEquals(hello.user, "alice@example.com");
  assertEquals(hello.sessions, []);

  page.send({
    type: "command",
    command: {
      id: "c1",
      kind: "start",
      trustDirectory: true,
      cwd,
      prompt: "hi",
      issuedBy: "forged",
    },
  });
  const receipt = (await page.next("receipt")).receipt;
  assertEquals(receipt.status, "succeeded");
  const id = receipt.sessionId!;

  page.send({ type: "open", sessionId: id });
  const opened = await page.next("events");
  assertEquals(opened.reset, true);
  assertEquals(opened.events.map((e) => e.kind), ["helm.prompt"]);
  // Who issued a command is the authenticated login, never the page's word.
  assertEquals(
    (opened.events[0].native as { issuedBy: string }).issuedBy,
    "alice@example.com",
  );

  driver.emit(id, claudeEvents.delta("He"));
  driver.emit(id, claudeEvents.assistant("Hello"));
  assertEquals((await page.next("event")).event.seq, 2);
  assertEquals((await page.next("event")).event.seq, 3);
  await page.close();

  // While no page is connected the session goes on.
  driver.emit(id, claudeEvents.toolUse("Bash", "t1", { command: "ls" }));
  driver.emit(id, claudeEvents.toolResult("t1", "a.txt"));
  driver.emit(id, claudeEvents.result());

  const again = await connect(base);
  assertEquals((await again.next("hello")).sessions[0].status, "idle");
  again.send({ type: "open", sessionId: id, afterSeq: 3 });
  const caughtUp = await again.next("events");
  assertEquals(caughtUp.reset, false);
  assertEquals(caughtUp.events.map((e) => e.seq), [4, 5, 6]);
  await again.close();
  await stop();
});

Deno.test("a held act reaches every page and one answer settles it for all", async () => {
  const { base, driver, host, stop } = await rig();
  const laptop = await connect(base);
  const phone = await connect(base, {
    "tailscale-user-login": "alice@example.com",
  });
  laptop.send({
    type: "command",
    command: {
      id: "c1",
      kind: "start",
      trustDirectory: true,
      cwd,
      prompt: "hi",
    },
  });
  const id = (await laptop.next("receipt")).receipt.sessionId!;
  const decision = driver.ask(id, "Bash", { command: "make deploy" });
  const held = (await phone.next("held")).held;
  assertEquals(held.length, 1);
  assertEquals((await laptop.next("held")).held[0].id, held[0].id);

  const answer = (commandId: string, digest: string) => ({
    type: "command",
    command: {
      id: commandId,
      kind: "answer-held-act",
      sessionId: id,
      heldActId: held[0].id,
      digest,
      decision: "allow",
    },
  });
  phone.send(answer("a0", "0".repeat(64)));
  assertEquals(
    (await phone.next("receipt")).receipt.error?.code,
    "digest-mismatch",
  );
  phone.send(answer("a1", held[0].digest));
  assertEquals((await phone.next("receipt")).receipt.status, "succeeded");
  assertEquals((await decision).outcome, "allow");
  assertEquals((await laptop.next("held")).held, []);
  assertEquals(host.listSessions()[0].heldCount, 0);
  laptop.send(answer("a2", held[0].digest));
  assertEquals(
    (await laptop.next("receipt")).receipt.error?.code,
    "not-pending",
  );

  phone.send({ type: "nonsense" });
  assertEquals((await phone.next("error")).message, "unknown message type");
  await laptop.close();
  await phone.close();
  await stop();
});

Deno.test("with a local key, this machine's socket must present it", async () => {
  const store = new Store(":memory:");
  const host = new AgentHost({
    store,
    drivers: [new FakeDriver()],
    config: {
      profiles: ["~/.claude"],
      defaultProfile: "~/.claude",
      defaultMode: "auto",
      defaultSandbox: false,
      idleReleaseMinutes: 0,
    },
  });
  await host.start();
  const key = "k".repeat(64);
  const server = serve({
    host,
    port: 0,
    allowedLogins: ["alice@example.com"],
    localKey: key,
    assets: new PageAssets({ script: "", styles: "" }, "test-1"),
  });
  const base = `127.0.0.1:${server.port}`;
  const opens = async (
    headers: Record<string, string>,
    protocols: string[] = [],
  ) => {
    try {
      const page = await connect(base, headers, protocols);
      await page.close();
      return true;
    } catch {
      return false;
    }
  };
  const offer = (value: string) => ["helm", `helm-key.${value}`];
  assertEquals(await opens({}), false);
  assertEquals(await opens({}, offer("x".repeat(64))), false);
  assertEquals(await opens({}, offer(key)), true);
  // A Tailscale login is its own proof.
  assertEquals(
    await opens({
      "tailscale-user-login": "alice@example.com",
      "x-forwarded-host": base,
    }),
    true,
  );
  const who = async (headers: Record<string, string>) =>
    (await (await fetch(`http://${base}/whoami`, { headers })).json()).keyOk;
  assertEquals(await who({}), false);
  assertEquals(await who({ "x-helm-key": key }), true);
  // What the Mac app asks before it quits: keyed like the socket.
  const working = (headers: Record<string, string>) =>
    fetch(`http://${base}/working`, { headers });
  const refused = await working({});
  assertEquals(refused.status, 403);
  await refused.body?.cancel();
  assertEquals(await (await working({ "x-helm-key": key })).json(), {
    count: 0,
    titles: [],
  });
  const tailnet = await working({
    "tailscale-user-login": "alice@example.com",
    "x-forwarded-host": base,
  });
  assertEquals((await tailnet.json()).count, 0);
  await server.stop();
  await host.stop();
  store.close();
});

Deno.test("a rebuilt page reaches open pages without the server restarting", async () => {
  const { base, assets, stop } = await rig();
  const login = { "tailscale-user-login": "alice@example.com" };
  const page = await connect(base, login);
  await page.next("hello");
  const files = { ...assets.files, script: "/* new script */" };
  assertEquals(assets.replace(files, "0123456789abcdef"), true);
  const { version } = await page.next("version");
  assert(version.startsWith("0123456-local-"));
  const response = await fetch(`http://${base}/assets/app.js`, {
    headers: login,
  });
  assertEquals(response.headers.get(VERSION_HEADER), version);
  assertEquals(await response.text(), "/* new script */");
  // The same page again is no new version.
  assertEquals(assets.replace({ ...files }, "fedcba9876543210"), false);
  assertEquals(assets.version, version);
  await page.close();
  await stop();
});

Deno.test("a panel's page is served only to helm's own page, under its own policy, while it waits", async () => {
  const { host, driver, base, stop } = await rig();
  const start = await host.execute({
    id: "s",
    kind: "start",
    trustDirectory: true,
    issuedBy: "local",
    cwd: Deno.cwd(),
    prompt: "hi",
  });
  const id = start.sessionId!;
  const call = driver.tool(id, "show_panel", {
    title: "Pick",
    html: "<p>hello</p>",
  });
  await Promise.resolve();
  const [act] = host.pendingHeldActs();
  const get = async (path: string, headers: Record<string, string> = {}) => {
    const response = await fetch(`http://${base}${path}`, { headers });
    return { response, text: await response.text() };
  };
  const same = { "sec-fetch-site": "same-origin" };
  const served = await get(`/panel/${act.id}`, same);
  assertEquals(served.response.status, 200);
  const policy = served.response.headers.get("content-security-policy")!;
  assert(policy.startsWith("sandbox allow-scripts;"));
  // Its script may ask only its own info route how old a file is.
  const connect = /connect-src ([^;]*);/.exec(policy)?.[1] ?? "";
  assert(
    connect.split(" ").every((source) =>
      source.includes(`/panel-info/${act.id}/`)
    ),
    policy,
  );
  assert(served.text.includes("<p>hello</p>"));
  assert(served.text.includes('post({ helm: "send", data: text })'));
  // Another site, or no word of where it comes from, is refused.
  assertEquals(
    (await get(`/panel/${act.id}`, { "sec-fetch-site": "cross-site" }))
      .response.status,
    403,
  );
  assertEquals((await get(`/panel/${act.id}`)).response.status, 403);
  assertEquals((await get("/panel/nope", same)).response.status, 404);
  // helm's own page may frame it, and nothing else.
  const page = await get("/");
  assert(
    page.response.headers.get("content-security-policy")!.includes(
      "frame-src 'self'",
    ),
  );
  // Once answered it is gone.
  await host.execute({
    id: "a",
    kind: "answer-held-act",
    issuedBy: "local",
    sessionId: id,
    heldActId: act.id,
    digest: act.digest,
    decision: "deny",
  });
  await call;
  assertEquals((await get(`/panel/${act.id}`, same)).response.status, 404);
  await stop();
});

Deno.test("the folder dialog opens only for a page on this Mac", async () => {
  const marker = Deno.makeTempFileSync({ prefix: "helm-dialog-" });
  Deno.removeSync(marker);
  // A stand-in for osascript that leaves a mark when it runs.
  const { base, stop } = await rig([
    "sh",
    "-c",
    `touch "${marker}"; echo "${cwd}/"`,
    "sh",
  ]);
  const away = await connect(base, {
    "tailscale-user-login": "alice@example.com",
    "x-forwarded-for": "100.64.200.200",
  });
  assertEquals((await away.next("hello")).onThisMachine, false);
  away.send({ type: "choose-folder" });
  assert((await away.next("error")).message.includes("helm's own Mac"));
  assertEquals(await Deno.stat(marker).then(() => true, () => false), false);
  await away.close();

  const here = await connect(base);
  assertEquals((await here.next("hello")).onThisMachine, true);
  here.send({ type: "choose-folder", near: cwd });
  assertEquals((await here.next("folder-chosen")).path, cwd);
  assertEquals(await Deno.stat(marker).then(() => true, () => false), true);
  // The form is told what is under a typed path, and what is near it.
  here.send({ type: "directory", cwd: `${cwd}-nope` });
  const answer = await here.next("directory");
  assertEquals(answer.info, null);
  assertEquals(Array.isArray(answer.suggestions), true);
  await here.close();
  Deno.removeSync(marker);
  await stop();
});

Deno.test("an open page is sent its overview whole, then only what changed", async () => {
  const { base, driver, host, stop } = await rig();
  const page = await connect(base);
  await page.next("hello");
  page.send({
    type: "command",
    command: {
      id: "c1",
      kind: "start",
      trustDirectory: true,
      cwd,
      prompt: "hi",
      issuedBy: "x",
    },
  });
  const id = (await page.next("receipt")).receipt.sessionId!;
  page.send({ type: "open", sessionId: id });
  const opened = await page.next("overview");
  let overview = opened.overview;

  driver.emit(id, claudeEvents.assistant("Hello"));
  driver.emit(id, claudeEvents.result());
  const change = await page.next("overview-diff");
  assertEquals(change.sessionId, id);
  assertEquals(change.base, opened.version);
  overview = patchOverview(overview, change.diff);
  assertEquals(
    overview,
    JSON.parse(JSON.stringify(host.sessionOverview(id))),
  );

  // A page that lost track asks again, and is sent it whole.
  page.send({ type: "overview", sessionId: id });
  const again = await page.next("overview");
  assertEquals(again.version, change.version + 1);
  assertEquals(again.overview, overview);
  await page.close();
  await stop();
});

Deno.test("the Home Screen icon is the one a page drew, while it matches", async () => {
  const r = await rig();
  const page = await connect(r.base, {
    "tailscale-user-login": "alice@example.com",
  });
  await page.next("hello");
  const icon = async (path = "/apple-touch-icon.png") => {
    const response = await fetch(`http://${r.base}${path}`, {
      headers: { "tailscale-user-login": "alice@example.com" },
    });
    return [...new Uint8Array(await response.arrayBuffer())];
  };
  const plain = [0x89, 0x50, 0x4e, 0x47];
  const drawn = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3];
  const base64 = btoa(String.fromCharCode(...drawn));
  // With nothing set, helm's own, whatever a page sends.
  page.send({ type: "touch-icon", key: "x", png: base64 });
  page.send({ type: "ping" });
  await page.next("pong");
  assertEquals(await icon(), plain);
  const set = (mark: string | null) =>
    r.host.execute({
      id: crypto.randomUUID(),
      issuedBy: "alice@example.com",
      kind: "set-instance",
      name: null,
      mark,
      color: null,
    } as never);
  assertEquals((await set("🚀")).status, "succeeded");
  const key = touchIconKey({ mark: "🚀" })!;
  const shell = await (await fetch(`http://${r.base}/`, {
    headers: { "tailscale-user-login": "alice@example.com" },
  })).text();
  assert(shell.includes(`href="/apple-touch-icon.png?k=${key}"`));
  // Not a PNG, or for another identity: refused.
  page.send({ type: "touch-icon", key, png: btoa("<svg/>") });
  page.send({ type: "touch-icon", key: "stale", png: base64 });
  page.send({ type: "ping" });
  await page.next("pong");
  assertEquals(await icon(), plain);
  page.send({ type: "touch-icon", key, png: base64 });
  page.send({ type: "ping" });
  await page.next("pong");
  assertEquals(await icon(`/apple-touch-icon.png?k=${key}`), drawn);
  assertEquals(await icon("/apple-touch-icon.png?plain"), plain);
  // A change of mark leaves the old drawing behind until a page draws anew.
  await set("🌙");
  assertEquals(await icon(), plain);
  await set(null);
  assertEquals(await icon(), plain);
  await page.close();
  await r.stop();
});

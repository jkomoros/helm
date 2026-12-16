import { assert, assertEquals, assertRejects, assertThrows } from "@std/assert";
import { AgentHost } from "../src/host/host.ts";
import type { SessionTool } from "../src/host/driver.ts";
import { Store } from "../src/host/store.ts";
import { Enrolment, parseCode } from "../src/machines/enrolment.ts";
import {
  Executor,
  type Finished,
  OutputBuffer,
} from "../src/machines/executor.ts";
import { homeAddress, MachineLink, whyRefused } from "../src/machines/link.ts";
import { Machines } from "../src/machines/machines.ts";
import { parseClientMessage } from "../src/web/protocol.ts";
import { PageAssets } from "../src/web/assets.ts";
import { serve } from "../src/web/server.ts";
import { FakeDriver } from "./fake-driver.ts";

/** Resolves once `check` holds, looking again each time the loop turns. */
async function until(check: () => boolean, what: string): Promise<void> {
  for (let tries = 0; tries < 1000; tries++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`never happened: ${what}`);
}

/** helm on loopback with one machine, `laptop`, linked to it for real. */
async function rig({ graceMs = 60_000, silenceMs, localKey }: {
  graceMs?: number;
  silenceMs?: number;
  localKey?: string;
} = {}) {
  const dir = Deno.makeTempDirSync({ prefix: "helm-machines-" });
  const enrolment = new Enrolment(dir);
  const { name, key } = parseCode(await enrolment.add("laptop"));
  const store = new Store(":memory:");
  const driver = new FakeDriver();
  const codex = new FakeDriver("codex");
  let machines: Machines;
  let host: AgentHost;
  const sockets: WebSocket[] = [];
  let reachable = true;
  const open = async () => {
    machines = new Machines(enrolment, { graceMs, silenceMs });
    host = new AgentHost({
      store,
      machines,
      drivers: [driver, codex],
      config: {
        profiles: ["~/.claude"],
        defaultProfile: "~/.claude",
        defaultMode: "auto",
        defaultSandbox: false,
        idleReleaseMinutes: 0,
      },
      resolveRepo: (cwd) => ({ repoRoot: cwd, externalGitDir: null }),
    });
    await host.start();
  };
  await open();
  const server = serve({
    get host() {
      return host;
    },
    machines: {
      authenticate: async (who, code) =>
        reachable && await machines.authenticate(who, code),
      attach(who, socket) {
        sockets.push(socket);
        machines.attach(who, socket);
      },
    },
    port: 0,
    allowedLogins: ["alice@example.com"],
    localKey,
    assets: new PageAssets({ script: "", styles: "" }, "test"),
  });
  const home = `http://127.0.0.1:${server.port}`;
  const link = new MachineLink({ home, name, key }, { log: () => {} });
  const connected = () => machines.list()[0]?.connected === true;
  const command = async (body: Record<string, unknown>) => {
    const message = parseClientMessage(
      JSON.stringify({
        type: "command",
        command: { id: crypto.randomUUID(), ...body },
      }),
      "alice@example.com",
    );
    assert(message.type === "command");
    return await host.execute(message.command);
  };
  return {
    dir,
    enrolment,
    store,
    driver,
    link,
    home,
    name,
    key,
    command,
    connected,
    get host() {
      return host;
    },
    /** Connects as the laptop, with a socket that does what a test says. */
    async raw(code = key): Promise<WebSocket> {
      const socket = new WebSocket(`${home.replace("http", "ws")}/machine`, {
        headers: { "x-helm-machine": "laptop", "x-helm-machine-key": code },
      } as unknown as string[]);
      await new Promise((resolve) => (socket.onopen = resolve));
      socket.send(JSON.stringify({
        type: "hello",
        host: "raw",
        running: [],
        finished: [],
      }));
      await until(connected, "the raw socket is taken for the machine");
      return socket;
    },
    async link_up() {
      link.start();
      await until(connected, "the machine connects");
    },
    /** Cuts the link, and with `stay` keeps it from coming back. */
    async cut(stay = false) {
      reachable = !stay;
      sockets.at(-1)!.close();
      await until(() => !connected(), "the link is seen to be gone");
    },
    async back() {
      reachable = true;
      await until(connected, "the machine connects again");
    },
    /** As a restart of helm: the same store, and nothing else. */
    async restartHome() {
      machines.close();
      await host.stop();
      await open();
      if (reachable) await until(connected, "the machine finds the new helm");
    },
    /** Starts a session, and returns its id and tools. */
    async session(extra: Record<string, unknown> = {}) {
      const receipt = await command({
        kind: "start",
        cwd: dir,
        prompt: "hi",
        trustDirectory: true,
        ...extra,
      });
      assertEquals(receipt.status, "succeeded", receipt.error?.message);
      const started = [...driver.calls, ...codex.calls].findLast((call) =>
        call.method === "startSession" && call.id === receipt.sessionId
      );
      assert(started?.method === "startSession");
      const tools = new Map(
        (started.input.tools ?? []).map((tool): [string, SessionTool] => [
          tool.name,
          tool,
        ]),
      );
      return {
        id: receipt.sessionId!,
        tools,
        run: (line: string, more: Record<string, unknown> = {}) =>
          tools.get("run_on_machine")!.run({
            machine: "laptop",
            command: line,
            ...more,
          }),
        check: async () => (await tools.get("check_machines")!.run({})).text,
        allow: (allowed = true) =>
          command({
            kind: "set-machine",
            sessionId: receipt.sessionId,
            machine: "laptop",
            allowed,
          }),
      };
    },
    async stop() {
      await link.stop();
      machines.close();
      await server.stop();
      await host.stop();
      store.close();
      Deno.removeSync(dir, { recursive: true });
    },
  };
}

Deno.test("a command runs on the machine only for a session given it", async () => {
  const helm = await rig();
  try {
    await helm.link_up();
    const session = await helm.session();
    const other = await helm.session();
    const refused = await session.run(`touch ${helm.dir}/no`);
    assert(refused.isError && refused.text.includes("has not let"));

    assertEquals((await session.allow()).status, "succeeded");
    const ran = await session.run("pwd; echo oops >&2; exit 3", {
      cwd: helm.dir,
    });
    assert(ran.isError);
    assert(ran.text.startsWith("Exit code 3."), ran.text);
    assert(ran.text.includes(helm.dir) && ran.text.includes("oops"));
    assertEquals((await session.run("echo hi")).text, "Exit code 0.\n\nhi\n");

    // What one session was given, another was not.
    assert((await other.run(`touch ${helm.dir}/no`)).isError);
    await session.allow(false);
    assert((await session.run(`touch ${helm.dir}/no`)).isError);
    assertThrows(() => Deno.statSync(`${helm.dir}/no`), Deno.errors.NotFound);

    // The log says who gave it and who took it back.
    const said = helm.host.eventsTail(session.id, 100).events
      .filter((event) => event.kind === "helm.machine")
      .map((event) => event.native);
    const issuedBy = "alice@example.com";
    assertEquals(said, [
      { machine: "laptop", allowed: true, issuedBy },
      { machine: "laptop", allowed: false, issuedBy },
    ]);
  } finally {
    await helm.stop();
  }
});

Deno.test("sandboxed, Codex and unknown-machine grants are refused", async () => {
  const helm = await rig();
  try {
    const sandboxed = await helm.session({ sandbox: true });
    assertEquals((await sandboxed.allow()).error?.code, "sandboxed");
    const codex = await helm.session({ provider: "codex" });
    assertEquals(codex.tools.size, 0);
    assertEquals((await codex.allow()).error?.code, "machines-not-offered");
    const session = await helm.session();
    const receipt = await helm.command({
      kind: "set-machine",
      sessionId: session.id,
      machine: "elsewhere",
      allowed: true,
    });
    assertEquals(receipt.error?.code, "no-machine");
  } finally {
    await helm.stop();
  }
});

Deno.test("a session that works out claims gets no tools and no machine", async () => {
  const helm = await rig();
  try {
    const { id } = helm.store.createSession({
      id: "claims-run",
      provider: "claude",
      title: "Claims",
      cwd: helm.dir,
      repoRoot: helm.dir,
      profile: "~/.claude",
      mode: "default",
      sandbox: false,
      sandboxWritePaths: [],
      role: "claims",
    });
    const receipt = await helm.command({
      kind: "set-machine",
      sessionId: id,
      machine: "laptop",
      allowed: true,
    });
    assertEquals(receipt.error?.code, "machines-not-offered");
  } finally {
    await helm.stop();
  }
});

Deno.test("a name linked again is a new machine, which no session was given", async () => {
  const helm = await rig();
  try {
    await helm.link_up();
    const session = await helm.session();
    await session.allow();
    const machinesOf = () =>
      helm.host.listSessions().find(({ id }) => id === session.id)!.machines;
    assertEquals(machinesOf(), ["laptop"]);
    helm.enrolment.remove("laptop");
    assertEquals(machinesOf(), undefined);
    await new Promise((resolve) => setTimeout(resolve, 5));
    await helm.enrolment.add("laptop");
    assertEquals(machinesOf(), undefined);
    assert((await session.run("true")).text.includes("has not let"));
    // The Mac that had the name has the old code, so it cannot come back.
    assert(
      (await whyRefused({ home: helm.home, name: helm.name, key: helm.key }))
        ?.startsWith("403"),
    );
  } finally {
    await helm.stop();
  }
});

Deno.test("only a linked machine is let in, and no page", async () => {
  const helm = await rig({ localKey: "a".repeat(64) });
  try {
    const get = async (headers: Record<string, string>) => {
      const response = await fetch(`${helm.home}/machine`, { headers });
      await response.body?.cancel();
      return response.status;
    };
    const good = {
      "tailscale-user-login": "alice@example.com",
      "x-helm-machine": "laptop",
      "x-helm-machine-key": helm.key,
    };
    // Everything but the WebSocket is in order.
    assertEquals(await get(good), 426);
    assertEquals(
      await get({ ...good, "x-helm-machine-key": "0".repeat(64) }),
      403,
    );
    assertEquals(await get({ ...good, "x-helm-machine": "constructor" }), 403);
    assertEquals(await get({ ...good, origin: helm.home }), 403);
    assertEquals(
      await get({ ...good, "tailscale-user-login": "eve@example.com" }),
      403,
    );
    // Straight from this Mac, the machine's code does not replace the key.
    const { "tailscale-user-login": _, ...local } = good;
    assertEquals(await get(local), 403);
    assertEquals(
      await get({ ...local, "x-helm-key": "a".repeat(64) }),
      426,
    );
    assert(
      !Deno.readTextFileSync(`${helm.dir}/machines.json`).includes(helm.key),
    );
  } finally {
    await helm.stop();
  }
});

Deno.test("a short break in the link does not show", async () => {
  const helm = await rig();
  try {
    await helm.link_up();
    const session = await helm.session();
    await session.allow();
    const ran = session.run(
      `until [ -e ${helm.dir}/go ]; do sleep 0.05; done; echo through`,
    );
    await helm.cut();
    Deno.writeTextFileSync(`${helm.dir}/go`, "");
    assertEquals((await ran).text, "Exit code 0.\n\nthrough\n");
    assert(!(await session.check()).includes("through"));
  } finally {
    await helm.stop();
  }
});

Deno.test("a long break is told as one, and the result is kept for later", async () => {
  const helm = await rig({ graceMs: 50 });
  try {
    await helm.link_up();
    const session = await helm.session();
    const other = await helm.session();
    await session.allow();
    await other.allow();
    const ran = session.run(
      `until [ -e ${helm.dir}/go ]; do sleep 0.05; done; echo through`,
    );
    await helm.cut(true);
    const lost = await ran;
    assert(lost.isError && lost.text.includes("lost contact"), lost.text);
    assert((await session.run("true")).text.includes("Nothing was run"));
    assert((await session.check()).includes("may be running or done"));
    Deno.writeTextFileSync(`${helm.dir}/go`, "");
    await helm.back();
    let report = "";
    for (let tries = 0; tries < 500 && !report.includes("Exit code"); tries++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
      assert(!(await other.check()).includes("through"), "another's result");
      report = await session.check();
    }
    assert(report.includes("Exit code 0."), report);
    assert(!(await session.check()).includes("through"), "reported once");
  } finally {
    await helm.stop();
  }
});

Deno.test("a restart of helm finds what its sessions had running", async () => {
  const helm = await rig();
  try {
    await helm.link_up();
    const session = await helm.session();
    await session.allow();
    session.run(
      `until [ -e ${helm.dir}/go ]; do sleep 0.05; done; echo through`,
    );
    await helm.restartHome();
    await helm.command({
      kind: "prompt",
      sessionId: session.id,
      text: "carry on",
    });
    // The fake provider never said it had the session, so it is started anew.
    const started = helm.driver.calls.at(-1);
    assert(started?.method === "startSession");
    const check = async () =>
      (await started.input.tools!.find((tool) =>
        tool.name === "check_machines"
      )!.run({})).text;
    assert((await check()).includes("Still running"));
    Deno.writeTextFileSync(`${helm.dir}/go`, "");
    let report = "";
    for (let tries = 0; tries < 500 && !report.includes("Exit code"); tries++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
      report = await check();
    }
    assert(report.includes("Exit code 0."), report);
  } finally {
    await helm.stop();
  }
});

Deno.test("stopping a session or taking the machine back stops its command", async () => {
  const helm = await rig();
  try {
    await helm.link_up();
    const session = await helm.session();
    for (
      const stop of [
        () => helm.command({ kind: "interrupt", sessionId: session.id }),
        () => session.allow(false),
      ]
    ) {
      await session.allow();
      const pid = `${helm.dir}/pid`;
      // A child of the shell's, which has to go with it.
      const ran = session.run(`sleep 300 & echo $! > ${pid}; wait`);
      await until(() => {
        try {
          return Deno.readTextFileSync(pid).trim() !== "";
        } catch {
          return false;
        }
      }, "it starts");
      const child = Number(Deno.readTextFileSync(pid));
      await stop();
      assert((await ran).text.startsWith("Stopped by the user."));
      assertThrows(() => Deno.kill(child, "SIGCONT"));
      Deno.removeSync(pid);
    }
  } finally {
    await helm.stop();
  }
});

Deno.test("the executor bounds time, output and what it waits for", async () => {
  const done: Finished[] = [];
  const executor = new Executor((finished) => done.push(finished));
  const start = (id: string, command: string, timeoutMs = 60_000, cwd = "/") =>
    executor.run({ id, sessionId: "s", command, timeoutMs, cwd });
  const result = async (id: string) => {
    const find = () => done.find((each) => each.result.id === id);
    await until(() => find() !== undefined, `${id} ends`);
    return find()!.result;
  };
  start("slow", "echo begun; sleep 300", 1500);
  assertEquals(await result("slow"), {
    id: "slow",
    exitCode: null,
    output: "begun\n",
    cutShort: "timeout",
  });
  start("nowhere", "true", 60_000, "/no/such/place");
  assertEquals((await result("nowhere")).cutShort, "not-started");
  // Something left in the background, still holding the output, is not
  // waited for.
  start("daemon", "sleep 300 & echo $!");
  const daemon = Number((await result("daemon")).output);
  Deno.kill(daemon, "SIGTERM");
  // An id is run once.
  start("daemon", "echo twice");
  assertEquals(executor.running(), []);
  assertEquals(done.length, 3);
  executor.collected("slow");
  assertEquals(
    executor.finished().map(({ result }) => result.id),
    ["nowhere", "daemon"],
  );

  const buffer = new OutputBuffer();
  for (let line = 0; line < 20_000; line++) buffer.add(`line ${line}\n`);
  const text = buffer.toString();
  assert(text.length < 61_000);
  assert(text.startsWith("line 0\n") && text.endsWith("line 19999\n"));
  assert(text.includes("characters left out"));
});

Deno.test("home is an https address, and a code is a name and a key", async () => {
  assertEquals(
    homeAddress("mini.example.ts.net:4780"),
    "https://mini.example.ts.net:4780",
  );
  assertEquals(
    homeAddress("https://mini.example.ts.net:4780/#/s/1"),
    "https://mini.example.ts.net:4780",
  );
  assertThrows(() => homeAddress("http://mini.example.ts.net:4780"));
  assertThrows(() => parseCode("laptop"));
  const dir = Deno.makeTempDirSync();
  try {
    const enrolment = new Enrolment(dir);
    await enrolment.add("laptop");
    await assertRejects(() => enrolment.add("laptop"));
    await assertRejects(() => enrolment.add("My Laptop"));
    assertEquals(enrolment.names(), ["laptop"]);
    // A damaged list is not an empty one.
    Deno.writeTextFileSync(`${dir}/machines.json`, "{");
    assertThrows(() => enrolment.names());
    assertEquals(
      await new Machines(enrolment).authenticate("laptop", "x"),
      false,
    );
  } finally {
    Deno.removeSync(dir, { recursive: true });
  }
});

Deno.test("a machine removed is cut off, though its name is linked again", async () => {
  const helm = await rig();
  try {
    await helm.link_up();
    const session = await helm.session();
    helm.enrolment.remove("laptop");
    await new Promise((resolve) => setTimeout(resolve, 5));
    await helm.enrolment.add("laptop");
    await session.allow();
    const ran = await session.run(`touch ${helm.dir}/no`);
    assert(ran.text.includes("Nothing was run"), ran.text);
    assert(!helm.connected());
    assertThrows(() => Deno.statSync(`${helm.dir}/no`), Deno.errors.NotFound);
  } finally {
    await helm.stop();
  }
});

Deno.test("a machine that falls silent counts as gone, its socket open or not", async () => {
  const helm = await rig({ graceMs: 30, silenceMs: 150 });
  try {
    const socket = await helm.raw();
    const session = await helm.session();
    await session.allow();
    const ran = await session.run("true");
    assert(ran.text.includes("lost contact"), ran.text);
    assert(!helm.connected());
    socket.close();
  } finally {
    await helm.stop();
  }
});

Deno.test("a machine taken back while away stops its command on return, helm restarted or not", async () => {
  for (const restart of [false, true]) {
    for (const how of ["revoke", "archive"]) {
      const helm = await rig({ graceMs: 30 });
      try {
        await helm.link_up();
        const session = await helm.session();
        await session.allow();
        const pid = `${helm.dir}/pid`;
        const ran = session.run(`echo $$ > ${pid}; sleep 300`);
        const read = () => {
          try {
            return Number(Deno.readTextFileSync(pid));
          } catch {
            return 0;
          }
        };
        await until(() => read() > 0, "it starts");
        await helm.cut(true);
        await ran;
        if (how === "revoke") await session.allow(false);
        else {
          await helm.command({
            kind: "archive",
            sessionId: session.id,
            archived: true,
          });
        }
        if (restart) await helm.restartHome();
        await helm.back();
        await until(() => {
          try {
            Deno.kill(read(), "SIGCONT");
            return false;
          } catch {
            return true;
          }
        }, `it stops: ${how}, restart ${restart}`);
      } finally {
        await helm.stop();
      }
    }
  }
});

Deno.test("a live session can use a machine linked after it started", async () => {
  const helm = await rig();
  try {
    helm.enrolment.remove("laptop");
    const session = await helm.session();
    const { key } = parseCode(await helm.enrolment.add("laptop"));
    const socket = await helm.raw(key);
    socket.onmessage = ({ data }) => {
      const { type, command } = JSON.parse(data);
      if (type !== "run") return;
      const result = { exitCode: 0, output: "late", cutShort: null };
      const done = JSON.stringify({ type: "done", command, result });
      // Twice, as when home's word that it was collected is lost.
      socket.send(done);
      socket.send(done);
    };
    await session.allow();
    assertEquals((await session.run("x")).text, "Exit code 0.\n\nlate");
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert(!(await session.check()).includes("late"), "reported once");
    socket.close();
    await until(() => !helm.connected(), "it goes");
  } finally {
    await helm.stop();
  }
});

Deno.test("a command does not outlive the program that runs it", async () => {
  const module = new URL("../src/machines/executor.ts", import.meta.url).href;
  const program = `
    import { Executor } from ${JSON.stringify(module)};
    new Executor(() => {}).run({
      id: "a", sessionId: "s", timeoutMs: 60000,
      command: "echo $$ > " + Deno.args[0] + "; sleep 300",
    });
    setInterval(() => {}, 1000);`;
  const dir = Deno.makeTempDirSync();
  const pid = `${dir}/pid`;
  Deno.writeTextFileSync(`${dir}/run.ts`, program);
  const child = new Deno.Command(Deno.execPath(), {
    args: ["run", "-A", "--no-lock", `${dir}/run.ts`, pid],
    stdout: "null",
    stderr: "null",
  }).spawn();
  const read = () => {
    try {
      return Number(Deno.readTextFileSync(pid));
    } catch {
      return 0;
    }
  };
  await until(() => read() > 0, "it starts");
  child.kill("SIGKILL");
  await child.status;
  await until(() => {
    try {
      Deno.kill(read(), "SIGCONT");
      return false;
    } catch {
      return true;
    }
  }, "the command goes with it");
  Deno.removeSync(dir, { recursive: true });
});

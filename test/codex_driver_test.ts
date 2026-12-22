import { assert, assertEquals } from "@std/assert";
import { CodexDriver, codexEnv } from "../src/host/codex-driver.ts";
import type { RpcMessage, RpcProcess } from "../src/host/json-rpc.ts";
import type {
  DriverCallbacks,
  PermissionDecision,
  PermissionRequest,
  SessionContext,
} from "../src/host/driver.ts";

/** An async queue of messages the fake app-server writes. */
class Outbox implements AsyncIterable<RpcMessage> {
  #items: RpcMessage[] = [];
  #wake: (() => void) | null = null;
  #ended = false;

  push(message: RpcMessage): void {
    this.#items.push(message);
    this.#wake?.();
  }

  end(): void {
    this.#ended = true;
    this.#wake?.();
  }

  async *[Symbol.asyncIterator](): AsyncGenerator<RpcMessage> {
    while (true) {
      while (this.#items.length > 0) yield this.#items.shift()!;
      if (this.#ended) return;
      await new Promise<void>((resolve) => (this.#wake = resolve));
      this.#wake = null;
    }
  }
}

/**
 * Plays `codex app-server`: answers the requests the driver makes the way
 * the real one did in the live check of 2026-12-15 (Codex 0.163.0), and lets
 * the test send notifications and server requests of its own.
 */
class FakeAppServer implements RpcProcess {
  received: RpcMessage[] = [];
  killed = false;
  outbox = new Outbox();
  messages = this.outbox;
  cwd: string;
  env: Record<string, string>;
  /** A turn `turn/steer` can reach. */
  activeTurn: string | null = null;
  turns = 0;
  failMethod: string | null = null;

  constructor(cwd: string, env: Record<string, string>) {
    this.cwd = cwd;
    this.env = env;
  }

  send(message: RpcMessage): void {
    this.received.push(message);
    if (typeof message.method !== "string" || !("id" in message)) return;
    const reply = (result: unknown) =>
      queueMicrotask(() => this.outbox.push({ id: message.id, result }));
    if (message.method === this.failMethod) {
      queueMicrotask(() =>
        this.outbox.push({
          id: message.id,
          error: { code: -32600, message: `no ${message.method}` },
        })
      );
      return;
    }
    const params = message.params as Record<string, unknown>;
    switch (message.method) {
      case "initialize":
        return reply({ userAgent: "fake/0.163.0", codexHome: "/home/.codex" });
      case "thread/start":
        return reply({ thread: { id: "thread-1", model: "gpt-6-astra" } });
      case "thread/resume":
        return reply({ thread: { id: params.threadId } });
      case "turn/start": {
        const turn = `turn-${++this.turns}`;
        reply({ turn: { id: turn, status: "inProgress" } });
        this.activeTurn = turn;
        queueMicrotask(() =>
          this.notify("turn/started", {
            threadId: params.threadId,
            turn: { id: turn, status: "inProgress" },
          })
        );
        return;
      }
      case "turn/steer":
        if (params.expectedTurnId !== this.activeTurn) {
          queueMicrotask(() =>
            this.outbox.push({
              id: message.id,
              error: { code: -32600, message: "no active turn" },
            })
          );
          return;
        }
        return reply({ turnId: this.activeTurn });
      case "turn/interrupt":
        return reply({});
      case "model/list":
        return reply({
          data: [
            {
              id: "gpt-6.1-terra",
              model: "gpt-6.1-terra",
              displayName: "GPT-6.1 Terra",
              description: "Efficient.",
              hidden: false,
              isDefault: true,
            },
            {
              id: "gpt-6-astra",
              model: "gpt-6-astra",
              displayName: "GPT-6 Astra",
              description: "Deep.",
              hidden: false,
              isDefault: false,
            },
            {
              id: "old",
              model: "old",
              displayName: "Old",
              description: "",
              hidden: true,
              isDefault: false,
            },
          ],
          nextCursor: null,
        });
      case "config/read":
        return reply({ config: { model: "gpt-6-astra" } });
      case "account/read":
        return reply({
          account: {
            type: "chatgpt",
            email: "me@example.com",
            planType: "pro",
          },
          requiresOpenaiAuth: true,
        });
      default:
        queueMicrotask(() =>
          this.outbox.push({
            id: message.id,
            error: { code: -32601, message: "unknown" },
          })
        );
    }
  }

  notify(method: string, params: Record<string, unknown>): void {
    if (method === "turn/completed") this.activeTurn = null;
    this.outbox.push({ method, params });
  }

  /** The app-server asks the client something. */
  ask(id: number, method: string, params: Record<string, unknown>): void {
    this.outbox.push({ id, method, params });
  }

  stderr(): string[] {
    return ["a line of stderr"];
  }

  kill(): void {
    this.killed = true;
    this.outbox.end();
  }

  /** What the driver sent, by method. */
  sent(method: string): RpcMessage[] {
    return this.received.filter((message) => message.method === method);
  }

  /** The driver's answer to a request of the app-server's. */
  answer(id: number): RpcMessage | undefined {
    return this.received.find((message) =>
      message.id === id && !("method" in message)
    );
  }
}

const context: SessionContext = {
  cwd: "/work",
  mode: "auto",
  sandbox: false,
};

function rig(allowBypassPermissions = false, failMethod: string | null = null) {
  const servers: FakeAppServer[] = [];
  const events: unknown[] = [];
  const closed: { id: string; error?: string }[] = [];
  const asked: { request: PermissionRequest; signal: AbortSignal }[] = [];
  let answer: (decision: PermissionDecision) => void = () => {};
  const callbacks: DriverCallbacks = {
    onEvent: (_id, event) => events.push(event),
    onPermissionRequest: (request, signal) => {
      asked.push({ request, signal });
      return new Promise((resolve) => (answer = resolve));
    },
    onSessionClosed: (id, error) => closed.push({ id, error }),
  };
  const driver = new CodexDriver({
    executable: "/opt/codex/bin/codex",
    allowBypassPermissions,
    baseEnv: { PATH: "/usr/bin", HOME: "/home/me", OPENAI_API_KEY: "sk-no" },
    spawn: ({ cwd, env }) => {
      const server = new FakeAppServer(cwd, env);
      server.failMethod = failMethod;
      servers.push(server);
      return server;
    },
  });
  driver.start(callbacks);
  return {
    driver,
    servers,
    events,
    closed,
    asked,
    answer: (decision: PermissionDecision) => answer(decision),
  };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

Deno.test("the environment loses API keys and Codex's own variables", () => {
  const env = codexEnv(
    {
      PATH: "/usr/bin",
      OPENAI_API_KEY: "sk",
      CODEX_API_KEY: "ck",
      CODEX_HOME: "/elsewhere",
      CODEX_SANDBOX: "seatbelt",
      CLAUDECODE: "1",
      XPC_SERVICE_NAME: "helm",
      KEEP: "yes",
    },
    undefined,
    "/nvm/bin/codex",
  );
  assertEquals(env, { PATH: "/nvm/bin:/usr/bin", KEEP: "yes" });
  assertEquals(
    codexEnv({}, "/home/me/.codex-work", "/x/codex").CODEX_HOME,
    "/home/me/.codex-work",
  );
});

Deno.test("a session starts a thread in its mode and sends the first turn", async () => {
  const { driver, servers, events } = rig();
  const result = await driver.startSession("s1", {
    ...context,
    model: "gpt-6-astra",
    text: "reply with the word ok",
  });
  assertEquals(result.status, "succeeded");
  assertEquals(result.providerSessionId, "thread-1");
  const [server] = servers;
  assertEquals(server.cwd, "/work");
  assertEquals(server.env.OPENAI_API_KEY, undefined);
  assertEquals(server.env.CODEX_HOME, undefined);
  assertEquals(server.received.map((m) => m.method), [
    "initialize",
    "initialized",
    "thread/start",
    "turn/start",
  ]);
  assertEquals(server.sent("thread/start")[0].params, {
    cwd: "/work",
    sandbox: "workspace-write",
    approvalPolicy: "on-request",
    // Codex's own auto-review answers escalations in auto, as Claude's
    // classifier does in Claude's.
    approvalsReviewer: "auto_review",
    model: "gpt-6-astra",
  });
  assertEquals(server.sent("turn/start")[0].params, {
    threadId: "thread-1",
    input: [{
      type: "text",
      text: "reply with the word ok",
      text_elements: [],
    }],
  });
  await tick();
  // Notifications go to the host verbatim.
  assertEquals(events, [{
    method: "turn/started",
    params: {
      threadId: "thread-1",
      turn: { id: "turn-1", status: "inProgress" },
    },
  }]);
  assert(driver.isLive("s1"));
  await driver.stop();
});

Deno.test("each mode is Codex's own preset; full access only when allowed", async () => {
  assertEquals(rig().driver.source.capabilities.modes, ["read-only", "auto"]);
  const { driver, servers } = rig(true);
  assertEquals(driver.source.capabilities.modes, [
    "read-only",
    "auto",
    "full-access",
  ]);
  await driver.startSession("s1", {
    ...context,
    mode: "full-access",
    text: "x",
  });
  await driver.startSession("s2", { ...context, mode: "read-only", text: "x" });
  const params = servers.map((server) => server.sent("thread/start")[0].params);
  assertEquals(params.map((p) => (p as Record<string, unknown>).sandbox), [
    "danger-full-access",
    "read-only",
  ]);
  assertEquals(
    params.map((p) => (p as Record<string, unknown>).approvalPolicy),
    ["never", "on-request"],
  );
  // Read only is the human's to answer, whatever the profile's config says.
  assertEquals(
    params.map((p) => (p as Record<string, unknown>).approvalsReviewer),
    ["user", "user"],
  );
  const refused = await rig().driver.startSession("s3", {
    ...context,
    mode: "full-access",
    text: "x",
  });
  assertEquals(refused.error?.code, "mode-not-offered");
  await driver.stop();
});

Deno.test("a message mid-turn steers it; after the turn it starts the next", async () => {
  const { driver, servers } = rig();
  await driver.startSession("s1", { ...context, text: "first" });
  await tick();
  const [server] = servers;
  await driver.prompt("s1", { text: "also this" }, { resume: context });
  assertEquals(server.sent("turn/steer")[0].params, {
    threadId: "thread-1",
    input: [{ type: "text", text: "also this", text_elements: [] }],
    expectedTurnId: "turn-1",
  });
  server.notify("turn/completed", {
    threadId: "thread-1",
    turn: { id: "turn-1", status: "completed" },
  });
  await tick();
  await driver.prompt("s1", { text: "next" }, { resume: context });
  assertEquals(server.sent("turn/start").length, 2);
  await driver.stop();
});

Deno.test("an interrupt names the running turn", async () => {
  const { driver, servers } = rig();
  await driver.startSession("s1", { ...context, text: "go" });
  await tick();
  assertEquals((await driver.cancel("s1")).status, "succeeded");
  assertEquals(servers[0].sent("turn/interrupt")[0].params, {
    threadId: "thread-1",
    turnId: "turn-1",
  });
  await driver.stop();
});

Deno.test("a released session resumes its thread, in a mode changed meanwhile", async () => {
  const { driver, servers, closed } = rig(true);
  await driver.startSession("s1", { ...context, text: "go" });
  await tick();
  servers[0].notify("turn/completed", {
    threadId: "thread-1",
    turn: { id: "turn-1", status: "completed" },
  });
  await tick();
  // A new mode needs the thread loaded again, once no turn is running.
  assertEquals((await driver.setMode("s1", "full-access")).status, "succeeded");
  const resumed = await driver.prompt("s1", { text: "more" }, {
    resume: {
      ...context,
      mode: "full-access",
      providerSessionId: "thread-1",
      configDir: "/home/me/.codex-work",
    },
  });
  assertEquals(resumed.status, "succeeded");
  assert(servers[0].killed);
  assertEquals(closed, [{ id: "s1", error: undefined }]);
  const second = servers[1];
  assertEquals(second.env.CODEX_HOME, "/home/me/.codex-work");
  assertEquals(second.sent("thread/resume")[0].params, {
    threadId: "thread-1",
    cwd: "/work",
    sandbox: "danger-full-access",
    approvalPolicy: "never",
    approvalsReviewer: "user",
    excludeTurns: true,
  });
  await driver.stop();
});

Deno.test("a command approval is asked once and answered only once, without amendments", async () => {
  const { driver, servers, asked, answer } = rig();
  await driver.startSession("s1", { ...context, text: "go" });
  const [server] = servers;
  server.ask(7, "item/commandExecution/requestApproval", {
    threadId: "thread-1",
    turnId: "turn-1",
    itemId: "call-1",
    startedAtMs: 1,
    command: "rm -rf build",
    cwd: "/work",
    reason: "needs to write outside the sandbox",
    proposedExecpolicyAmendment: ["rm"],
  });
  await tick();
  const [{ request }] = asked;
  assertEquals(request.tool, "Shell");
  assertEquals(request.id, "call-1");
  assertEquals(request.title, "needs to write outside the sandbox");
  assertEquals(request.input, {
    command: "rm -rf build",
    cwd: "/work",
    reason: "needs to write outside the sandbox",
    proposedExecpolicyAmendment: ["rm"],
  });
  answer({ outcome: "allow" });
  await tick();
  assertEquals(server.answer(7)?.result, { decision: "accept" });
  await driver.stop();
});

Deno.test("a file change approval shows the changes and a denial declines it", async () => {
  const { driver, servers, asked, answer } = rig();
  await driver.startSession("s1", { ...context, text: "go" });
  const [server] = servers;
  const changes = [{
    path: "/work/a.ts",
    kind: { type: "update" },
    diff: "+x",
  }];
  server.notify("item/started", {
    threadId: "thread-1",
    item: { type: "fileChange", id: "patch-1", changes, status: "inProgress" },
  });
  server.ask(8, "item/fileChange/requestApproval", {
    threadId: "thread-1",
    turnId: "turn-1",
    itemId: "patch-1",
    startedAtMs: 1,
    reason: null,
  });
  await tick();
  assertEquals(asked[0].request.tool, "Edit");
  assertEquals(asked[0].request.input, { changes });
  answer({ outcome: "deny", message: "no", note: "keep a.ts" });
  await tick();
  assertEquals(server.answer(8)?.result, { decision: "decline" });
  // The note reaches the agent in the turn that asked.
  assertEquals(
    (server.sent("turn/steer")[0].params as Record<string, unknown>).input,
    [{
      type: "text",
      text: "The user denied the Edit request and said: keep a.ts",
      text_elements: [],
    }],
  );
  await driver.stop();
});

Deno.test("a request Codex settles itself is withdrawn, and not answered again", async () => {
  const { driver, servers, asked, answer } = rig();
  await driver.startSession("s1", { ...context, text: "go" });
  const [server] = servers;
  server.ask(9, "item/commandExecution/requestApproval", {
    threadId: "thread-1",
    itemId: "call-2",
    command: "make",
  });
  await tick();
  server.notify("serverRequest/resolved", {
    threadId: "thread-1",
    requestId: 9,
  });
  await tick();
  assert(asked[0].signal.aborted);
  answer({ outcome: "deny" });
  await tick();
  assertEquals(server.answer(9), undefined);
  await driver.stop();
});

Deno.test("a request that is not about an act is refused, not held", async () => {
  const { driver, servers, asked } = rig();
  await driver.startSession("s1", { ...context, text: "go" });
  servers[0].ask(10, "account/chatgptAuthTokens/refresh", {});
  await tick();
  assertEquals(asked, []);
  assert(isRecordWithError(servers[0].answer(10)));
  await driver.stop();
});

function isRecordWithError(message: RpcMessage | undefined): boolean {
  return typeof message?.error === "object" && message.error !== null;
}

Deno.test("the models listed mark the profile's configured one as default, and leave hidden ones out", async () => {
  const { driver, servers } = rig();
  const { models, account } = await driver.describeProfile(
    "/home/me/.codex-work",
  );
  assertEquals(account, {
    email: "me@example.com",
    plan: "pro",
    organization: null,
  });
  // Asking for a refresh would have Codex use the refresh token.
  assertEquals(servers[0].sent("account/read")[0].params, {});
  assertEquals(servers[0].env.CODEX_HOME, "/home/me/.codex-work");
  assert(servers[0].killed);
  assertEquals(
    models.map((m) => [m.id, m.label, m.secondary, m.default]),
    [
      ["gpt-6.1-terra", "GPT-6.1 Terra", false, false],
      ["gpt-6-astra", "GPT-6 Astra", false, true],
    ],
  );
});

Deno.test("an app-server that exits on its own closes the session with an error", async () => {
  const { driver, servers, closed } = rig();
  await driver.startSession("s1", { ...context, text: "go" });
  servers[0].outbox.end();
  await tick();
  await tick();
  assertEquals(closed.length, 1);
  assert(closed[0].error?.includes("Codex app-server exited."));
  assert(!driver.isLive("s1"));
});

Deno.test("a thread that cannot be resumed fails the prompt, with stderr", async () => {
  const { driver } = rig(false, "thread/resume");
  const result = await driver.prompt("s1", { text: "go" }, {
    resume: { ...context, providerSessionId: "gone" },
  });
  assertEquals(result.status, "failed");
  assertEquals(result.error?.code, "resume-failed");
  assert(result.error?.message.includes("a line of stderr"));
  assert(!driver.isLive("s1"));
});

Deno.test("a sub-agent's thread is steered, started and interrupted by its own id", async () => {
  const { driver, servers } = rig();
  await driver.startSession("s1", { ...context, text: "go" });
  await tick();
  const [server] = servers;
  server.notify("thread/started", { thread: { id: "child" } });
  server.notify("turn/started", {
    threadId: "child",
    turn: { id: "turn-c", status: "inProgress" },
  });
  await tick();
  server.activeTurn = "turn-c";
  const steered = await driver.messageSubagent(
    "s1",
    { threadId: "child" },
    "a",
  );
  assertEquals(steered.result, { steered: true });
  assertEquals(server.sent("turn/steer")[0].params, {
    threadId: "child",
    input: [{ type: "text", text: "a", text_elements: [] }],
    expectedTurnId: "turn-c",
  });
  assertEquals(
    (await driver.stopSubagent("s1", { threadId: "child" })).status,
    "succeeded",
  );
  assertEquals(server.sent("turn/interrupt")[0].params, {
    threadId: "child",
    turnId: "turn-c",
  });
  // The session's own turn is left alone.
  assertEquals(server.sent("turn/interrupt").length, 1);
  server.notify("turn/completed", {
    threadId: "child",
    turn: { id: "turn-c", status: "interrupted" },
  });
  await tick();
  const started = await driver.messageSubagent(
    "s1",
    { threadId: "child" },
    "b",
  );
  assertEquals(started.result, { steered: false });
  assertEquals(server.sent("turn/start").at(-1)?.params, {
    threadId: "child",
    input: [{ type: "text", text: "b", text_elements: [] }],
  });
  await driver.stop();
  // With its session's process gone, the thread is out of reach.
  const gone = await driver.messageSubagent("s1", { threadId: "child" }, "c");
  assertEquals(gone.status, "unsupported");
});

Deno.test("Codex cannot be told something without a turn", async () => {
  const { driver } = rig();
  await driver.startSession("s1", { ...context, text: "go" });
  await tick();
  const result = await driver.prompt("s1", { text: "fyi", quiet: true }, {
    resume: context,
  });
  assertEquals(result.status, "unsupported");
  await driver.stop();
});

/** A stand-in for helm's tool socket, which records what it leased. */
function fakeServing() {
  const leases: { id: string; revoked: boolean }[] = [];
  return {
    leases,
    serving: {
      lease(id: string) {
        const lease = { id, revoked: false };
        leases.push(lease);
        return {
          server: {
            name: "helm",
            command: "/bin/deno",
            args: ["run", "pipe.ts"],
            env: { HELM_TOOLS_PORT: "1", HELM_TOOLS_KEY: "secret" },
          },
          revoke: () => lease.revoked = true,
        };
      },
    },
  };
}

Deno.test("Codex: helm's tools are an MCP server of the process, the key in its environment", async () => {
  const { leases, serving } = fakeServing();
  const spawned: { args: string[]; env: Record<string, string> }[] = [];
  const driver = new CodexDriver({
    executable: "/opt/codex/bin/codex",
    allowBypassPermissions: false,
    baseEnv: { PATH: "/usr/bin" },
    tools: serving,
    spawn: ({ cwd, env, args }) => {
      spawned.push({ args: args ?? [], env });
      return new FakeAppServer(cwd, env);
    },
  });
  assertEquals(driver.source.capabilities.sessionTools, true);
  driver.start({
    onEvent: () => {},
    onPermissionRequest: () => Promise.resolve({ outcome: "deny" }),
    onSessionClosed: () => {},
  });
  const run = () => Promise.resolve({ text: "" });
  await driver.startSession("s1", {
    ...context,
    text: "go",
    tools: [
      { name: "list_sessions", description: "", parameters: {}, run },
      {
        name: "run_on_machine",
        description: "",
        parameters: {},
        asksPermission: true,
        run,
      },
    ],
    withoutNativeSubagents: true,
  });
  const [{ args, env }] = spawned;
  assertEquals(env.HELM_TOOLS_KEY, "secret");
  assert(!args.join(" ").includes("secret"));
  assert(args.includes('mcp_servers.helm.command="/bin/deno"'));
  assert(args.includes('mcp_servers.helm.args=["run","pipe.ts"]'));
  assert(
    args.includes(
      'mcp_servers.helm.env_vars=["HELM_TOOLS_PORT","HELM_TOOLS_KEY"]',
    ),
  );
  assert(
    args.includes('mcp_servers.helm.default_tools_approval_mode="approve"'),
  );
  assert(
    args.includes(
      'mcp_servers.helm.tools.run_on_machine.approval_mode="prompt"',
    ),
  );
  assert(args.join(" ").includes("--disable multi_agent"));
  await driver.release("s1");
  assertEquals(leases, [{ id: "s1", revoked: true }]);
});

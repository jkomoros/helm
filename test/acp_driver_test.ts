import { assert, assertEquals } from "@std/assert";
import { AcpDriver } from "../src/host/acp-driver.ts";
import {
  ANTIGRAVITY,
  parseAccount,
  parseModels,
  parseUsage,
} from "../src/host/antigravity.ts";
import type {
  PermissionDecision,
  PermissionRequest,
  SessionContext,
} from "../src/host/driver.ts";
import type { RpcMessage, RpcProcess } from "../src/host/json-rpc.ts";
import { normalizeAcpEvent } from "../src/host/normalize.ts";
import { acpEvents } from "./fake-driver.ts";

/** Plays `agy acp` as it answered in the live check of 2026-12-15. */
class FakeAgent implements RpcProcess {
  received: RpcMessage[] = [];
  killed = false;
  failMethod: string | null = null;
  #writer: WritableStreamDefaultWriter<RpcMessage>;
  messages: ReadableStream<RpcMessage>;

  constructor(readonly cwd: string, readonly env: Record<string, string>) {
    const { readable, writable } = new TransformStream<RpcMessage>(
      undefined,
      { highWaterMark: 1000 },
      { highWaterMark: 1000 },
    );
    this.messages = readable;
    this.#writer = writable.getWriter();
  }

  push(message: RpcMessage): void {
    this.#writer.write({ jsonrpc: "2.0", ...message }).catch(() => {});
  }

  notify(params: unknown): void {
    this.push({ method: "session/update", params });
  }

  send(message: RpcMessage): void {
    this.received.push(message);
    const { id, method } = message;
    if (method === this.failMethod) {
      return this.push({
        id,
        error: { code: -32000, message: `no ${method}` },
      });
    }
    switch (method) {
      case "initialize":
        return this.push({ id, result: acpEvents.initialized() });
      case "session/new":
      case "session/resume":
        return this.push({ id, result: acpEvents.opened() });
      case "session/set_mode":
      case "session/set_model":
        return this.push({ id, result: {} });
    }
  }

  sent(method: string): RpcMessage[] {
    return this.received.filter((message) => message.method === method);
  }

  /** Answers the nth prompt it was sent. */
  endTurn(n: number, stopReason = "end_turn"): void {
    this.push({
      id: this.sent("session/prompt")[n].id,
      result: acpEvents.ended(stopReason),
    });
  }

  ask(id: string, toolCall: unknown, options = ONCE): void {
    this.push({
      id,
      method: "session/request_permission",
      params: { sessionId: "acp-1", toolCall, options },
    });
  }

  stderr = () => ["it said why"];
  kill(): void {
    this.killed = true;
    this.#writer.close().catch(() => {});
  }
}

const ONCE = [
  { optionId: "allow", name: "Allow", kind: "allow_once" },
  { optionId: "deny", name: "Deny", kind: "reject_once" },
];

const settle = () => new Promise((resolve) => setTimeout(resolve, 5));
const context: SessionContext = { cwd: "/work", mode: "auto", sandbox: false };

async function rig(
  decide: (request: PermissionRequest) => Promise<PermissionDecision> = () =>
    Promise.resolve({ outcome: "allow" }),
) {
  const agents: FakeAgent[] = [];
  const events: unknown[] = [];
  const closed: (string | undefined)[] = [];
  const signals: AbortSignal[] = [];
  let failMethod: string | null = null;
  const driver = new AcpDriver({
    agent: ANTIGRAVITY,
    executable: "/bin/agy",
    baseEnv: {
      HOME: "/home",
      GEMINI_API_KEY: "k",
      GOOGLE_API_KEY: "k",
      ANTHROPIC_API_KEY: "k",
      CLAUDECODE: "1",
    },
    spawn: ({ cwd, env }) => {
      const agent = new FakeAgent(cwd, env);
      agent.failMethod = failMethod;
      agents.push(agent);
      return agent;
    },
  });
  await driver.start({
    onEvent: (_id, event) => events.push(event),
    onPermissionRequest: (request, signal) => {
      signals.push(signal);
      return decide(request);
    },
    onSessionClosed: (_id, error) => closed.push(error),
  });
  return {
    driver,
    agents,
    events,
    closed,
    signals,
    kinds: () => events.map((event) => normalizeAcpEvent(event).kind),
    fail: (method: string | null) => failMethod = method,
    start: (extra: Partial<SessionContext> = {}) =>
      driver.startSession("s", { ...context, ...extra, text: "go" }),
  };
}

Deno.test("ACP: a session opens in its mode and model, with no key in its environment", async () => {
  const { driver, agents, start, kinds } = await rig();
  const result = await start({ model: "gemini-slow", instructions: "Be kind" });
  assertEquals(result.status, "succeeded");
  assertEquals(result.providerSessionId, "acp-1");
  const [agent] = agents;
  assertEquals(agent.env, { HOME: "/home" });
  assertEquals(agent.received.map((message) => message.method), [
    "initialize",
    "session/new",
    "session/set_mode",
    "session/set_model",
    "session/prompt",
  ]);
  assert(agent.received.every((message) => message.jsonrpc === "2.0"));
  assertEquals(agent.sent("session/new")[0].params, {
    cwd: "/work",
    mcpServers: [],
    _meta: { antigravity: { systemPrompt: { append: "Be kind" } } },
  });
  assertEquals(kinds(), ["acp.initialized", "acp.opened"]);
  await driver.stop();
});

Deno.test("ACP: a message is put together from its chunks when it ends", async () => {
  const { driver, agents, events, kinds, start } = await rig();
  await start();
  events.length = 0;
  const [agent] = agents;
  agent.notify(acpEvents.chunk("Hmm", "step-1", true));
  agent.notify(acpEvents.chunk("Hel", "step-2"));
  // A title can arrive in the middle of a message, and does not end it.
  agent.notify(acpEvents.update("session_info_update", { title: "T" }));
  agent.notify(acpEvents.chunk("lo", "step-2"));
  agent.notify(acpEvents.command("c1", "ls"));
  agent.notify(acpEvents.chunk("Bye", "step-3"));
  agent.endTurn(0);
  await settle();
  assertEquals(kinds(), [
    "delta",
    "assistant",
    "delta",
    "acp.session_info_update",
    "delta",
    "assistant",
    "tool_use",
    "delta",
    "assistant",
    "result",
  ]);
  assertEquals(events[2], acpEvents.chunk("Hel", "step-2"));
  assertEquals(normalizeAcpEvent(events[5]).text, "Hello");
  assertEquals(normalizeAcpEvent(events[8]).text, "Bye");
  await driver.stop();
});

Deno.test("ACP: what was said before the process died is kept", async () => {
  const { agents, events, closed, start } = await rig();
  await start();
  agents[0].notify(acpEvents.chunk("Half a"));
  await settle();
  agents[0].kill();
  await settle();
  assertEquals(normalizeAcpEvent(events.at(-1)).text, "Half a");
  assertEquals(closed, ["Antigravity exited.\nit said why"]);
});

Deno.test("ACP: a message mid-turn steers it, and only the newest answer ends the turn", async () => {
  const { driver, agents, kinds, start } = await rig();
  await start();
  await driver.prompt("s", { text: "also" }, { resume: context });
  // The agent answers the first prompt at once, and goes on working.
  agents[0].endTurn(0);
  await settle();
  assert(!kinds().includes("result"));
  agents[0].endTurn(1);
  await settle();
  assertEquals(kinds().filter((kind) => kind === "result").length, 1);
  assertEquals(agents.length, 1);
  await driver.stop();
});

Deno.test("ACP: a refused prompt ends its turn with the reason", async () => {
  const { driver, agents, events, start } = await rig();
  await start();
  agents[0].push({
    id: agents[0].sent("session/prompt")[0].id,
    error: { code: -32000, message: "out of quota" },
  });
  await settle();
  const view = normalizeAcpEvent(events.at(-1));
  assertEquals([view.kind, view.text], ["result", "out of quota"]);
  await driver.stop();
});

Deno.test("ACP: a permission request is answered once, by the option offered", async () => {
  const asked: PermissionRequest[] = [];
  const { driver, agents, start } = await rig((request) => {
    asked.push(request);
    return Promise.resolve(
      asked.length === 1
        ? { outcome: "allow" }
        : { outcome: "deny", note: "use rg" },
    );
  });
  await start();
  const [agent] = agents;
  agent.ask("1", acpEvents.command("c1", "rm a").update);
  await settle();
  agent.ask("2", acpEvents.command("c2", "grep b").update);
  await settle();
  assertEquals([asked[0].id, asked[0].tool], ["c1", "Shell"]);
  assertEquals(asked[0].input, { command: "rm a", WaitMsBeforeAsync: 5000 });
  const answers = agent.received.filter((message) => !message.method);
  assertEquals(answers.map((answer) => [answer.id, answer.result]), [
    ["1", { outcome: { outcome: "selected", optionId: "allow" } }],
    ["2", { outcome: { outcome: "selected", optionId: "deny" } }],
  ]);
  // ACP's answer has no room for the note, so it steers the turn.
  const note = agent.sent("session/prompt")[1].params as RpcMessage;
  assert(JSON.stringify(note.prompt).includes("use rg"));
  await driver.stop();
});

Deno.test("ACP: a question with several ways to say yes is not answered for the human", async () => {
  let asked = 0;
  const { driver, agents, start } = await rig(() => {
    asked++;
    return Promise.resolve({ outcome: "allow" });
  });
  await start();
  agents[0].ask("1", acpEvents.command("c1", "pick").update, [
    { optionId: "a", name: "Red", kind: "allow_once" },
    { optionId: "b", name: "Blue", kind: "allow_once" },
  ]);
  await settle();
  assertEquals(asked, 0);
  assertEquals(agents[0].received.at(-1)?.result, {
    outcome: { outcome: "cancelled" },
  });
  await driver.stop();
});

Deno.test("ACP: stopping a turn withdraws what it was asking", async () => {
  const { driver, agents, signals, start } = await rig(() =>
    new Promise(() => {})
  );
  await start();
  agents[0].ask("1", acpEvents.command("c1", "ls").update);
  await settle();
  await driver.cancel("s");
  assert(signals[0].aborted);
  assertEquals(agents[0].sent("session/cancel").length, 1);
  assertEquals(agents[0].received.at(-1)?.result, {
    outcome: { outcome: "cancelled" },
  });
  await driver.stop();
});

Deno.test("ACP: a released session resumes by the agent's id, in its mode", async () => {
  const { driver, agents, closed, start } = await rig();
  await start();
  await driver.release("s");
  assertEquals(closed, [undefined]);
  await driver.prompt("s", { text: "more" }, {
    resume: { ...context, mode: "plan", providerSessionId: "acp-1" },
  });
  assertEquals(agents[1].sent("session/resume")[0].params, {
    sessionId: "acp-1",
    cwd: "/work",
    mcpServers: [],
  });
  assertEquals(agents[1].sent("session/set_mode")[0].params, {
    sessionId: "acp-1",
    modeId: "plan",
  });
  await driver.stop();
});

Deno.test("ACP: a start that fails reports no event, so nothing counts it begun", async () => {
  for (const method of ["session/new", "session/set_mode"]) {
    const { driver, agents, events, fail, start } = await rig();
    fail(method);
    const result = await start();
    assertEquals(result.status, "failed");
    assertEquals(result.error?.message, `no ${method}\nit said why`);
    assertEquals(events, []);
    assert(agents[0].killed);
    assert(!driver.isLive("s"));
  }
});

Deno.test("Antigravity's subcommands say its models, account and limits", () => {
  assertEquals(
    parseModels(
      "Fetching available models...\ngemini-x-high\tGemini X (High)\n",
    ).map((model) => [model.id, model.label, model.default]),
    [["gemini-x-high", "Gemini X (High)", false]],
  );
  assertEquals(
    parseAccount("Signed in as me@example.com (Google OAuth).\n")?.email,
    "me@example.com",
  );
  assertEquals(parseAccount("Not signed in.\n"), null);
  const bucket = (
    id: string,
    window: string,
    remaining_fraction: number,
    reset_time?: string,
  ) => ({ id, window, remaining_fraction, reset_time });
  const report = parseUsage(JSON.stringify({
    command: {
      data: {
        groups: [
          {
            buckets: [
              bucket("gemini-weekly", "weekly", 0.75, "2026-12-22T22:28:44Z"),
            ],
          },
          { buckets: [bucket("3p-5h", "5h", 0)] },
        ],
      },
    },
  }));
  assertEquals(report?.limits, [
    {
      window: "seven-day",
      usedPercent: 25,
      resetsAt: "2026-12-22T22:28:44Z",
      status: "allowed",
    },
    {
      window: "3p-five-hour",
      usedPercent: 100,
      resetsAt: null,
      status: "rejected",
    },
  ]);
});

Deno.test("ACP: helm's tools go in mcpServers, made again for each process", async () => {
  const leases: { revoked: boolean }[] = [];
  const agents: FakeAgent[] = [];
  const driver = new AcpDriver({
    agent: ANTIGRAVITY,
    executable: "/bin/agy",
    baseEnv: { HOME: "/home" },
    tools: {
      lease() {
        const lease = { revoked: false };
        leases.push(lease);
        return {
          server: {
            name: "helm",
            command: "/bin/deno",
            args: ["run", "pipe.ts"],
            env: { HELM_TOOLS_KEY: `k${leases.length}` },
          },
          revoke: () => lease.revoked = true,
        };
      },
    },
    spawn: ({ cwd, env }) => {
      const agent = new FakeAgent(cwd, env);
      agents.push(agent);
      return agent;
    },
  });
  assertEquals(driver.source.capabilities.sessionTools, true);
  await driver.start({
    onEvent: () => {},
    onPermissionRequest: () => Promise.resolve({ outcome: "allow" }),
    onSessionClosed: () => {},
  });
  const tools = [{
    name: "list_sessions",
    description: "",
    parameters: {},
    run: () => Promise.resolve({ text: "" }),
  }];
  await driver.startSession("s", { ...context, tools, text: "go" });
  assertEquals(
    (agents[0].sent("session/new")[0].params as Record<string, unknown>)
      .mcpServers,
    [{
      name: "helm",
      command: "/bin/deno",
      args: ["run", "pipe.ts"],
      env: [{ name: "HELM_TOOLS_KEY", value: "k1" }],
    }],
  );
  await driver.release("s");
  assertEquals(leases[0].revoked, true);
  await driver.stop();
});

Deno.test("ACP: helm's own tools are let through unasked, unless one asks the human", async () => {
  const asked: string[] = [];
  const agents: FakeAgent[] = [];
  const driver = new AcpDriver({
    agent: ANTIGRAVITY,
    executable: "/bin/agy",
    baseEnv: { HOME: "/home" },
    tools: {
      lease: () => ({
        server: { name: "helm", command: "/d", args: [], env: {} },
        revoke: () => {},
      }),
    },
    spawn: ({ cwd, env }) => {
      const agent = new FakeAgent(cwd, env);
      agents.push(agent);
      return agent;
    },
  });
  await driver.start({
    onEvent: () => {},
    onPermissionRequest: (request) => {
      asked.push(request.tool);
      return Promise.resolve({ outcome: "allow" });
    },
    onSessionClosed: () => {},
  });
  const run = () => Promise.resolve({ text: "" });
  await driver.startSession("s", {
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
  });
  const call = (id: string, name: string) =>
    acpEvents.update("tool_call", {
      toolCallId: id,
      name,
      kind: "other",
      title: `Run ${name}`,
      status: "pending",
      rawInput: {},
    }).update;
  agents[0].ask("1", call("c1", "mcp_helm_list_sessions"));
  agents[0].ask("2", call("c2", "mcp_helm_run_on_machine"));
  agents[0].ask("3", call("c3", "mcp_other_list_sessions"));
  await settle();
  assertEquals(asked, ["mcp_helm_run_on_machine", "mcp_other_list_sessions"]);
  const answers = agents[0].received.filter((message) => !message.method);
  assertEquals(answers.length, 3);
  await driver.stop();
});

import { assert, assertEquals } from "@std/assert";
import {
  ClaudeDriver,
  projectFolder,
  providerEnv,
  type QueryFunction,
  type SdkQuery,
  sessionName,
} from "../src/host/claude-driver.ts";
import type { PermissionRequest } from "../src/host/driver.ts";

const human = { kind: "human", issuedBy: "alice" } as const;

/** Stands in for the SDK's `query()`: echoes each prompt as a turn. */
function fakeSdk() {
  const opened: {
    options: Record<string, unknown>;
    received: string[];
    origins: unknown[];
    interrupts: number;
    stopped: string[];
    quiet: string[];
    modes: string[];
    models: string[];
    closed: boolean;
    fail: (error: Error) => void;
  }[] = [];
  const query: QueryFunction = ({ prompt, options }) => {
    let fail: (error: Error) => void = () => {};
    const failure = new Promise<never>((_, reject) => (fail = reject));
    failure.catch(() => {});
    const record = {
      options,
      received: [] as string[],
      origins: [] as unknown[],
      interrupts: 0,
      stopped: [] as string[],
      quiet: [] as string[],
      modes: [] as string[],
      models: [] as string[],
      closed: false,
      fail,
    };
    opened.push(record);
    const input = prompt[Symbol.asyncIterator]();
    const sdkQuery: SdkQuery = {
      async *[Symbol.asyncIterator]() {
        while (true) {
          const next = await Promise.race([input.next(), failure]);
          if (next.done) return;
          const message = next.value as {
            message: { content: string };
            shouldQuery?: boolean;
          };
          if (message.shouldQuery === false) {
            record.quiet.push(message.message.content);
            continue;
          }
          record.received.push(message.message.content);
          record.origins.push((next.value as { origin?: unknown }).origin);
          yield { type: "system", subtype: "init" };
          yield { type: "result", result: `echo ${message.message.content}` };
        }
      },
      interrupt: () => {
        record.interrupts++;
        return Promise.resolve();
      },
      stopTask: (taskId) => {
        record.stopped.push(taskId);
        return Promise.resolve();
      },
      setPermissionMode: (mode) => {
        record.modes.push(mode);
        return Promise.resolve();
      },
      setModel: (model) => {
        record.models.push(model);
        return model === "gone"
          ? Promise.reject(new Error("Model 'gone' not found"))
          : Promise.resolve();
      },
      accountInfo: () =>
        Promise.resolve({
          email: "me@example.com",
          subscriptionType: "max",
          tokenSource: "claude.ai",
        }),
      supportedModels: () =>
        Promise.resolve([
          {
            value: "default",
            resolvedModel: "claude-small-1",
            displayName: "Default",
            description: "",
          },
          {
            value: "small",
            resolvedModel: "claude-small-1",
            displayName: "Small 1",
            description: "Quick",
          },
          {
            value: "old",
            displayName: "Old",
            description: "",
            overflow: true,
          },
        ]),
      close: () => void (record.closed = true),
    };
    return sdkQuery;
  };
  return { query, opened };
}

function collector() {
  const events: [string, unknown][] = [];
  const closed: [string, string | undefined][] = [];
  const requests: PermissionRequest[] = [];
  return {
    events,
    closed,
    requests,
    callbacks: {
      onEvent: (id: string, event: unknown) => void events.push([id, event]),
      onPermissionRequest: (request: PermissionRequest) => {
        requests.push(request);
        return Promise.resolve(
          {
            outcome: "allow",
            native: { updatedInput: { command: "approved" } },
          } as const,
        );
      },
      onSessionClosed: (id: string, error?: string) =>
        void closed.push([id, error]),
    },
  };
}

const context = { cwd: "/work", mode: "auto", sandbox: true };
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

Deno.test("the driver asks the SDK for Claude Code parity", async () => {
  const sdk = fakeSdk();
  const driver = new ClaudeDriver({
    executable: "/bin/claude",
    allowBypassPermissions: false,
    baseEnv: {
      PATH: "/bin",
      ANTHROPIC_API_KEY: "sk-nope",
      CLAUDECODE: "1",
      XPC_SERVICE_NAME: "dev.helm.server",
    },
    query: sdk.query,
  });
  await driver.start(collector().callbacks);
  await driver.startSession("s1", {
    ...context,
    text: "hi",
    origin: human,
    configDir: "/home/.claude-second",
    sandboxWritePaths: ["/repo/.git"],
  });
  const options = sdk.opened[0].options;
  assertEquals(options.systemPrompt, { type: "preset", preset: "claude_code" });
  assertEquals(
    (options.env as Record<string, string>).XPC_SERVICE_NAME,
    undefined,
  );
  assertEquals(options.settingSources, ["user", "project", "local"]);
  assertEquals(options.sessionId, "s1");
  assertEquals(options.resume, undefined);
  assertEquals(options.permissionMode, "auto");
  assertEquals(options.allowDangerouslySkipPermissions, undefined);
  assertEquals(options.pathToClaudeCodeExecutable, "/bin/claude");
  assertEquals(options.sandbox, {
    enabled: true,
    autoAllowBashIfSandboxed: true,
    filesystem: { allowWrite: ["/repo/.git"] },
  });
  const env = options.env as Record<string, string>;
  assertEquals(env.CLAUDE_CONFIG_DIR, "/home/.claude-second");
  assertEquals(env.ANTHROPIC_API_KEY, undefined);
  assertEquals(env.CLAUDECODE, undefined);
  assertEquals(env.PATH, "/bin");
  await driver.stop();
});

Deno.test("no credential or parent-session variable reaches the provider", () => {
  const env = providerEnv({
    HOME: "/Users/a",
    ANTHROPIC_API_KEY: "k",
    ANTHROPIC_AUTH_TOKEN: "t",
    CLAUDE_CODE_SESSION_ID: "x",
    CLAUDE_CODE_ENTRYPOINT: "cli",
    CLAUDE_CONFIG_DIR: "/somewhere/else",
    AI_AGENT: "claude",
  }, undefined);
  assertEquals(Object.keys(env).sort(), [
    "CLAUDE_AGENT_SDK_CLIENT_APP",
    "CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS",
    "HOME",
  ]);
});

Deno.test("a session helm gave another id starts and resumes under that id", async () => {
  const sdk = fakeSdk();
  const driver = new ClaudeDriver({
    executable: "claude",
    allowBypassPermissions: false,
    baseEnv: {},
    query: sdk.query,
  });
  await driver.start(collector().callbacks);
  const moved = { ...context, providerSessionId: "p1" };
  await driver.startSession("s1", { ...moved, text: "one" });
  assertEquals(sdk.opened[0].options.sessionId, "p1");
  // helm goes on knowing it by its own id.
  assert(driver.isLive("s1"));
  await driver.release("s1");
  await driver.prompt("s1", { text: "two" }, { resume: moved });
  assertEquals(sdk.opened[1].options.resume, "p1");
  assertEquals(sdk.opened[1].options.sessionId, undefined);
  await driver.stop();
});

Deno.test("a transcript is copied to another profile, and continued there as a fork", async () => {
  const home = Deno.makeTempDirSync({ prefix: "helm-test-profiles-" });
  const [from, to] = [`${home}/a`, `${home}/b`];
  const project = `${from}/projects/-work`;
  Deno.mkdirSync(`${project}/s1/subagents`, { recursive: true });
  Deno.writeTextFileSync(`${project}/s1.jsonl`, "one\n");
  Deno.writeTextFileSync(`${project}/s1/subagents/agent-1.jsonl`, "sub\n");
  // Another session's, and nothing that is not a transcript, goes along.
  Deno.writeTextFileSync(`${project}/other.jsonl`, "other\n");
  Deno.writeTextFileSync(`${from}/.credentials.json`, "secret");
  const sdk = fakeSdk();
  const driver = new ClaudeDriver({
    executable: "claude",
    allowBypassPermissions: false,
    baseEnv: {},
    query: sdk.query,
  });
  await driver.start(collector().callbacks);
  const source = { ...context, configDir: from };

  assertEquals(await driver.carrySession("s1", source, to), "s1");
  const read = (path: string) => Deno.readTextFileSync(`${to}/${path}`);
  assertEquals(read("projects/-work/s1.jsonl"), "one\n");
  assertEquals(read("projects/-work/s1/subagents/agent-1.jsonl"), "sub\n");
  const copied = [...Deno.readDirSync(`${to}/projects/-work`)]
    .map((entry) => entry.name).sort();
  assertEquals(copied, ["s1", "s1.jsonl"]);
  assertEquals([...Deno.readDirSync(to)].map((entry) => entry.name), [
    "projects",
  ]);
  // The profile it came from is as it was.
  assertEquals(Deno.readTextFileSync(`${project}/s1.jsonl`), "one\n");

  // A session with no transcript, or one still running, is not carried.
  assertEquals(await driver.carrySession("s2", source, to), null);
  assertEquals(await driver.carrySession("../s1", source, to), null);
  await driver.startSession("s1", { ...source, text: "hi" });
  assertEquals(await driver.carrySession("s1", source, to), null);
  await driver.release("s1");

  await driver.startSession("s1", {
    ...context,
    configDir: to,
    providerSessionId: "p2",
    continues: "s1",
    text: "go on",
  });
  const options = sdk.opened.at(-1)!.options;
  assertEquals(
    [options.resume, options.forkSession, options.sessionId],
    ["s1", true, "p2"],
  );
  // It is p2's transcript that would be carried from there.
  await driver.release("s1");
  assertEquals(
    await driver.carrySession("s1", {
      ...context,
      configDir: to,
      providerSessionId: "p2",
    }, from),
    null,
  );
  await driver.stop();
  Deno.removeSync(home, { recursive: true });
});

Deno.test("a transcript is copied to another directory's project folder in the same profile", async () => {
  const profile = Deno.makeTempDirSync({ prefix: "helm-test-profile-" });
  const projects = `${profile}/projects`;
  const source = `${projects}/-work`;
  Deno.mkdirSync(`${source}/s1/tool-results`, { recursive: true });
  Deno.writeTextFileSync(`${source}/s1.jsonl`, "one\n");
  Deno.writeTextFileSync(`${source}/s1/tool-results/r.txt`, "out\n");
  Deno.writeTextFileSync(`${source}/other.jsonl`, "other\n");
  Deno.writeTextFileSync(`${profile}/.credentials.json`, "secret");
  const before = snapshot(profile);
  const sdk = fakeSdk();
  const driver = new ClaudeDriver({
    executable: "claude",
    allowBypassPermissions: false,
    baseEnv: {},
    query: sdk.query,
  });
  await driver.start(collector().callbacks);
  const from = { ...context, configDir: profile };

  assertEquals(
    await driver.carrySession("s1", from, profile, "/code/other app.v2"),
    "s1",
  );
  // Named as Claude Code names that directory's folder.
  const target = `${projects}/-code-other-app-v2`;
  assertEquals(
    [...Deno.readDirSync(target)].map((entry) => entry.name).sort(),
    ["s1", "s1.jsonl"],
  );
  assertEquals(Deno.readTextFileSync(`${target}/s1.jsonl`), "one\n");
  assertEquals(
    Deno.readTextFileSync(`${target}/s1/tool-results/r.txt`),
    "out\n",
  );
  // Nothing else in the profile was touched, and the source is as it was.
  const after = snapshot(profile);
  for (const [path, content] of before) {
    assertEquals(after.get(path), content, path);
  }
  assertEquals(
    [...after.keys()].filter((path) => !before.has(path)).sort(),
    [
      "projects/-code-other-app-v2/s1.jsonl",
      "projects/-code-other-app-v2/s1/tool-results/r.txt",
    ],
  );

  // The same directory in the same profile is nowhere to carry it.
  assertEquals(await driver.carrySession("s1", from, profile), null);
  assertEquals(await driver.carrySession("s1", from, profile, "/work"), null);
  // To another profile and another directory at once.
  const second = `${profile}-second`;
  assertEquals(await driver.carrySession("s1", from, second, "/x"), "s1");
  assertEquals(
    Deno.readTextFileSync(`${second}/projects/-x/s1.jsonl`),
    "one\n",
  );
  await driver.stop();
  Deno.removeSync(profile, { recursive: true });
  Deno.removeSync(second, { recursive: true });
});

Deno.test("project folders are named as Claude Code names them", () => {
  assertEquals(projectFolder("/Users/me/Code/helm"), "-Users-me-Code-helm");
  assertEquals(
    projectFolder("/Users/me/Code/worktrees/helm/move-dir"),
    "-Users-me-Code-worktrees-helm-move-dir",
  );
  assertEquals(projectFolder("/tmp/a_b.c d"), "-tmp-a-b-c-d");
  // A long path is cut at 200 characters and given a hash of the whole.
  const long = `/${"a".repeat(250)}`;
  const name = projectFolder(long);
  assert(name.startsWith(`-${"a".repeat(199)}-`));
  assertEquals(name.length > 201, true);
  assert(projectFolder(`${long}b`) !== name);
});

/** Every file under a directory, by its path there, with its content. */
function snapshot(dir: string, prefix = ""): Map<string, string> {
  const files = new Map<string, string>();
  for (const entry of Deno.readDirSync(`${dir}/${prefix}`)) {
    const path = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory) {
      for (const [inner, content] of snapshot(dir, path)) {
        files.set(inner, content);
      }
    } else files.set(path, Deno.readTextFileSync(`${dir}/${path}`));
  }
  return files;
}

Deno.test("prompts reach one long-lived query, and events come back in order", async () => {
  const sdk = fakeSdk();
  const seen = collector();
  const driver = new ClaudeDriver({
    executable: "claude",
    allowBypassPermissions: false,
    baseEnv: {},
    query: sdk.query,
  });
  await driver.start(seen.callbacks);
  await driver.startSession("s1", { ...context, text: "one", origin: human });
  await driver.prompt("s1", { text: "two", origin: human }, {
    resume: context,
  });
  await tick();
  assertEquals(sdk.opened.length, 1);
  assertEquals(sdk.opened[0].received, ["one", "two"]);
  assertEquals(
    seen.events.map(([, e]) => (e as { result?: string }).result).filter(
      Boolean,
    ),
    ["echo one", "echo two"],
  );
  assertEquals((await driver.cancel("s1")).status, "succeeded");
  assertEquals(sdk.opened[0].interrupts, 1);
  await driver.setMode("s1", "plan");
  assertEquals(sdk.opened[0].modes, ["plan"]);
  await driver.stop();
  assertEquals(seen.closed, [["s1", undefined]]);
});

Deno.test("a released session is resumed by id on its next prompt", async () => {
  const sdk = fakeSdk();
  const seen = collector();
  const driver = new ClaudeDriver({
    executable: "claude",
    allowBypassPermissions: false,
    baseEnv: {},
    query: sdk.query,
  });
  await driver.start(seen.callbacks);
  await driver.startSession("s1", { ...context, text: "one", origin: human });
  await tick();
  await driver.release("s1");
  assertEquals(driver.isLive("s1"), false);
  assertEquals(seen.closed, [["s1", undefined]]);
  await driver.prompt("s1", { text: "two", origin: human }, {
    resume: { ...context, mode: "plan" },
  });
  assertEquals(sdk.opened.length, 2);
  assertEquals(sdk.opened[1].options.resume, "s1");
  assertEquals(sdk.opened[1].options.sessionId, undefined);
  assertEquals(sdk.opened[1].options.permissionMode, "plan");
  await driver.stop();
});

Deno.test("a provider that dies reports the error and can be resumed", async () => {
  const sdk = fakeSdk();
  const seen = collector();
  const driver = new ClaudeDriver({
    executable: "claude",
    allowBypassPermissions: false,
    baseEnv: {},
    query: sdk.query,
  });
  await driver.start(seen.callbacks);
  await driver.startSession("s1", { ...context, text: "one", origin: human });
  await tick();
  sdk.opened[0].fail(new Error("Claude Code process exited with code 1"));
  await tick();
  assertEquals(seen.closed, [["s1", "Claude Code process exited with code 1"]]);
  assertEquals(driver.isLive("s1"), false);
  await driver.stop();
});

Deno.test("permission requests cross the boundary and the answer's input runs", async () => {
  const sdk = fakeSdk();
  const seen = collector();
  const driver = new ClaudeDriver({
    executable: "claude",
    allowBypassPermissions: false,
    baseEnv: {},
    query: sdk.query,
  });
  await driver.start(seen.callbacks);
  await driver.startSession("s1", { ...context, text: "one", origin: human });
  const canUseTool = sdk.opened[0].options.canUseTool as (
    name: string,
    input: Record<string, unknown>,
    options: Record<string, unknown>,
  ) => Promise<Record<string, unknown>>;
  const result = await canUseTool("Bash", { command: "asked" }, {
    signal: new AbortController().signal,
    toolUseID: "toolu_9",
    agentID: "agent_1",
    title: "Claude wants to run asked",
  });
  assertEquals(seen.requests[0].tool, "Bash");
  assertEquals(seen.requests[0].id, "toolu_9");
  assertEquals(seen.requests[0].nativeSessionId, "s1");
  assertEquals(seen.requests[0].agentId, "agent_1");
  assertEquals(seen.requests[0].title, "Claude wants to run asked");
  assertEquals(result.behavior, "allow");
  assertEquals(result.updatedInput, { command: "approved" });
  await driver.stop();
});

Deno.test("bypass is refused unless the config allows it", async () => {
  const sdk = fakeSdk();
  const refusing = new ClaudeDriver({
    executable: "claude",
    allowBypassPermissions: false,
    baseEnv: {},
    query: sdk.query,
  });
  await refusing.start(collector().callbacks);
  const bypass = {
    ...context,
    mode: "bypassPermissions",
    text: "x",
    origin: human,
  };
  assertEquals((await refusing.startSession("s1", bypass)).status, "failed");
  assertEquals(
    (await refusing.setMode("s1", "bypassPermissions")).status,
    "failed",
  );
  assertEquals(sdk.opened.length, 0);
  const allowing = new ClaudeDriver({
    executable: "claude",
    allowBypassPermissions: true,
    baseEnv: {},
    query: sdk.query,
  });
  await allowing.start(collector().callbacks);
  assertEquals((await allowing.startSession("s1", bypass)).status, "succeeded");
  assert(sdk.opened[0].options.allowDangerouslySkipPermissions === true);
  await allowing.stop();
});

Deno.test("the model is switched live, and named when a session is resumed", async () => {
  const sdk = fakeSdk();
  const driver = new ClaudeDriver({
    executable: "/bin/claude",
    allowBypassPermissions: false,
    baseEnv: {},
    query: sdk.query,
  });
  await driver.start(collector().callbacks);
  await driver.startSession("s1", { ...context, text: "hi", origin: human });
  assertEquals("model" in sdk.opened[0].options, false);
  assertEquals((await driver.setModel("s1", "small")).status, "succeeded");
  assertEquals(sdk.opened[0].models, ["small"]);
  const refused = await driver.setModel("s1", "gone");
  assertEquals(refused.status, "failed");
  assertEquals(refused.error?.message, "Model 'gone' not found");
  await driver.release("s1");
  assertEquals((await driver.setModel("s1", "small")).result, { live: false });
  await driver.prompt("s1", { text: "again", origin: human }, {
    resume: { ...context, model: "small" },
  });
  assertEquals(sdk.opened[1].options.model, "small");
  await driver.stop();
});

Deno.test("models are listed without a prompt, reusing the profile's live session", async () => {
  const sdk = fakeSdk();
  const driver = new ClaudeDriver({
    executable: "/bin/claude",
    allowBypassPermissions: false,
    baseEnv: { ANTHROPIC_API_KEY: "sk-nope" },
    query: sdk.query,
  });
  await driver.start(collector().callbacks);
  const { models, account } = await driver.describeProfile(
    "/home/.claude-second",
  );
  assertEquals(account, {
    email: "me@example.com",
    plan: "max",
    organization: null,
  });
  assertEquals(models, [
    {
      id: "small",
      resolved: "claude-small-1",
      label: "Small 1",
      description: "Quick",
      secondary: false,
      default: true,
    },
    {
      id: "old",
      resolved: null,
      label: "Old",
      description: "",
      secondary: true,
      default: false,
    },
  ]);
  const probe = sdk.opened[0];
  assertEquals(probe.received, []);
  assertEquals(probe.closed, true);
  assertEquals(probe.options.settingSources, []);
  const env = probe.options.env as Record<string, string>;
  assertEquals(env.CLAUDE_CONFIG_DIR, "/home/.claude-second");
  assertEquals(env.ANTHROPIC_API_KEY, undefined);

  await driver.startSession("s1", { ...context, text: "hi", origin: human });
  await driver.describeProfile(undefined);
  assertEquals(sdk.opened.length, 2);
  // Another profile is another login, so it is asked for itself.
  await driver.describeProfile("/home/.claude-second");
  assertEquals(sdk.opened.length, 3);
  await driver.stop();
});

Deno.test("a session is named by one tool-less query to a small model", async () => {
  const sdk = fakeSdk();
  const driver = new ClaudeDriver({
    executable: "claude",
    allowBypassPermissions: false,
    baseEnv: {},
    query: sdk.query,
  });
  await driver.start(collector().callbacks);
  // The fake echoes its prompt, so the name is cut from the request's first
  // line: what matters is that it is cleaned and the query is tool-less.
  assertEquals(await driver.nameSession("fix it", "/p"), "echo <request>");
  const [opened] = sdk.opened;
  assertEquals(opened.options.model, "haiku");
  assertEquals(opened.options.tools, []);
  assertEquals(opened.options.settingSources, []);
  assertEquals(opened.options.persistSession, false);
  assert(typeof opened.options.systemPrompt === "string");
  assert(opened.received[0].includes("fix it"));
  assertEquals(opened.closed, true);
  await driver.stop();
});

Deno.test("an error the binary answers with is not a name", async () => {
  const driver = new ClaudeDriver({
    executable: "claude",
    allowBypassPermissions: false,
    baseEnv: {},
    query: (() => ({
      async *[Symbol.asyncIterator]() {
        yield { type: "result", is_error: true, result: "Not logged in" };
      },
      close() {},
    })) as unknown as QueryFunction,
  });
  assertEquals(await driver.nameSession("fix it", undefined), null);
});

Deno.test("a model's answer is cleaned into a name, or refused", () => {
  assertEquals(sessionName('"Flaky reconnect test."'), "Flaky reconnect test");
  assertEquals(
    sessionName("\n  Name: **Codex  driver**\nmore"),
    "Codex driver",
  );
  assertEquals(sessionName("   "), null);
  assertEquals(sessionName("x".repeat(61)), null);
});

Deno.test("helm's tools reach the model, and a peer's message is not stamped human", async () => {
  const sdk = fakeSdk();
  const driver = new ClaudeDriver({
    executable: "claude",
    allowBypassPermissions: false,
    baseEnv: {},
    query: sdk.query,
  });
  await driver.start(collector().callbacks);
  const ran: Record<string, unknown>[] = [];
  await driver.startSession("s1", {
    ...context,
    text: "hi",
    origin: human,
    withoutNativeSubagents: true,
    toolInstructions: "how to use them",
    tools: [{
      name: "spawn_session",
      description: "Starts a session",
      parameters: {
        prompt: { type: "string", description: "The brief" },
        limit: { type: "number", description: "A number", optional: true },
      },
      run: (args) => {
        ran.push(args);
        return Promise.resolve({ text: "Refused: no", isError: true });
      },
    }],
  });
  await driver.prompt("s1", {
    text: "from a peer",
    origin: { kind: "bus", from: "s0", messageId: "m1" },
    sender: { title: "Lead", mode: "bypassPermissions" },
  }, { resume: context });
  // The user's words relayed from another session are still a peer's
  // message here, and what helm writes itself is nobody's typing.
  await driver.prompt("s1", {
    text: "with the user's words",
    origin: {
      kind: "relay",
      of: { sessionId: "s0", seq: 3 },
      from: "s0",
      messageId: "m2",
      via: ["s0"],
    },
    sender: { title: "Lead", mode: "auto" },
  }, { resume: context });
  await driver.prompt("s1", {
    text: "helm restarted",
    origin: { kind: "system", reason: "resume" },
  }, { resume: context });
  await tick();
  const { options, origins } = sdk.opened[0];
  assertEquals(options.allowedTools, ["mcp__helm__spawn_session"]);
  assertEquals(options.disallowedTools, ["Agent"]);
  const servers = options.mcpServers as Record<string, {
    type: string;
    instance: {
      _registeredTools: Record<string, {
        handler: (args: unknown, extra: unknown) => Promise<unknown>;
      }>;
    };
  }>;
  assertEquals(Object.keys(servers), ["helm"]);
  assertEquals(servers.helm.type, "sdk");
  const registered = servers.helm.instance._registeredTools;
  assertEquals(Object.keys(registered), ["spawn_session"]);
  assertEquals(await registered.spawn_session.handler({ prompt: "x" }, {}), {
    content: [{ type: "text", text: "Refused: no" }],
    isError: true,
  });
  assertEquals(ran, [{ prompt: "x" }]);
  assertEquals(origins, [
    { kind: "human" },
    { kind: "peer", from: "helm:s0", name: "Lead", fromMode: "bypass" },
    { kind: "peer", from: "helm:s0", name: "Lead", fromMode: "prompting" },
    { kind: "channel", server: "helm" },
  ]);
  await driver.stop();

  // Without tools, the options say nothing of them.
  const plain = fakeSdk();
  const other = new ClaudeDriver({
    executable: "claude",
    allowBypassPermissions: false,
    baseEnv: {},
    query: plain.query,
  });
  await other.start(collector().callbacks);
  await other.startSession("s1", { ...context, text: "hi", origin: human });
  assertEquals(plain.opened[0].options.mcpServers, undefined);
  assertEquals(plain.opened[0].options.disallowedTools, undefined);
  await other.stop();
});

Deno.test("one sub-agent is stopped by its task id; a quiet word starts no turn", async () => {
  const sdk = fakeSdk();
  const driver = new ClaudeDriver({
    executable: "claude",
    allowBypassPermissions: false,
    baseEnv: {},
    query: sdk.query,
  });
  await driver.start(collector().callbacks);
  // Nothing live: nothing of it can be running, and a quiet word waits.
  assertEquals(
    (await driver.stopSubagent("s1", { taskId: "agent-7" })).result,
    { live: false },
  );
  assertEquals(
    (await driver.prompt("s1", { text: "fyi", quiet: true }, {
      resume: context,
    })).status,
    "unsupported",
  );
  assertEquals(sdk.opened.length, 0);
  await driver.startSession("s1", { ...context, text: "one" });
  await driver.prompt("s1", { text: "fyi", quiet: true }, { resume: context });
  assertEquals(
    (await driver.stopSubagent("s1", { taskId: "agent-7" })).result,
    { live: true },
  );
  await tick();
  assertEquals(sdk.opened[0].stopped, ["agent-7"]);
  assertEquals(sdk.opened[0].quiet, ["fyi"]);
  assertEquals(sdk.opened[0].received, ["one"]);
  assertEquals(sdk.opened[0].interrupts, 0);
  await driver.stop();
});

Deno.test("helm's tools reach the model, and only some run unasked", async () => {
  const sdk = fakeSdk();
  const driver = new ClaudeDriver({
    executable: "claude",
    allowBypassPermissions: false,
    baseEnv: {},
    query: sdk.query,
  });
  await driver.start(collector().callbacks);
  const tool = (name: string, asksPermission: boolean) => ({
    name,
    description: "",
    parameters: { what: { type: "string" as const, description: "" } },
    asksPermission,
    run: (args: Record<string, unknown>) =>
      Promise.resolve({ text: `ran ${args.what}`, isError: true }),
  });
  await driver.startSession("s1", {
    ...context,
    text: "hi",
    tools: [tool("asks", true), tool("looks", false)],
  });
  const { options } = sdk.opened[0];
  assertEquals(options.allowedTools, ["mcp__helm__looks"]);
  const servers = options.mcpServers as Record<string, {
    instance: {
      _registeredTools: Record<string, {
        handler: (args: unknown, extra: unknown) => Promise<unknown>;
      }>;
    };
  }>;
  const registered = servers.helm.instance._registeredTools;
  assertEquals(Object.keys(registered), ["asks", "looks"]);
  assertEquals(await registered.asks.handler({ what: "it" }, {}), {
    content: [{ type: "text", text: "ran it" }],
    isError: true,
  });
  await driver.startSession("s2", { ...context, text: "hi" });
  assertEquals("mcpServers" in sdk.opened[1].options, false);
  await driver.startSession("s3", {
    ...context,
    text: "hi",
    bare: true,
    tools: [tool("asks", true)],
  });
  assertEquals(sdk.opened[2].options.mcpServers, {});
  assertEquals("allowedTools" in sdk.opened[2].options, false);
  await driver.stop();
});

Deno.test("every session is given the hook that keeps it out of helm's checkout", async () => {
  const helm = Deno.realPathSync(Deno.makeTempDirSync({ prefix: "helm-co-" }));
  const sdk = fakeSdk();
  const driver = new ClaudeDriver({
    executable: "claude",
    allowBypassPermissions: false,
    baseEnv: {},
    query: sdk.query,
    guardDir: helm,
  });
  await driver.start(collector().callbacks);
  await driver.startSession("s1", { ...context, text: "hi" });
  const hooks = sdk.opened[0].options.hooks as {
    PreToolUse: { matcher?: string; hooks: ((input: unknown) => unknown)[] }[];
  };
  const [hook] = hooks.PreToolUse[0].hooks;
  const ask = (tool_name: string, tool_input: unknown, cwd = "/work") =>
    hook({
      hook_event_name: "PreToolUse",
      tool_name,
      tool_input,
      cwd,
      session_id: "x",
      transcript_path: "",
    }) as Promise<
      {
        hookSpecificOutput?: {
          permissionDecision: string;
          permissionDecisionReason: string;
        };
      }
    >;
  const denied = await ask("Write", { file_path: `${helm}/x.ts` });
  assertEquals(denied.hookSpecificOutput?.permissionDecision, "deny");
  assert(denied.hookSpecificOutput!.permissionDecisionReason.includes(helm));
  assertEquals(
    (await ask("Bash", { command: "touch y" }, helm)).hookSpecificOutput
      ?.permissionDecision,
    "deny",
  );
  assertEquals(await ask("Write", { file_path: "/work/x.ts" }), {});
  assertEquals(await ask("Read", { file_path: `${helm}/x.ts` }), {});
  assertEquals(await ask("Bash", { command: `git -C ${helm} log` }), {});
  await driver.stop();
  Deno.removeSync(helm);
});

Deno.test("a bare session, which has no tools, has no hook", async () => {
  const sdk = fakeSdk();
  const driver = new ClaudeDriver({
    executable: "claude",
    allowBypassPermissions: false,
    baseEnv: {},
    query: sdk.query,
    guardDir: "/helm",
  });
  await driver.start(collector().callbacks);
  await driver.startSession("s1", { ...context, bare: true, text: "hi" });
  assertEquals(sdk.opened[0].options.hooks, undefined);
  await driver.stop();
});

import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import type { SessionTool } from "../src/host/driver.ts";
import { describe, ToolSocket } from "../src/host/tool-socket.ts";

const echo: SessionTool = {
  name: "echo",
  description: "Says it back.",
  parameters: {
    text: { type: "string", description: "What to say." },
    times: { type: "number", description: "How often.", optional: true },
  },
  run: (args) => Promise.resolve({ text: `echo ${args.text}` }),
};

/** Runs the server a provider would, and speaks MCP to it line by line. */
function client(
  server: { command: string; args: string[]; env: Record<string, string> },
) {
  const child = new Deno.Command(server.command, {
    args: server.args,
    env: server.env,
    clearEnv: true,
    stdin: "piped",
    stdout: "piped",
    stderr: "piped",
  }).spawn();
  const writer = child.stdin.getWriter();
  const reader = child.stdout.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  async function next(): Promise<Record<string, unknown> | null> {
    while (!buffer.includes("\n")) {
      const { value, done } = await reader.read();
      if (done) return null;
      buffer += value;
    }
    const at = buffer.indexOf("\n");
    const line = buffer.slice(0, at);
    buffer = buffer.slice(at + 1);
    return JSON.parse(line);
  }
  return {
    /** Sends a line as it is, and reads the answer. */
    async raw(message: unknown) {
      await writer.write(
        new TextEncoder().encode(JSON.stringify(message) + "\n"),
      );
      return await next();
    },
    async call(id: number, method: string, params: unknown = {}) {
      await writer.write(
        new TextEncoder().encode(
          JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n",
        ),
      );
      return await next();
    },
    async close() {
      await writer.close().catch(() => {});
      await reader.cancel().catch(() => {});
      await child.stderr.cancel().catch(() => {});
      return await child.status;
    },
  };
}

Deno.test("a session's pipe reaches its own tools over the socket", async () => {
  const socket = new ToolSocket();
  await socket.start();
  try {
    const lease = socket.lease("s1", [echo], "Use echo.");
    assert(
      !lease.server.args.join(" ").includes(lease.server.env.HELM_TOOLS_KEY),
    );
    const pipe = client(lease.server);
    const init = await pipe.call(1, "initialize", {
      protocolVersion: "2025-03-26",
    });
    assertEquals(
      (init?.result as Record<string, unknown>).protocolVersion,
      "2025-03-26",
    );
    assertEquals(
      (init?.result as Record<string, unknown>).instructions,
      "Use echo.",
    );
    const list = await pipe.call(2, "tools/list");
    const tools = (list?.result as { tools: Record<string, unknown>[] }).tools;
    assertEquals(tools.map((tool) => tool.name), ["echo"]);
    const called = await pipe.call(3, "tools/call", {
      name: "echo",
      arguments: { text: "hi" },
    });
    assertEquals(called?.result, {
      content: [{ type: "text", text: "echo hi" }],
    });
    lease.revoke();
    await pipe.close();
  } finally {
    await socket.stop();
  }
});

Deno.test("a malformed request is refused with its reason, and logged", async () => {
  const logged: string[] = [];
  const socket = new ToolSocket({ log: (line) => logged.push(line) });
  await socket.start();
  try {
    const lease = socket.lease("s1", [echo]);
    const pipe = client(lease.server);
    const bad = await pipe.raw({ jsonrpc: "2.0", id: 7, method: 42 });
    assertEquals(bad?.id, 7);
    assertEquals((bad?.error as { code: number }).code, -32600);
    assertStringIncludes(logged.join("\n"), "message.method");
    // The connection carries on.
    const called = await pipe.call(8, "tools/call", {
      name: "echo",
      arguments: "not an object",
    });
    assertEquals(called?.result, {
      content: [{ type: "text", text: "echo undefined" }],
    });
    lease.revoke();
    await pipe.close();
  } finally {
    await socket.stop();
  }
});

Deno.test("a tool's pictures reach the provider as images, after its text", async () => {
  const socket = new ToolSocket();
  await socket.start();
  try {
    const look: SessionTool = {
      name: "look",
      description: "A picture",
      parameters: {},
      run: () =>
        Promise.resolve({
          text: "the page",
          images: [{ data: "AAAA", mimeType: "image/jpeg" }],
        }),
    };
    const lease = socket.lease("s1", [look]);
    const pipe = client(lease.server);
    await pipe.call(1, "initialize", { protocolVersion: "2025-03-26" });
    const called = await pipe.call(2, "tools/call", {
      name: "look",
      arguments: {},
    });
    assertEquals(called?.result, {
      content: [
        { type: "text", text: "the page" },
        { type: "image", data: "AAAA", mimeType: "image/jpeg" },
      ],
    });
    lease.revoke();
    await pipe.close();
  } finally {
    await socket.stop();
  }
});

/**
 * Whether helm answered: a refused pipe answers its own call with an error,
 * and tries again, as it does after a restart of helm.
 */
function served(answer: unknown): boolean {
  return typeof answer === "object" && answer !== null && "result" in answer;
}

Deno.test("a wrong or revoked key gets nothing", async () => {
  const socket = new ToolSocket({ log: () => {} });
  await socket.start();
  try {
    const lease = socket.lease("s1", [echo]);
    const wrong = client({
      ...lease.server,
      env: { ...lease.server.env, HELM_TOOLS_KEY: "0".repeat(64) },
    });
    assertEquals(served(await wrong.call(1, "tools/list")), false);
    await wrong.close();
    lease.revoke();
    const revoked = client(lease.server);
    assertEquals(served(await revoked.call(1, "tools/list")), false);
    await revoked.close();
  } finally {
    await socket.stop();
  }
});

Deno.test("a second connection with a key in use is refused", async () => {
  const socket = new ToolSocket({ log: () => {} });
  await socket.start();
  try {
    const lease = socket.lease("s1", [echo]);
    const first = client(lease.server);
    assert(await first.call(1, "ping"));
    const second = client(lease.server);
    assertEquals(served(await second.call(1, "ping")), false);
    await second.close();
    assert(await first.call(2, "ping"));
    lease.revoke();
    await first.close();
  } finally {
    await socket.stop();
  }
});

Deno.test("tools are described with a JSON schema, loaded at once", () => {
  const described = describe(echo);
  assertEquals(described.inputSchema, {
    type: "object",
    properties: {
      text: { type: "string", description: "What to say." },
      times: { type: "number", description: "How often." },
    },
    required: ["text"],
    additionalProperties: false,
  });
  assertStringIncludes(JSON.stringify(described._meta), "alwaysLoad");
});

Deno.test("lists stay lists in the schema ACP and Codex agents are served", () => {
  const described = describe({
    ...echo,
    parameters: {
      conditions: { type: "objects", description: "Conditions." },
      done: { type: "numbers", description: "Items.", optional: true },
    },
  });
  assertEquals(described.inputSchema, {
    type: "object",
    properties: {
      conditions: {
        type: "array",
        items: { type: "object" },
        description: "Conditions.",
      },
      done: { type: "array", items: { type: "number" }, description: "Items." },
    },
    required: ["conditions"],
    additionalProperties: false,
  });
});

Deno.test("a pipe reaches helm again after a restart, on the same port and key", async () => {
  const first = new ToolSocket({ log: () => {} });
  await first.start();
  const port = first.port!;
  const lease = first.lease("s1", [echo]);
  const pipe = client(lease.server);
  try {
    assert(served(await pipe.call(1, "ping")));
    await first.stop();
    // helm comes back on its port, and knows the key once it takes the
    // process up again.
    const second = new ToolSocket({ log: () => {} });
    await second.start(port);
    try {
      assertEquals(second.port, port);
      second.lease("s1", [echo], undefined, lease.key);
      // A call goes through once the pipe has connected again.
      let answer: Record<string, unknown> | null = null;
      for (let id = 2; id < 40 && !served(answer); id++) {
        answer = await pipe.call(id, "tools/call", {
          name: "echo",
          arguments: { text: "again" },
        });
        if (!served(answer)) {
          await new Promise((done) => setTimeout(done, 200));
        }
      }
      assert(served(answer), JSON.stringify(answer));
    } finally {
      await second.stop();
    }
  } finally {
    await pipe.close();
  }
});

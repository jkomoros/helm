import { assert, assertRejects } from "@std/assert";
import { RpcConnection, spawnRpcProcess } from "../src/host/json-rpc.ts";

const env = { PATH: Deno.env.get("PATH") ?? "/usr/bin:/bin" };

/** Reads every message, resolving once the process has exited. */
async function drain(messages: AsyncIterable<unknown>) {
  for await (const _ of messages) { /* nothing */ }
}

Deno.test("a process that ignores SIGTERM is killed after the grace", async () => {
  const process = spawnRpcProcess({
    executable: "sh",
    args: ["-c", "trap '' TERM; exec sleep 60"],
    cwd: Deno.cwd(),
    env,
    killGraceMs: 100,
  });
  const ended = drain(process.messages);
  // Long enough for sh to set the trap.
  await new Promise((r) => setTimeout(r, 100));
  const start = Date.now();
  process.kill();
  await ended;
  assert(Date.now() - start < 5_000);
});

Deno.test("a failed write ends the process and fails what waits on it", async () => {
  const process = spawnRpcProcess({
    executable: "sh",
    // Closes its stdin, then hangs with stdout open.
    args: ["-c", "exec 0<&-; trap '' TERM; exec sleep 60"],
    cwd: Deno.cwd(),
    env,
    killGraceMs: 100,
  });
  const connection = new RpcConnection(process, "test");
  const pumping = connection.pump(() => {}, () => {});
  await new Promise((r) => setTimeout(r, 100));
  await assertRejects(() => connection.request("hello", {}), Error);
  await pumping;
});

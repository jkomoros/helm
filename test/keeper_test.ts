import { assert, assertEquals } from "@std/assert";
import { fileURLToPath } from "node:url";
import { Keeper, type KeptProcess } from "../src/keeper/client.ts";
import type { RpcMessage } from "../src/host/json-rpc.ts";

const ECHO = fileURLToPath(new URL("./echo-agent.ts", import.meta.url));

function echo(keeper: Keeper, name = "acp:s1"): KeptProcess {
  return keeper.spawn({
    name,
    executable: Deno.execPath(),
    args: ["run", "--no-config", "--no-lock", "--quiet", ECHO],
    cwd: Deno.cwd(),
    env: {},
    meta: { sessionId: "agent-1" },
  });
}

/** The next `count` messages, each acknowledged unless told not to. */
async function take(
  process: KeptProcess,
  count: number,
  ack = true,
): Promise<RpcMessage[]> {
  const got: RpcMessage[] = [];
  const iterator = process.messages[Symbol.asyncIterator]();
  while (got.length < count) {
    const next = await iterator.next();
    if (next.done) break;
    got.push(next.value);
    if (ack) process.handled(next.value);
  }
  return got;
}

Deno.test({
  name:
    "the keeper keeps a process across a detach, and gives back what was not handled",
  sanitizeResources: false,
  sanitizeOps: false,
  async fn() {
    const dir = Deno.makeTempDirSync({ prefix: "helm-keeper-" });
    const keeper = new Keeper(dir);
    try {
      const first = echo(keeper);
      first.send({ hello: 1 });
      const [hello] = await take(first, 1);
      assertEquals(hello, { echo: { hello: 1 } });
      assert(first.pid);

      // A request left unanswered is held; one more line is not handled.
      first.send({ ask: "may I?" });
      const [ask] = await take(first, 1, false);
      first.hold(ask);
      first.handled(ask);
      first.send({ say: 2 });
      await take(first, 2, false);
      first.detach();

      const [info] = await keeper.list();
      assertEquals(info.name, "acp:s1");
      assertEquals(info.meta, { sessionId: "agent-1" });
      assertEquals(info.attached, false);

      // helm comes back: the held request first, then what was not handled.
      const second = keeper.attach(info);
      const again = await take(second, 3);
      assertEquals(again, [
        { echo: { ask: "may I?" } },
        { said: 0 },
        { said: 1 },
      ]);
      assert(again.every((message) => second.replayed(message)));
      second.release(again[0]);
      // And it still runs.
      second.send({ after: true });
      const [after] = await take(second, 1);
      assertEquals(after, { echo: { after: true } });
      assert(!second.replayed(after));

      second.kill();
      const rest = await take(second, 1);
      assertEquals(rest, []);
      const gone = Date.now() + 5_000;
      while ((await keeper.list()).length > 0 && Date.now() < gone) {
        await new Promise((done) => setTimeout(done, 20));
      }
      assertEquals(await keeper.list(), []);
    } finally {
      Deno.removeSync(dir, { recursive: true });
    }
  },
});

Deno.test("the keeper and its client agree on its version", async () => {
  const { KEEPER_VERSION } = await import("../src/keeper/client.ts");
  const source = await Deno.readTextFile(
    new URL("../src/keeper/keeper.ts", import.meta.url),
  );
  assert(source.includes(`const VERSION = ${KEEPER_VERSION};`));
});

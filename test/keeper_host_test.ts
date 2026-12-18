/**
 * End to end, with the keeper for real: two helms in turn on one database
 * and one data directory, an Antigravity session whose process (a script
 * that plays `agy acp`) runs under the keeper, and a restart between them.
 */

import { assert, assertEquals } from "@std/assert";
import { fileURLToPath } from "node:url";
import { AcpDriver } from "../src/host/acp-driver.ts";
import { ANTIGRAVITY } from "../src/host/antigravity.ts";
import { AgentHost } from "../src/host/host.ts";
import { Store } from "../src/host/store.ts";
import { Keeper } from "../src/keeper/client.ts";

const AGENT = fileURLToPath(new URL("./fake-agy.ts", import.meta.url));

async function helm(dir: string, id: number) {
  const store = new Store(`${dir}/helm.db`);
  const keeper = new Keeper(dir);
  let next = id * 1000;
  const host = new AgentHost({
    store,
    drivers: [
      new AcpDriver({
        agent: {
          ...ANTIGRAVITY,
          args: ["run", "--no-config", "--no-lock", "--quiet", AGENT],
        },
        executable: Deno.execPath(),
        baseEnv: Deno.env.toObject(),
        run: () => Promise.reject(new Error("not in a test")),
        keeper,
      }),
    ],
    config: {
      profiles: ["~/.claude"],
      defaultProfile: "~/.claude",
      defaultMode: "auto",
      defaultSandbox: false,
      idleReleaseMinutes: 0,
      nameSessions: false,
      resumeInterrupted: true,
    },
    newId: () => `id-${++next}`,
    resolveRepo: (cwd) => ({ repoRoot: cwd, externalGitDir: null }),
    linkedWorktrees: () => [],
  });
  await host.start();
  return {
    host,
    store,
    keeper,
    async stop() {
      await host.stop();
      store.close();
    },
  };
}

/** Waits until `check` holds, or fails after a few seconds. */
async function until(check: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 8_000;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting: ${what}`);
    await new Promise((done) => setTimeout(done, 20));
  }
}

function texts(host: AgentHost, id: string): string[] {
  return host.eventsAfter(id, 0).filter((event) =>
    event.source === "provider" && event.kind === "assistant"
  ).map((event) => event.text ?? "");
}

async function startSession(host: AgentHost, cwd: string, prompt: string) {
  const receipt = await host.execute({
    id: `start-${prompt}`,
    kind: "start",
    issuedBy: "local",
    cwd,
    prompt,
    provider: "antigravity",
    trustDirectory: true,
  });
  assertEquals(receipt.status, "succeeded", JSON.stringify(receipt));
  return receipt.sessionId!;
}

const options = { sanitizeResources: false, sanitizeOps: false };

Deno.test({
  ...options,
  name:
    "a permission request survives a restart: the same act, answered, runs in the same process",
  async fn() {
    const dir = Deno.makeTempDirSync({ prefix: "helm-kept-" });
    try {
      const first = await helm(dir, 1);
      const id = await startSession(first.host, dir, "ask");
      await until(
        () => first.host.pendingHeldActs().length === 1,
        "the request",
      );
      const [act] = first.host.pendingHeldActs();
      const [before] = await first.keeper.list();
      await first.stop();

      const second = await helm(dir, 2);
      // Nothing was cut off: no resume, the same request, the same process.
      await until(
        () => second.host.pendingHeldActs().length === 1,
        "the request again",
      );
      assertEquals(second.host.pendingHeldActs().map((a) => a.id), [act.id]);
      assertEquals(second.host.listSessions()[0].status, "waiting");
      assert(
        !second.host.eventsAfter(id, 0).some((e) => e.kind === "helm.resumed"),
      );
      const answer = await second.host.execute({
        id: "allow",
        kind: "answer-held-act",
        issuedBy: "local",
        sessionId: id,
        heldActId: act.id,
        digest: act.digest,
        decision: "allow",
      });
      assertEquals(answer.status, "succeeded", JSON.stringify(answer));
      await until(
        () => second.host.listSessions()[0].status === "idle",
        "the turn's end",
      );
      assertEquals(texts(second.host, id), ["answered allow"]);
      const [after] = await second.keeper.list();
      assertEquals(after.pid, before.pid);
      // A prompt now goes to the same process.
      await second.host.execute({
        id: "p",
        kind: "prompt",
        issuedBy: "local",
        sessionId: id,
        text: "more",
      });
      await until(
        () => texts(second.host, id).length === 2,
        "the second answer",
      );
      assertEquals(texts(second.host, id)[1], "heard more");
      assertEquals((await second.keeper.list())[0].pid, before.pid);
      // Archived, its process is not taken up by the next helm, but ended.
      await second.host.execute({
        id: "a",
        kind: "archive",
        issuedBy: "local",
        sessionId: id,
        archived: true,
      });
      await second.stop();
      const third = await helm(dir, 3);
      const gone = Date.now() + 8_000;
      while ((await third.keeper.list()).length > 0 && Date.now() < gone) {
        await new Promise((done) => setTimeout(done, 50));
      }
      assertEquals(await third.keeper.list(), []);
      await third.stop();
    } finally {
      Deno.removeSync(dir, { recursive: true });
    }
  },
});

Deno.test({
  ...options,
  name: "a turn runs on while helm is down, and what it said is taken up once",
  async fn() {
    const dir = Deno.makeTempDirSync({ prefix: "helm-kept-" });
    try {
      const first = await helm(dir, 1);
      const id = await startSession(first.host, dir, "slow");
      await until(
        () =>
          first.host.eventsAfter(id, 0).some((e) =>
            e.kind === "delta" || e.kind === "assistant"
          ),
        "the first part",
      );
      await first.stop();
      // The turn ends while no helm is running.
      await new Promise((done) => setTimeout(done, 900));

      const second = await helm(dir, 2);
      await until(
        () => second.host.listSessions()[0].status === "idle",
        "the turn's end",
      );
      const said = texts(second.host, id).join("");
      assert(said.includes("second part"), said);
      // Once: the log has one turn end, and no resume.
      const events = second.host.eventsAfter(id, 0);
      assertEquals(events.filter((e) => e.kind === "result").length, 1);
      assert(!events.some((e) => e.kind === "helm.resumed"));
      await second.stop();
    } finally {
      Deno.removeSync(dir, { recursive: true });
    }
  },
});

import { assert, assertEquals } from "@std/assert";
import { Deployer } from "../src/deploy.ts";
import { AgentHost } from "../src/host/host.ts";
import { Store } from "../src/host/store.ts";
import { claudeEvents, FakeDriver } from "./fake-driver.ts";

const cwd = Deno.makeTempDirSync({ prefix: "helm-test-" });
globalThis.addEventListener("unload", () => Deno.removeSync(cwd));

const OLD = "aaaaaaaaaaaa";
const NEW = "bbbbbbbbbbbb";

async function rig(options: { supervised?: boolean } = {}) {
  const store = new Store(":memory:");
  const driver = new FakeDriver();
  const host = new AgentHost({
    store,
    driver,
    config: {
      profiles: ["~/.claude"],
      defaultProfile: "~/.claude",
      defaultMode: "auto",
      defaultSandbox: false,
      idleReleaseMinutes: 0,
      helmDir: cwd,
    },
    resolveRepo: (dir) => ({ repoRoot: dir, externalGitDir: null }),
  });
  await host.start();
  const state = {
    head: OLD,
    restarts: 0,
    preflights: 0,
    preflight: (): Promise<string | null> => Promise.resolve(null),
  };
  const deployer = new Deployer({
    host,
    running: OLD,
    supervised: options.supervised ?? true,
    head: () => state.head,
    preflight: () => {
      state.preflights++;
      return state.preflight();
    },
    restart: () => state.restarts++,
  });
  const receipt = await host.execute({
    id: "f1",
    kind: "feedback",
    issuedBy: "local",
    text: "bigger buttons",
  });
  const id = receipt.sessionId!;
  return {
    host,
    driver,
    state,
    id,
    endTurn: async (session = id) => {
      driver.emit(session, claudeEvents.result());
      await settle();
    },
    notes: () =>
      host.eventsAfter(id, 0).filter((event) => event.kind === "helm.note")
        .map((event) => event.text ?? ""),
    async stop() {
      deployer.stop();
      await host.stop();
      store.close();
    },
  };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

Deno.test("a landed commit is deployed once the orchestrator's turn ends", async () => {
  const { state, endTurn, stop } = await rig();
  state.head = NEW;
  await settle();
  assertEquals(state.preflights, 0);
  await endTurn();
  assertEquals([state.preflights, state.restarts], [1, 1]);
  await stop();
});

Deno.test("a turn that lands nothing deploys nothing", async () => {
  const { state, endTurn, notes, stop } = await rig();
  await endTurn();
  assertEquals([state.preflights, state.restarts], [0, 0]);
  assertEquals(notes(), []);
  await stop();
});

Deno.test("a deploy waits for every session to go quiet", async () => {
  const { host, state, endTurn, notes, stop } = await rig();
  const other = (await host.execute({
    id: "s1",
    kind: "start",
    issuedBy: "local",
    cwd,
    prompt: "other work",
  })).sessionId!;
  state.head = NEW;
  await endTurn();
  assertEquals([state.preflights, state.restarts], [1, 0]);
  assert(notes().some((note) => note.includes("other work")));
  await endTurn(other);
  assertEquals([state.preflights, state.restarts], [1, 1]);
  await stop();
});

Deno.test("feedback that arrives during the checks holds the restart", async () => {
  const { host, state, endTurn, stop } = await rig();
  let finish = (_: string | null) => {};
  state.preflight = () => new Promise((resolve) => (finish = resolve));
  state.head = NEW;
  await endTurn();
  await host.execute({
    id: "f2",
    kind: "feedback",
    issuedBy: "local",
    text: "one more thing",
  });
  finish(null);
  await settle();
  assertEquals(state.restarts, 0);
  await endTurn();
  assertEquals([state.preflights, state.restarts], [1, 1]);
  await stop();
});

Deno.test("a commit that replaces the one being checked is checked itself", async () => {
  const { state, endTurn, stop } = await rig();
  state.preflight = () => {
    state.head = "cccccccccccc";
    return Promise.resolve(null);
  };
  state.head = NEW;
  await endTurn();
  assertEquals([state.preflights, state.restarts], [2, 1]);
  await stop();
});

Deno.test("a failed check keeps the old code and tells the orchestrator once", async () => {
  const { driver, state, endTurn, id, stop } = await rig();
  state.preflight = () => Promise.resolve("it broke");
  state.head = NEW;
  await endTurn();
  const call = driver.calls.at(-1)!;
  assert(call.method === "prompt" && call.id === id);
  assert(call.input.text.includes("it broke"));
  // The turn that answers it changes nothing, so nothing is tried again.
  await endTurn();
  assertEquals([state.preflights, state.restarts], [1, 0]);
  assertEquals(driver.calls.length, 2);
  await stop();
});

Deno.test("with nothing to start it again, helm does not exit", async () => {
  const { state, endTurn, notes, stop } = await rig({ supervised: false });
  state.head = NEW;
  await endTurn();
  await endTurn();
  assertEquals([state.preflights, state.restarts], [1, 0]);
  assert(notes().at(-1)!.includes("by hand"));
  await stop();
});

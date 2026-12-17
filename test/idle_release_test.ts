import { assertEquals } from "@std/assert";
import { AgentHost } from "../src/host/host.ts";
import { Store } from "../src/host/store.ts";
import { claudeEvents, FakeDriver } from "./fake-driver.ts";

const cwd = Deno.makeTempDirSync({ prefix: "helm-release-" });
globalThis.addEventListener("unload", () => Deno.removeSync(cwd));

// An idle session's process is let go in the session's queue: a prompt
// sent while it is closing waits for it to close, and then starts afresh,
// rather than being handed to the process on its way out.
Deno.test("a prompt sent while an idle session is released waits for the release", async () => {
  const store = new Store(":memory:");
  const driver = new FakeDriver();
  let closed = () => {};
  const closing = new Promise<void>((resolve) => (closed = resolve));
  driver.release = (id: string) => {
    driver.calls.push({ method: "release", id });
    return closing.then(() => driver.close(id));
  };
  const host = new AgentHost({
    store,
    drivers: [driver],
    config: {
      profiles: ["~/.claude"],
      defaultProfile: "~/.claude",
      defaultMode: "auto",
      defaultSandbox: true,
      // 30ms.
      idleReleaseMinutes: 0.0005,
      nameSessions: false,
    },
    resolveRepo: (dir) => ({ repoRoot: dir, externalGitDir: null }),
  });
  await host.start();
  const started = await host.execute({
    id: "s1",
    kind: "start",
    issuedBy: "local",
    trustDirectory: true,
    cwd,
    prompt: "hello",
  });
  const id = started.sessionId!;
  driver.emit(id, claudeEvents.init());
  driver.emit(id, claudeEvents.result("done"));
  await new Promise((r) => setTimeout(r, 80));
  const methods = () => driver.calls.map((c) => c.method);
  assertEquals(methods(), ["startSession", "release"]);
  const sent = host.execute({
    id: "p1",
    kind: "prompt",
    issuedBy: "local",
    sessionId: id,
    text: "more",
  });
  await new Promise((r) => setTimeout(r, 20));
  assertEquals(methods(), ["startSession", "release"]);
  closed();
  assertEquals((await sent).status, "succeeded");
  assertEquals(methods(), ["startSession", "release", "prompt"]);
  await host.stop();
  store.close();
});

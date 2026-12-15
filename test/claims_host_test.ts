import { assert, assertEquals } from "@std/assert";
import { AgentHost } from "../src/host/host.ts";
import { Store } from "../src/host/store.ts";
import type { Command, HostNotification } from "../src/host/types.ts";
import { parseClientMessage } from "../src/web/protocol.ts";
import { claudeEvents, FakeDriver } from "./fake-driver.ts";

const cwd = Deno.makeTempDirSync({ prefix: "helm-claims-test-" });
const dataDir = Deno.makeTempDirSync({ prefix: "helm-claims-data-" });
globalThis.addEventListener("unload", () => {
  Deno.removeSync(cwd, { recursive: true });
  Deno.removeSync(dataDir, { recursive: true });
});

async function rig(agents = true) {
  const driver = new FakeDriver();
  const store = new Store(":memory:");
  let next = 0;
  const host = new AgentHost({
    store,
    drivers: [driver],
    config: {
      profiles: ["~/.claude"],
      defaultProfile: "~/.claude",
      defaultMode: "auto",
      defaultSandbox: true,
      idleReleaseMinutes: 0,
      dataDir,
      resumeInterrupted: false,
      claims: { agents },
    },
    newId: () => `id-${++next}`,
    resolveRepo: (dir) => ({ repoRoot: dir, externalGitDir: "/repo/.git" }),
  });
  await host.start();
  const notifications: HostNotification[] = [];
  host.subscribe((notification) => notifications.push(notification));
  let commands = 0;
  const run = async (command: Record<string, unknown>) => {
    // Through the same door a page's command comes in by.
    const parsed = parseClientMessage(
      JSON.stringify({
        type: "command",
        command: { id: `c-${++commands}`, ...command },
      }),
      "alice",
    ) as { command: Command };
    return await host.execute(parsed.command);
  };
  const start = async (prompt: string) => {
    const receipt = await run({
      kind: "start",
      trustDirectory: true,
      cwd,
      prompt,
    });
    assertEquals(receipt.status, "succeeded", JSON.stringify(receipt));
    return receipt.sessionId!;
  };
  return { host, driver, store, notifications, run, start };
}

Deno.test("only what the human typed into a session is queued for claims", async () => {
  const { host, driver, start, run } = await rig();
  const id = await start("Fix the login bug, and never force push here.");
  assertEquals(host.claims().summary.queued, 1);
  const [prompt] = host.eventsAfter(id, 0);
  assertEquals((prompt.native as { origin: string }).origin, "human");
  driver.emit(id, claudeEvents.init());
  driver.emit(id, claudeEvents.assistant("Done. Shall I push the branch?"));
  driver.emit(id, claudeEvents.result("done"));
  await run({
    kind: "prompt",
    sessionId: id,
    text: "No: always open a draft PR first and wait for me.",
  });
  assertEquals(host.claims().summary.queued, 2);

  // The extractor's own session is a prompt from helm, and is not queued.
  const receipt = await run({ kind: "claims-run", run: "extract" });
  assertEquals(receipt.status, "succeeded", JSON.stringify(receipt));
  const call = driver.calls.findLast((call) => call.method === "startSession")!;
  assert(call.method === "startSession");
  assertEquals(call.input.bare, true);
  assertEquals(call.input.model, "sonnet");
  assertEquals(call.input.sandbox, false);
  assert(call.input.text.includes("always open a draft PR first"));
  // The agent's turn the message answered goes along as context.
  assert(call.input.text.includes("Shall I push the branch?"));
  const agent = host.listSessions().find((session) => session.id === call.id)!;
  assertEquals([agent.role, agent.archived], ["claims", true]);
  const [agentPrompt] = host.eventsAfter(call.id, 0);
  assertEquals((agentPrompt.native as { origin: string }).origin, "helm");
  // Being read, and nothing new waiting.
  assertEquals(host.claims().summary.queued, 0);

  // It cannot be typed to, and is refused whatever it asks to do.
  const typed = await run({ kind: "prompt", sessionId: call.id, text: "hi" });
  assertEquals(typed.status, "failed");
  const asked = await driver.ask(call.id, "Bash", { command: "git push" });
  assertEquals(asked.outcome, "deny");
  assertEquals(host.pendingHeldActs(), []);

  driver.emit(
    call.id,
    claudeEvents.result(JSON.stringify({
      items: [{
        message: 2,
        type: "new",
        statement: "Open a draft PR first and wait for my go.",
        load: "high",
        outward: true,
        quote: "always open a draft PR first and wait for me",
      }],
    })),
  );
  await host.claimsEngine.settled();
  const { claims, summary, runs } = host.claims();
  assertEquals(summary.queued, 0);
  assertEquals(summary.proposed, 1);
  assertEquals(summary.active, 0);
  assertEquals(claims[0].evidence[0].sessionId, id);
  assertEquals(runs[0].state, "succeeded");
  // Its provider process is not kept.
  assert(driver.calls.some((c) => c.method === "release" && c.id === call.id));
  await host.stop();
});

Deno.test("a new session is given the active claims, and no held or proposed one", async () => {
  const { host, driver, start, run, notifications } = await rig(false);
  await run({ kind: "claim-add", statement: "Number the options you give." });
  const held = await run({
    kind: "claim-add",
    statement: "Push feature branches freely.",
  });
  assertEquals(held.result, {
    claimId: "push-feature-branches-freely",
    held: true,
  });
  await run({
    kind: "claim-add",
    statement: "Use the app runner.",
    scope: "repo:app",
  });
  assert(notifications.some((notification) => notification.type === "claims"));
  await start("hello there");
  const call = driver.calls.at(-1)!;
  assert(call.method === "startSession");
  const given = call.input.instructions ?? "";
  assert(given.includes("Number the options you give. `[number-the-options"));
  assert(given.includes("preferences, not permissions"));
  assert(!given.includes("Push feature branches"));
  assert(!given.includes("app runner"));
  assert(!call.input.bare);

  // Released by name, it is in the next session's.
  const released = await run({
    kind: "claim-update",
    claimId: "push-feature-branches-freely",
    action: "release-hold",
  });
  assertEquals(released.status, "succeeded");
  await start("hello again");
  const next = driver.calls.at(-1)!;
  assert(next.method === "startSession");
  assert(next.input.instructions!.includes("Push feature branches freely."));
  await host.stop();
});

Deno.test("a claim never answers a permission request", async () => {
  const { host, driver, start, run } = await rig(false);
  await run({ kind: "claim-add", statement: "Push feature branches freely." });
  await run({
    kind: "claim-update",
    claimId: "push-feature-branches-freely",
    action: "release-hold",
  });
  const id = await start("hello there");
  driver.emit(id, claudeEvents.init());
  const asked = driver.ask(id, "Bash", { command: "git push" });
  await new Promise((resolve) => setTimeout(resolve, 0));
  // Held for the human, as ever.
  assertEquals(host.pendingHeldActs().length, 1);
  await host.stop();
  await asked.catch(() => {});
});

Deno.test("a claims command that may not run fails with words to read", async () => {
  const { host, run } = await rig(false);
  const off = await run({ kind: "claims-run", run: "extract" });
  assertEquals(off.status, "failed");
  assertEquals(off.error?.code, "agents-off");
  const none = await run({
    kind: "claim-update",
    claimId: "nope",
    action: "confirm",
  });
  assertEquals(none.error?.code, "no-claim");
  await host.stop();
});

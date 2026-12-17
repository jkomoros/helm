// Files attached to a reply box other than the composer (a decision card's
// "Tell it something different", an assumption's "No, instead") go the way
// the composer's do: the page's own sending, through a prompt command, to
// the agent.

import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { AgentHost } from "../src/host/host.ts";
import { Store } from "../src/host/store.ts";
import { type Attachment, Attachments } from "../src/client/attachments.ts";
import { sendAttached, sentFiles } from "../src/client/attach-view.ts";
import { forHelm } from "../src/client/overview-model.ts";
import { FakeDriver } from "./fake-driver.ts";

const cwd = Deno.makeTempDirSync({ prefix: "helm-test-" });
globalThis.addEventListener("unload", () => Deno.removeSync(cwd));

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

async function rig() {
  const dataDir = Deno.makeTempDirSync({ prefix: "helm-test-data-" });
  const store = new Store(":memory:");
  const driver = new FakeDriver("claude");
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
      nameSessions: false,
      dataDir,
    },
    newId: () => `id-${++next}`,
    resolveRepo: (dir) => ({ repoRoot: dir, externalGitDir: null }),
  });
  await host.start();
  const started = await host.execute({
    id: "start",
    kind: "start",
    trustDirectory: true,
    issuedBy: "local",
    cwd,
    prompt: "hello",
    provider: "claude",
  });
  assertEquals(started.status, "succeeded", JSON.stringify(started));
  return {
    host,
    driver,
    dataDir,
    sessionId: started.sessionId!,
    async stop() {
      await host.stop();
      store.close();
      Deno.removeSync(dataDir, { recursive: true });
    },
  };
}

function lastPrompt(driver: FakeDriver) {
  const call = driver.calls.findLast((call) => call.method === "prompt");
  assert(call?.method === "prompt");
  return call.input;
}

/** A reply box's files, as the page keeps them, with a screenshot in. */
async function boxWithScreenshot(): Promise<Attachments> {
  const box = new Attachments(null, () => {}, "reply:action:s1");
  const refused = await box.add([
    new File([PNG], "Screenshot.png", { type: "image/png" }),
  ]);
  assertEquals(refused, null);
  return box;
}

Deno.test("an image attached to a waiting-on-you card's reply reaches the agent", async () => {
  const { host, driver, dataDir, sessionId, stop } = await rig();
  const box = await boxWithScreenshot();
  const text = "It fails like this";
  // As the card sends: the words, what it asked quoted, and the files.
  const sent = await sendAttached(
    text,
    box,
    async (files) =>
      (await host.execute({
        id: "tell",
        issuedBy: "local",
        kind: "prompt",
        sessionId,
        text,
        files: sentFiles(files),
        comments: forHelm([{
          quote: "Run `make login` on this machine",
          who: "agent",
          text: "",
        }]),
      })).status === "succeeded",
  );
  assertEquals(sent, "sent");
  // Gone from the box once helm has them.
  assertEquals(box.files, []);
  const input = lastPrompt(driver);
  assertStringIncludes(input.text, "Run `make login` on this machine");
  assertStringIncludes(input.text, text);
  assertStringIncludes(input.text, "[Attached, to open with your Read tool:");
  assertEquals(input.images?.length, 1);
  assert(input.images![0].startsWith(dataDir));
  assertEquals(
    Array.from(Deno.readFileSync(input.images![0])),
    Array.from(PNG),
  );
  await stop();
});

Deno.test("a reply of an attachment alone is sent, and one that fails keeps its files", async () => {
  const { host, driver, sessionId, stop } = await rig();
  const box = await boxWithScreenshot();
  const send = async (files: Attachment[]) =>
    (await host.execute({
      id: crypto.randomUUID(),
      issuedBy: "local",
      kind: "prompt",
      sessionId,
      text: "",
      files: sentFiles(files),
    })).status === "succeeded";
  driver.failNext = "down";
  assertEquals(await sendAttached("", box, send), "failed");
  // Back in the box, to send again.
  assertEquals(box.files.map((file) => file.name), ["Screenshot.png"]);
  assertEquals(await sendAttached("", box, send), "sent");
  assert(lastPrompt(driver).text.startsWith("See what is attached."));
  assertEquals(lastPrompt(driver).images?.length, 1);
  // With nothing attached and nothing typed, nothing is sent.
  const calls = driver.calls.length;
  assertEquals(await sendAttached("", box, send), "nothing");
  assertEquals(driver.calls.length, calls);
  await stop();
});

Deno.test("an image attached to an assumption's rejection reaches the agent with it", async () => {
  const { host, driver, sessionId, stop } = await rig();
  await driver.tool(sessionId, "note_assumption", { text: "Use SQLite." });
  const box = await boxWithScreenshot();
  const sent = await sendAttached(
    "",
    box,
    async (files) =>
      (await host.execute({
        id: "reject",
        issuedBy: "local",
        kind: "prompt",
        sessionId,
        text: "",
        files: sentFiles(files),
        rejects: "a1",
      })).status === "succeeded",
    true,
  );
  assertEquals(sent, "sent");
  const input = lastPrompt(driver);
  assertStringIncludes(input.text, "rejects your assumption a1");
  assertEquals(input.images?.length, 1);
  assertEquals(
    host.sessionOverview(sessionId)!.assumptions[0].state,
    "rejected",
  );
  await stop();
});

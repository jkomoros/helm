import { assert, assertEquals } from "@std/assert";
import { join } from "node:path";
import { AgentHost } from "../src/host/host.ts";
import { Store } from "../src/host/store.ts";
import { textInput } from "../src/host/codex-driver.ts";
import { readAttachedImage } from "../src/host/attachments.ts";
import { imageType } from "../src/host/images.ts";
import type { EventRecord, ProviderId } from "../src/host/types.ts";
import { storeKey } from "../src/client/attachments.ts";
import { MAIN_SCOPE, Transcript } from "../src/shared/model.ts";
import { PageAssets } from "../src/web/assets.ts";
import { serve } from "../src/web/server.ts";
import { FakeDriver } from "./fake-driver.ts";

const cwd = Deno.makeTempDirSync({ prefix: "helm-test-" });
globalThis.addEventListener("unload", () => Deno.removeSync(cwd));

/** A PNG's first bytes: enough for a file the page would show. */
const PNG = btoa("\x89PNG\r\n\x1a\nfake");

async function rig() {
  const dataDir = Deno.makeTempDirSync({ prefix: "helm-test-data-" });
  const store = new Store(":memory:");
  const claude = new FakeDriver("claude");
  const codex = new FakeDriver("codex");
  const antigravity = new FakeDriver("antigravity");
  let next = 0;
  const host = new AgentHost({
    store,
    drivers: [claude, codex, antigravity],
    config: {
      profiles: ["~/.claude"],
      defaultProfile: "~/.claude",
      defaultMode: "auto",
      codexProfiles: ["~/.codex"],
      defaultCodexProfile: "~/.codex",
      defaultSandbox: true,
      idleReleaseMinutes: 0,
      nameSessions: false,
      dataDir,
    },
    newId: () => `id-${++next}`,
    resolveRepo: (dir) => ({ repoRoot: dir, externalGitDir: null }),
  });
  await host.start();
  let commands = 0;
  return {
    host,
    store,
    dataDir,
    drivers: { claude, codex, antigravity },
    async start(provider: ProviderId) {
      const receipt = await host.execute({
        id: `start-${++commands}`,
        kind: "start",
        trustDirectory: true,
        issuedBy: "local",
        cwd,
        prompt: "hello",
        provider,
      });
      assertEquals(receipt.status, "succeeded", JSON.stringify(receipt));
      return receipt.sessionId!;
    },
    async send(sessionId: string, text: string) {
      return await host.execute({
        id: `send-${++commands}`,
        kind: "prompt",
        issuedBy: "local",
        sessionId,
        text,
        files: [
          { name: "Screen Shot.png", data: PNG },
          { name: "notes.txt", data: btoa("some notes") },
        ],
      });
    },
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

Deno.test("files sent to a Claude session are saved and named for its Read tool", async () => {
  const { host, store, dataDir, drivers, start, send, stop } = await rig();
  const id = await start("claude");
  const receipt = await send(id, "what is wrong here?");
  assertEquals(receipt.status, "succeeded", JSON.stringify(receipt));
  const input = lastPrompt(drivers.claude);
  assert(input.text.startsWith("what is wrong here?\n\n"));
  assert(input.text.includes("[Attached, to open with your Read tool:\n"));
  const paths = input.text.split("\n").map((line) => line.replace(/\]$/, ""))
    .filter((line) => line.startsWith(dataDir));
  assertEquals(paths.length, 2);
  assertEquals(Deno.readTextFileSync(paths[1]), "some notes");
  // Only the image is offered as an image; Claude's driver leaves it.
  assertEquals(input.images, [paths[0]]);

  // The log names the files by ref, keeps what was typed, and not the bytes.
  const event = store.eventsTail(id, 5).events.findLast((event) =>
    event.kind === "helm.prompt"
  )!;
  const native = event.native as Record<string, unknown>;
  assertEquals(native.typed, "what is wrong here?");
  const files = native.attachments as { name: string; ref: string }[];
  assertEquals(files.map((file) => file.name), [
    "Screen Shot.png",
    "notes.txt",
  ]);
  assert(!JSON.stringify(event).includes(PNG));

  // The page can have the image back, and nothing else.
  assertEquals(host.attachedImage(files[0].ref)?.type, "image/png");
  assertEquals(host.attachedImage(files[1].ref), undefined);
  await stop();
});

Deno.test("files attached to the first prompt reach the first turn, and not the command log", async () => {
  const { store, dataDir, drivers, host, stop } = await rig();
  const receipt = await host.execute({
    id: "start-files",
    kind: "start",
    trustDirectory: true,
    issuedBy: "local",
    cwd,
    prompt: "what is wrong here?",
    provider: "claude",
    files: [
      { name: "Screen Shot.png", data: PNG },
      { name: "notes.txt", data: btoa("some notes") },
    ],
  });
  assertEquals(receipt.status, "succeeded", JSON.stringify(receipt));
  const call = drivers.claude.calls.findLast((call) =>
    call.method === "startSession"
  );
  assert(call?.method === "startSession");
  const { text, images } = call.input;
  assert(text.startsWith("what is wrong here?\n\n"), text);
  assert(text.includes("[Attached, to open with your Read tool:\n"), text);
  const paths = text.split("\n").map((line) => line.replace(/\]$/, ""))
    .filter((line) => line.startsWith(dataDir));
  assertEquals(paths.length, 2);
  assertEquals(Deno.readTextFileSync(paths[1]), "some notes");
  assertEquals(images, [paths[0]]);

  const id = receipt.sessionId!;
  const event = store.eventsTail(id, 5).events.find((event) =>
    event.kind === "helm.prompt"
  )!;
  const native = event.native as Record<string, unknown>;
  assertEquals(native.typed, "what is wrong here?");
  assertEquals(
    (native.attachments as { name: string }[]).map((file) => file.name),
    ["Screen Shot.png", "notes.txt"],
  );
  // Saved once: a start the human must first agree to saves nothing.
  const refused = await host.execute({
    id: "start-untrusted",
    kind: "start",
    issuedBy: "local",
    cwd: Deno.makeTempDirSync({ prefix: "helm-test-new-" }),
    prompt: "here too",
    provider: "claude",
    files: [{ name: "notes.txt", data: btoa("some notes") }],
  });
  assertEquals(refused.error?.code, "untrusted-directory");
  assertEquals([...Deno.readDirSync(join(dataDir, "attachments"))].length, 1);
  const row = store.database.prepare(
    "SELECT payload FROM commands WHERE id = 'start-files'",
  ).get() as { payload: string };
  assert(!row.payload.includes(PNG), row.payload);
  assert(row.payload.includes("notes.txt"), row.payload);
  await stop();
});

Deno.test("a message of files alone still says something", async () => {
  const { drivers, start, send, stop } = await rig();
  const id = await start("claude");
  await send(id, "  ");
  assert(lastPrompt(drivers.claude).text.startsWith("See what is attached."));
  await stop();
});

Deno.test("Codex is given an attached image as an image, and every file's path", async () => {
  const { drivers, start, send, stop } = await rig();
  const id = await start("codex");
  await send(id, "look");
  const input = lastPrompt(drivers.codex);
  assert(input.text.includes("[Attached, saved at:\n"));
  assert(!input.text.includes("Read tool"));
  assertEquals(input.images?.length, 1);
  assert(input.images![0].endsWith("1-Screen-Shot.png"));
  // As app-server takes it.
  assertEquals(textInput("look", input.images), [
    { type: "text", text: "look", text_elements: [] },
    { type: "localImage", path: input.images![0] },
  ]);
  assertEquals(textInput("plain"), [
    { type: "text", text: "plain", text_elements: [] },
  ]);
  await stop();
});

Deno.test("Antigravity is told the paths", async () => {
  const { drivers, start, send, stop } = await rig();
  const id = await start("antigravity");
  await send(id, "look");
  assert(lastPrompt(drivers.antigravity).text.includes("[Attached, saved at:"));
  await stop();
});

Deno.test("an attached image is read back only from its own place", () => {
  const dataDir = Deno.makeTempDirSync({ prefix: "helm-test-data-" });
  const id = crypto.randomUUID();
  Deno.mkdirSync(`${dataDir}/attachments/${id}`, { recursive: true });
  Deno.writeTextFileSync(`${dataDir}/attachments/${id}/1-a.png`, "x");
  Deno.writeTextFileSync(`${dataDir}/secret.png`, "x");
  assertEquals(readAttachedImage(dataDir, `${id}/1-a.png`)?.type, "image/png");
  assertEquals(readAttachedImage(dataDir, `${id}/2-a.png`), undefined);
  assertEquals(readAttachedImage(dataDir, `${id}/../../secret.png`), undefined);
  assertEquals(readAttachedImage(dataDir, `../secret.png`), undefined);
  assertEquals(readAttachedImage(dataDir, `${id}/1-a.svg`), undefined);
  assertEquals(imageType("x.JPG"), "image/jpeg");
  assertEquals(imageType("png"), undefined);
  Deno.removeSync(dataDir, { recursive: true });
});

Deno.test("an attached image is served only to helm's own page", async () => {
  const { host, start, send, stop } = await rig();
  const id = await start("claude");
  await send(id, "look");
  const server = serve({
    host,
    port: 0,
    allowedLogins: [],
    assets: new PageAssets({ script: "", styles: "" }, "test-1"),
  });
  const prompt = host.eventsTail(id, 5).events.findLast((event) =>
    event.kind === "helm.prompt"
  )!;
  const ref = (prompt.native as { attachments: { ref: string }[] })
    .attachments[0].ref;
  const get = async (path: string, site?: string) => {
    const response = await fetch(`http://127.0.0.1:${server.port}${path}`, {
      headers: site ? { "sec-fetch-site": site } : {},
    });
    await response.body?.cancel();
    return response;
  };
  const served = await get(`/attachments/${ref}`, "same-origin");
  assertEquals(served.status, 200);
  assertEquals(served.headers.get("content-type"), "image/png");
  assertEquals(served.headers.get("x-content-type-options"), "nosniff");
  assertEquals((await get(`/attachments/${ref}`, "cross-site")).status, 403);
  assertEquals((await get(`/attachments/${ref}`)).status, 403);
  assertEquals(
    (await get(`/attachments/${ref.replace(".png", ".txt")}`, "same-origin"))
      .status,
    404,
  );
  // A request from beyond this Mac still needs an allowed login.
  const proxied = await fetch(
    `http://127.0.0.1:${server.port}/attachments/${ref}`,
    {
      headers: {
        "sec-fetch-site": "same-origin",
        "tailscale-user-login": "someone@example.com",
      },
    },
  );
  await proxied.body?.cancel();
  assertEquals(proxied.status, 403);
  await server.stop();
  await stop();
});

Deno.test("the transcript shows what was typed, with the files beside it", () => {
  const transcript = new Transcript();
  const event = (
    seq: number,
    native: Record<string, unknown>,
  ): EventRecord => ({
    sessionId: "s",
    seq,
    ts: "",
    source: "helm",
    kind: "helm.prompt",
    role: "user",
    text: String(native.text),
    toolName: null,
    toolUseId: null,
    parentToolUseId: null,
    native,
  });
  transcript.add([
    event(1, {
      text: "look\n\n[Attached, to open with your Read tool:\n/x/1-a.png]",
      typed: "look",
      issuedBy: "local",
      attachments: [{ name: "a.png", ref: "r/1-a.png" }, { bad: true }],
    }),
    event(2, { text: "plain", issuedBy: "local" }),
  ], true);
  const [first, second] = transcript.items(MAIN_SCOPE);
  assert(first.type === "user" && second.type === "user");
  assertEquals(first.text, "look");
  assertEquals(first.files, [{ name: "a.png", ref: "r/1-a.png" }]);
  assertEquals(second.text, "plain");
  assertEquals(second.files, undefined);
});

Deno.test("each composer keeps its files apart from the others", () => {
  assertEquals(storeKey("tab"), "tab");
  assertEquals(storeKey("tab", "message:a"), "tab:message:a");
  assert(storeKey("tab", "message:a") !== storeKey("tab", "message:b"));
});

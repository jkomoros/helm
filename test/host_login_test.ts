import { assert, assertEquals } from "@std/assert";
import { AgentHost } from "../src/host/host.ts";
import { Store } from "../src/host/store.ts";
import type { HostNotification } from "../src/host/types.ts";
import { claudeEvents, FakeDriver } from "./fake-driver.ts";

const cwd = Deno.makeTempDirSync({ prefix: "helm-test-" });
globalThis.addEventListener("unload", () => Deno.removeSync(cwd));

/** Two Claude profiles: `~/.claude` (the default) and `~/.claude-out`. */
async function rig(
  out: Set<string>,
  store = new Store(":memory:"),
  profileEmails?: Record<string, string>,
) {
  const claude = new FakeDriver("claude");
  claude.signedIn = (dir) => !out.has(dir ?? "default");
  const notes: HostNotification[] = [];
  let next = 0;
  const host = new AgentHost({
    store,
    drivers: [claude],
    config: {
      profiles: ["~/.claude-out", "~/.claude"],
      defaultProfile: "~/.claude-out",
      defaultMode: "auto",
      defaultSandbox: true,
      idleReleaseMinutes: 0,
      nameSessions: false,
      // As a served helm does: it then asks after each profile at start.
      resumeInterrupted: true,
      ...(profileEmails ? { profileEmails } : {}),
    },
    newId: () => `id-${++next}`,
    resolveRepo: (dir) => ({ repoRoot: dir, externalGitDir: null }),
  });
  host.subscribe((note) => notes.push(note));
  await host.start();
  // Each profile's check at start runs in the background.
  await new Promise((resolve) => setTimeout(resolve, 20));
  let commands = 0;
  return {
    host,
    claude,
    notes,
    check: (profile: string) =>
      host.execute({
        id: `c-${++commands}`,
        kind: "check-profile",
        profile,
        issuedBy: "local",
      }),
    start: () =>
      host.execute({
        id: `c-${++commands}`,
        kind: "start",
        trustDirectory: true,
        issuedBy: "local",
        cwd,
        prompt: "hello",
      }),
  };
}

/** The configuration directory the host names `~/.claude-out` by. */
function outDir(): string {
  return `${Deno.env.get("HOME")}/.claude-out`;
}

Deno.test("a profile its provider says is signed out is shown so, and passed over", async () => {
  const out = new Set([outDir()]);
  const { host, start } = await rig(out);
  assertEquals(host.describe().signedOut, ["~/.claude-out"]);
  // The configured default is signed out: a new session goes elsewhere.
  const receipt = await start();
  assertEquals(receipt.status, "succeeded");
  assertEquals(host.listSessions()[0].profile, "~/.claude");
  await host.stop();
});

Deno.test("checking again after signing in clears it", async () => {
  const out = new Set([outDir()]);
  const { host, notes, check } = await rig(out);
  let receipt = await check("~/.claude-out");
  assertEquals(receipt.result, { signedIn: false });
  out.clear();
  receipt = await check("~/.claude-out");
  assertEquals(receipt.result, { signedIn: true });
  assertEquals(host.describe().signedOut, []);
  assert(
    notes.some((note) =>
      note.type === "login" && note.profile === "~/.claude-out" &&
      note.signedIn
    ),
  );
  // A profile helm does not use is refused.
  receipt = await check("~/.nowhere");
  assertEquals(receipt.status, "failed");
  await host.stop();
});

Deno.test("checking a profile reads its limits without a session", async () => {
  const { host, claude, check } = await rig(new Set());
  claude.readUsage = () =>
    Promise.resolve({
      limits: [{
        window: "seven_day",
        usedPercent: 12,
        resetsAt: "2026-12-20T00:00:00Z",
        status: "allowed",
      }],
      native: null,
    });
  await check("~/.claude");
  const limit = host.limits().find((each) => each.profile === "~/.claude");
  assertEquals(limit?.utilization, 0.12);
  assertEquals(limit?.window, "seven_day");
  await host.stop();
});

Deno.test("a session refused for its login marks the profile signed out", async () => {
  const { host, claude, start } = await rig(new Set());
  await start();
  const session = host.listSessions()[0];
  claude.emit(session.id, {
    ...claudeEvents.assistant("Please run /login"),
    error: "authentication_failed",
  });
  assertEquals(host.describe().signedOut, [session.profile]);
  await host.stop();
});

Deno.test("limits read after each turn only where events do not report them", async () => {
  const { host, claude, start } = await rig(new Set());
  let reads = 0;
  claude.readUsage = () => {
    reads++;
    return Promise.resolve(null);
  };
  claude.limitsInEvents = true;
  await start();
  const session = host.listSessions()[0];
  claude.emit(session.id, claudeEvents.result());
  await new Promise((resolve) => setTimeout(resolve, 0));
  assertEquals(reads, 0);
  await host.stop();
});

Deno.test("a signed-out profile's prompt names the email it was last signed in to, after a restart", async () => {
  const path = `${Deno.makeTempDirSync({ prefix: "helm-test-" })}/emails.db`;
  const out = new Set<string>();
  const first = await rig(out, new Store(path));
  first.claude.account = {
    email: "alice@example.com",
    plan: "max",
    organization: null,
  };
  await first.check("~/.claude-out");
  assertEquals(
    first.host.describe().signInEmails?.["~/.claude-out"],
    "alice@example.com",
  );
  await first.host.stop();
  // Signed out, and helm restarted: its provider names no account now.
  out.add(outDir());
  const second = await rig(out, new Store(path));
  const described = second.host.describe();
  assertEquals(described.signedOut, ["~/.claude-out"]);
  assertEquals(described.accounts["~/.claude-out"], undefined);
  assertEquals(
    described.signInEmails?.["~/.claude-out"],
    "alice@example.com",
  );
  await second.host.stop();
});

Deno.test("the config's profileEmails stands in until helm has seen the profile signed in", async () => {
  const out = new Set([outDir()]);
  const { host } = await rig(out, new Store(":memory:"), {
    "~/.claude-out": "bob@example.com",
  });
  assertEquals(
    host.describe().signInEmails?.["~/.claude-out"],
    "bob@example.com",
  );
  await host.stop();
});

import { assertEquals, assertThrows } from "@std/assert";
import { join } from "node:path";
import { compareProfiles, resolveConfig } from "../src/config.ts";
import { AgentHost, type HostConfig } from "../src/host/host.ts";
import { Store } from "../src/host/store.ts";
import { claudeEvents, FakeDriver } from "./fake-driver.ts";

/**
 * A stand-in home directory with these profile directories, each marked as
 * its provider marks one it has used. Only names matter to discovery.
 */
function fakeHome(dirs: string[]): string {
  const home = Deno.makeTempDirSync({ prefix: "helm-home-" });
  for (const dir of dirs) {
    const mark = dir.startsWith(".codex") ? "sessions" : "projects";
    Deno.mkdirSync(join(home, dir, mark), { recursive: true });
  }
  // Shares the prefix but was never used as a profile.
  Deno.mkdirSync(join(home, ".claude-worktrees"));
  return home;
}

const noHandoff = "/nonexistent/handoff.json";
const executables = {
  claudeExecutable: "claude",
  codexExecutable: "codex",
  antigravityExecutable: "agy",
};

function discovered(home: string, raw: Record<string, unknown> = {}) {
  return resolveConfig({ ...executables, ...raw }, "/x", noHandoff, home);
}

Deno.test("profiles sort by ordinal, then the rest by name", () => {
  const sorted = [
    "~/.claude-work",
    "~/.claude-third",
    "~/.claude-fourth",
    "~/.claude-second",
    "~/.claude-other",
    "~/.claude-primary",
    "~/.claude-tenth",
    "~/.claude-fifth",
    "~/.claude",
  ].sort(compareProfiles);
  assertEquals(sorted, [
    "~/.claude",
    "~/.claude-primary",
    "~/.claude-second",
    "~/.claude-third",
    "~/.claude-fourth",
    "~/.claude-fifth",
    "~/.claude-tenth",
    "~/.claude-other",
    "~/.claude-work",
  ]);
  assertEquals(
    ["~/.codex-3", "~/.codex-first", "~/.codex-2"].sort(compareProfiles),
    ["~/.codex-first", "~/.codex-2", "~/.codex-3"],
  );
});

Deno.test("the user's profiles: -primary is the main one, the bare dir a duplicate", () => {
  const home = fakeHome([
    ".claude",
    ".claude-fourth",
    ".claude-primary",
    ".claude-second",
    ".claude-third",
    ".codex",
  ]);
  try {
    const config = discovered(home);
    assertEquals(config.profiles, [
      "~/.claude-primary",
      "~/.claude-second",
      "~/.claude-third",
      "~/.claude-fourth",
    ]);
    assertEquals(config.defaultProfile, "~/.claude-primary");
    // No `~/.codex-primary`: the bare one stays.
    assertEquals(config.codexProfiles, ["~/.codex"]);
    assertEquals(config.defaultCodexProfile, "~/.codex");
  } finally {
    Deno.removeSync(home, { recursive: true });
  }
});

Deno.test("without a -primary, the bare dir is kept and comes first", () => {
  const home = fakeHome([".claude-second", ".claude", ".claude-work"]);
  try {
    const config = discovered(home);
    assertEquals(config.profiles, [
      "~/.claude",
      "~/.claude-second",
      "~/.claude-work",
    ]);
    assertEquals(config.defaultProfile, "~/.claude");
  } finally {
    Deno.removeSync(home, { recursive: true });
  }
});

Deno.test("ignoreProfiles leaves profiles out of discovery", () => {
  const home = fakeHome([
    ".claude",
    ".claude-second",
    ".claude-old",
    ".codex",
    ".codex-primary",
    ".codex-spare",
  ]);
  try {
    const config = discovered(home, {
      ignoreProfiles: ["~/.claude-old", "~/.codex-spare"],
    });
    assertEquals(config.profiles, ["~/.claude", "~/.claude-second"]);
    // The bare Codex dir gives way to its -primary, as Claude's does.
    assertEquals(config.codexProfiles, ["~/.codex-primary"]);
    assertEquals(config.defaultCodexProfile, "~/.codex-primary");
    assertThrows(
      () => discovered(home, { ignoreProfiles: "~/.claude-old" }),
      Error,
      "ignoreProfiles must be a list of strings",
    );
    // A list given in the config is taken as it is, in its own order.
    const listed = discovered(home, {
      profiles: ["~/.claude-old", "~/.claude"],
      ignoreProfiles: ["~/.claude-old"],
    });
    assertEquals(listed.profiles, ["~/.claude-old", "~/.claude"]);
  } finally {
    Deno.removeSync(home, { recursive: true });
  }
});

Deno.test("a default profile left out of discovery falls back", () => {
  const home = fakeHome([".claude", ".claude-primary", ".claude-second"]);
  try {
    // The bare dir stands for its -primary.
    assertEquals(
      discovered(home, { defaultProfile: "~/.claude" }).defaultProfile,
      "~/.claude-primary",
    );
    assertEquals(
      discovered(home, { defaultProfile: "~/.claude-second" }).defaultProfile,
      "~/.claude-second",
    );
    // An ignored one gives way to the first, rather than stop helm starting.
    assertEquals(
      discovered(home, {
        defaultProfile: "~/.claude-second",
        ignoreProfiles: ["~/.claude-second"],
      }).defaultProfile,
      "~/.claude-primary",
    );
    // A list given in the config must still name its default.
    assertThrows(
      () =>
        discovered(home, {
          profiles: ["~/.claude-second"],
          defaultProfile: "~/.claude",
        }),
      Error,
      "is not in profiles",
    );
  } finally {
    Deno.removeSync(home, { recursive: true });
  }
});

// Real directories: a move names a directory that must exist.
const root = Deno.realPathSync(Deno.makeTempDirSync({ prefix: "helm-dir-" }));
const app = join(root, "app");
const other = join(root, "other");
for (const dir of [app, other]) Deno.mkdirSync(dir);
globalThis.addEventListener("unload", () => {
  Deno.removeSync(root, { recursive: true });
});

async function rig(store: Store, profiles: string[]) {
  const claude = new FakeDriver("claude");
  let next = store.listSessions().length * 100;
  const config: HostConfig = {
    profiles,
    defaultProfile: profiles[0],
    defaultMode: "auto",
    defaultSandbox: false,
    idleReleaseMinutes: 0,
    nameSessions: false,
  };
  const host = new AgentHost({
    store,
    drivers: [claude],
    config,
    newId: () => `id-${++next}`,
    resolveRepo: (dir) => ({ repoRoot: dir, externalGitDir: null }),
  });
  await host.start();
  let commands = next;
  const execute = (command: { kind: string; [key: string]: unknown }) =>
    host.execute(
      { id: `c-${++commands}`, issuedBy: "alice", ...command } as never,
    );
  return { host, claude, execute };
}

Deno.test("a session on a profile no longer listed still shows, resumes and moves", async () => {
  const store = new Store(":memory:");
  const first = await rig(store, ["~/.claude", "~/.claude-second"]);
  const started = await first.execute({
    kind: "start",
    cwd: app,
    prompt: "fix the build",
    trustDirectory: true,
  });
  assertEquals(started.status, "succeeded", JSON.stringify(started));
  const id = started.sessionId!;
  first.claude.emit(id, claudeEvents.init());
  first.claude.emit(id, claudeEvents.result());
  await first.host.stop();

  // Discovery now leaves `~/.claude` out, for its -primary.
  const { host, claude, execute } = await rig(store, [
    "~/.claude-primary",
    "~/.claude-second",
  ]);
  const session = () => host.listSessions().find((each) => each.id === id)!;
  assertEquals(session().profile, "~/.claude");
  // New sessions go to the listed default.
  assertEquals(
    host.describe().providers[0].defaultProfile,
    "~/.claude-primary",
  );

  const prompted = await execute({ kind: "prompt", sessionId: id, text: "go" });
  assertEquals(prompted.status, "succeeded", JSON.stringify(prompted));
  const call = claude.calls.find((each) => each.method === "prompt")!;
  // `~/.claude` is Claude's own default: no CLAUDE_CONFIG_DIR, as before.
  assertEquals(
    (call as { options: { resume: { configDir?: string } } }).options.resume
      .configDir,
    undefined,
  );
  claude.emit(id, claudeEvents.result());

  const moved = await execute({
    kind: "move",
    sessionId: id,
    cwd: other,
    trustDirectory: true,
  });
  assertEquals(moved.status, "succeeded", JSON.stringify(moved));
  assertEquals(session().cwd, other);
  assertEquals(session().profile, "~/.claude");
  // But it is not moved onto a profile that is not listed.
  const refused = await execute({
    kind: "move",
    sessionId: id,
    profile: "~/.claude-old",
  });
  assertEquals(refused.error?.code, "bad-profile");
  await host.stop();
  store.close();
});
